-- ============================================================================
-- Test Suite 01: Schema Structure, Composite FKs, Invariant Triggers & Audit
-- Target runtime: Local Supabase / PostgreSQL 15+ with pgTAP (`supabase test db`)
-- ============================================================================

BEGIN;

SET LOCAL search_path = public, extensions, app_core, pg_catalog;

SELECT plan(42);

-- ----------------------------------------------------------------------------
-- Test 1: All 14 core operational tables exist in private `app_core` schema
-- ----------------------------------------------------------------------------
SELECT is(
  (
    SELECT count(*)::integer
    FROM information_schema.tables
    WHERE table_schema = 'app_core'
      AND table_type = 'BASE TABLE'
      AND table_name IN (
        'workspaces',
        'profiles',
        'role_definitions',
        'departments',
        'operation_categories',
        'quality_options',
        'staff_profiles',
        'work_assignments',
        'work_assignment_target_history',
        'work_assignment_status_history',
        'daily_performance_logs',
        'quarantined_log_submissions',
        'idempotency_keys',
        'audit_events'
      )
  ),
  14,
  'All 14 required operational tables exist in app_core schema'
);

-- ----------------------------------------------------------------------------
-- Fixture setup (superuser/test-runner inside rolled-back transaction)
-- ----------------------------------------------------------------------------
CREATE TEMP TABLE _t1_ids (
  ws_a       uuid,
  ws_b       uuid,
  u_sup      uuid,
  u_staff_a  uuid,
  u_staff_b  uuid,
  dept_a     uuid,
  dept_b     uuid,
  cat_a      uuid,
  cat_alt    uuid,
  role_staff uuid,
  qual_std   uuid,
  staff_a    uuid,
  staff_b    uuid,
  assign_a   uuid,
  assign_new uuid,
  quar_a     uuid,
  u_invitee  uuid,
  staff_inv  uuid
);

DO $$
DECLARE
  v_ws_a       uuid := gen_random_uuid();
  v_ws_b       uuid := gen_random_uuid();
  v_u_sup      uuid := gen_random_uuid();
  v_u_staff_a  uuid := gen_random_uuid();
  v_u_staff_b  uuid := gen_random_uuid();
  v_dept_a     uuid := gen_random_uuid();
  v_dept_b     uuid := gen_random_uuid();
  v_cat_a      uuid := gen_random_uuid();
  v_cat_alt    uuid := gen_random_uuid();
  v_role_staff uuid;
  v_qual_std   uuid;
  v_staff_a    uuid := gen_random_uuid();
  v_staff_b    uuid := gen_random_uuid();
  v_assign_a   uuid := gen_random_uuid();
  v_assign_new uuid := gen_random_uuid();
  v_quar_a     uuid := gen_random_uuid();
  v_u_invitee  uuid := gen_random_uuid();
  v_staff_inv  uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES
    (v_u_sup,     '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sup-t1@example.invalid',     '', now(), '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_u_staff_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'staffa-t1@example.invalid',  '', now(), '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_u_staff_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'staffb-t1@example.invalid',  '', now(), '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_u_invitee, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'invitee-t1@example.invalid', '', now(), '{}'::jsonb, '{}'::jsonb, now(), now());

  INSERT INTO app_core.workspaces (id, name, slug, timezone)
  VALUES
    (v_ws_a, 'Editorial Floor A', 'editorial-floor-a-t1', 'UTC'),
    (v_ws_b, 'Editorial Floor B', 'editorial-floor-b-t1', 'UTC');

  PERFORM app_core.seed_workspace_defaults(v_ws_a);
  PERFORM app_core.seed_workspace_defaults(v_ws_b);

  INSERT INTO app_core.profiles (id, email, full_name, default_workspace_id)
  VALUES
    (v_u_sup,     'sup-t1@example.invalid',     'Supervisor One', v_ws_a),
    (v_u_staff_a, 'staffa-t1@example.invalid',  'Staff Alpha',    v_ws_a),
    (v_u_staff_b, 'staffb-t1@example.invalid',  'Staff Beta',     v_ws_a),
    (v_u_invitee, 'invitee-t1@example.invalid', 'Invited Staff',  v_ws_a);

  INSERT INTO app_core.departments (id, workspace_id, name, code)
  VALUES
    (v_dept_a, v_ws_a, 'Breaking Desk', 'BRK'),
    (v_dept_b, v_ws_b, 'Other WS Desk', 'OTH');

  INSERT INTO app_core.operation_categories (id, workspace_id, name, unit_label)
  VALUES
    (v_cat_a,   v_ws_a, 'News Briefs',  'articles'),
    (v_cat_alt, v_ws_a, 'Photo Captions', 'captions');

  SELECT id INTO v_role_staff
  FROM app_core.role_definitions
  WHERE workspace_id = v_ws_a AND role_key = 'floor_staff';

  SELECT id INTO v_qual_std
  FROM app_core.quality_options
  WHERE workspace_id = v_ws_a AND code = 'standard';

  INSERT INTO app_core.staff_profiles (id, workspace_id, profile_id, department_id, role_definition_id, employee_code, display_name)
  VALUES
    (v_staff_a,   v_ws_a, v_u_staff_a, v_dept_a, v_role_staff, 'EMP-A1',   'Staff Alpha'),
    (v_staff_b,   v_ws_a, v_u_staff_b, v_dept_a, v_role_staff, 'EMP-B1',   'Staff Beta'),
    (v_staff_inv, v_ws_a, NULL,        v_dept_a, v_role_staff, 'EMP-INV1', 'Invited Staff');

  -- Backdated assignment (created 5 days ago) for valid logging tests
  INSERT INTO app_core.work_assignments (
    id, workspace_id, department_id, assigned_staff_id, category_id,
    assigned_by_profile_id, title, target_quantity, scheduled_date, created_at, updated_at
  ) VALUES (
    v_assign_a, v_ws_a, v_dept_a, v_staff_a, v_cat_a,
    v_u_sup, 'Morning Desk Quota', 50, (now() AT TIME ZONE 'UTC')::date - 3,
    now() - interval '5 days', now() - interval '5 days'
  );

  -- Brand-new assignment created today (for retroactive linkage rejection test)
  INSERT INTO app_core.work_assignments (
    id, workspace_id, department_id, assigned_staff_id, category_id,
    assigned_by_profile_id, title, target_quantity, scheduled_date
  ) VALUES (
    v_assign_new, v_ws_a, v_dept_a, v_staff_a, v_cat_a,
    v_u_sup, 'Today Only Assignment', 30, (now() AT TIME ZONE 'UTC')::date
  );

  -- Valid quarantined submission for payload immutability test
  INSERT INTO app_core.quarantined_log_submissions (
    id, workspace_id, staff_profile_id, work_assignment_id, category_id,
    quality_option_id, submitted_by_profile_id, source_idempotency_key,
    log_date, completed_quantity, server_received_at, status
  ) VALUES (
    v_quar_a, v_ws_a, v_staff_a, v_assign_a, v_cat_a,
    v_qual_std, v_u_staff_a, gen_random_uuid(),
    (now() AT TIME ZONE 'UTC')::date - 3, 8, now(), 'pending_review'
  );

  INSERT INTO _t1_ids VALUES (
    v_ws_a, v_ws_b, v_u_sup, v_u_staff_a, v_u_staff_b,
    v_dept_a, v_dept_b, v_cat_a, v_cat_alt, v_role_staff, v_qual_std,
    v_staff_a, v_staff_b, v_assign_a, v_assign_new, v_quar_a,
    v_u_invitee, v_staff_inv
  );
END $$;

-- ----------------------------------------------------------------------------
-- Tests 2–3: Default workspace seeding (roles + configurable quality options)
-- ----------------------------------------------------------------------------
SELECT is(
  (
    SELECT count(*)::integer
    FROM app_core.role_definitions rd, _t1_ids t
    WHERE rd.workspace_id = t.ws_a
      AND rd.role_key IN ('floor_staff', 'floor_supervisor', 'workspace_admin')
  ),
  3,
  'seed_workspace_defaults creates floor_staff, floor_supervisor, and workspace_admin roles'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM app_core.quality_options qo, _t1_ids t
    WHERE qo.workspace_id = t.ws_a
      AND (
        (qo.code = 'standard' AND qo.is_exception_flag = false)
        OR (qo.code = 'exception_flagged' AND qo.is_exception_flag = true)
      )
  ),
  2,
  'seed_workspace_defaults seeds standard (non-exception) and exception_flagged (exception) options'
);

-- ----------------------------------------------------------------------------
-- Tests 4–6: Workspace timezone validation & role_definitions JSONB boolean validation
-- ----------------------------------------------------------------------------
SELECT throws_ok(
  $$
    INSERT INTO app_core.workspaces (name, slug, timezone)
    VALUES ('Bad TZ WS', 'bad-tz-ws-t1', 'Mars/Olympus_Mons');
  $$,
  '22023',
  'invalid_workspace_timezone',
  'Invalid IANA workspace timezone is rejected with exact error message'
);

SELECT lives_ok(
  $$
    INSERT INTO app_core.workspaces (name, slug, timezone)
    VALUES ('NY Editorial', 'ny-editorial-t1', 'America/New_York');
  $$,
  'Valid IANA timezone (America/New_York) is accepted'
);

SELECT throws_ok(
  $$
    INSERT INTO app_core.role_definitions (workspace_id, role_key, display_name, permissions)
    SELECT t.ws_a, 'malformed_role', 'Malformed Role', '{"can_manage_staff": "yes"}'::jsonb
    FROM _t1_ids t;
  $$,
  '22023',
  'invalid_role_permissions_format',
  'Non-boolean JSONB values in role_definitions.permissions are rejected'
);

-- ----------------------------------------------------------------------------
-- Tests 7–13: Target history & status history triggers + monotonic effective_from
-- ----------------------------------------------------------------------------
SELECT is(
  (
    SELECT count(*)::integer
    FROM app_core.work_assignment_target_history h, _t1_ids t
    WHERE h.workspace_id = t.ws_a
      AND h.work_assignment_id = t.assign_a
      AND h.revision_no = 1
      AND h.target_quantity = 50
  ),
  1,
  'Assignment INSERT automatically creates revision_no = 1 in work_assignment_target_history'
);

SELECT is(
  (
    SELECT h.effective_from = wa.created_at
    FROM app_core.work_assignment_target_history h
    JOIN app_core.work_assignments wa ON wa.id = h.work_assignment_id
    JOIN _t1_ids t ON t.assign_a = wa.id
    WHERE h.revision_no = 1
  ),
  true,
  'Initial target history effective_from matches work_assignments.created_at'
);

-- Update target_quantity from 50 -> 75
UPDATE app_core.work_assignments wa
SET target_quantity = 75,
    version         = version + 1,
    updated_at      = now() - interval '1 hour'
FROM _t1_ids t
WHERE wa.id = t.assign_a;

SELECT is(
  (
    SELECT count(*)::integer
    FROM app_core.work_assignment_target_history h, _t1_ids t
    WHERE h.work_assignment_id = t.assign_a
  ),
  2,
  'Updating target_quantity appends exactly one new revision row'
);

SELECT is(
  (
    SELECT h.target_quantity
    FROM app_core.work_assignment_target_history h, _t1_ids t
    WHERE h.work_assignment_id = t.assign_a
      AND h.revision_no = 2
  ),
  75::numeric,
  'Second revision captures updated target_quantity = 75 with revision_no = 2'
);

-- Non-target UPDATE must NOT append a duplicate history row
UPDATE app_core.work_assignments wa
SET title      = 'Morning Desk Quota (Renamed)',
    version    = version + 1,
    updated_at = now()
FROM _t1_ids t
WHERE wa.id = t.assign_a;

SELECT is(
  (
    SELECT count(*)::integer
    FROM app_core.work_assignment_target_history h, _t1_ids t
    WHERE h.work_assignment_id = t.assign_a
  ),
  2,
  'Updating non-target assignment columns does not append duplicate target history rows'
);

-- Concurrent/out-of-order timestamp guard: passing an older updated_at must NOT move effective_from backwards
UPDATE app_core.work_assignments wa
SET target_quantity = 80,
    version         = version + 1,
    updated_at      = now() - interval '2 days'
FROM _t1_ids t
WHERE wa.id = t.assign_a;

SELECT is(
  (
    SELECT h3.effective_from >= h2.effective_from
    FROM app_core.work_assignment_target_history h2
    JOIN app_core.work_assignment_target_history h3
      ON h3.workspace_id = h2.workspace_id
     AND h3.work_assignment_id = h2.work_assignment_id
    JOIN _t1_ids t ON t.assign_a = h2.work_assignment_id
    WHERE h2.revision_no = 2
      AND h3.revision_no = 3
  ),
  true,
  'Target history effective_from is monotonically clamped and never moves backwards under stale timestamps'
);

-- Status transition appends revision_no = 2 in work_assignment_status_history
UPDATE app_core.work_assignments wa
SET assignment_status = 'in_progress',
    version           = version + 1,
    updated_at        = now()
FROM _t1_ids t
WHERE wa.id = t.assign_a;

SELECT is(
  (
    SELECT count(*)::integer
    FROM app_core.work_assignment_status_history sh, _t1_ids t
    WHERE sh.work_assignment_id = t.assign_a
      AND (
        (sh.revision_no = 1 AND sh.assignment_status = 'assigned')
        OR (sh.revision_no = 2 AND sh.assignment_status = 'in_progress')
      )
  ),
  2,
  'work_assignment_status_history records initial status (rev 1) and status transition (rev 2)'
);

-- ----------------------------------------------------------------------------
-- Test 14: DEFERRABLE INITIALLY DEFERRED assert_initial_target_history actually fires
-- ----------------------------------------------------------------------------
SELECT throws_ok(
  $$
    DO $inner$
    DECLARE
      v_t   _t1_ids%ROWTYPE;
      v_aid uuid := gen_random_uuid();
    BEGIN
      SELECT * INTO v_t FROM _t1_ids;
      -- Isolated superuser-only test DDL inside rolled-back subtransaction (no production GUC bypass).
      ALTER TABLE app_core.work_assignment_target_history DISABLE TRIGGER block_target_history_mutation;
      INSERT INTO app_core.work_assignments (
        id, workspace_id, department_id, assigned_staff_id, category_id,
        assigned_by_profile_id, title, target_quantity, scheduled_date
      ) VALUES (
        v_aid, v_t.ws_a, v_t.dept_a, v_t.staff_a, v_t.cat_a,
        v_t.u_sup, 'Missing Initial History Probe', 10, (now() AT TIME ZONE 'UTC')::date
      );
      DELETE FROM app_core.work_assignment_target_history
      WHERE workspace_id = v_t.ws_a
        AND work_assignment_id = v_aid;
      ALTER TABLE app_core.work_assignment_target_history ENABLE TRIGGER block_target_history_mutation;
      SET CONSTRAINTS ALL IMMEDIATE;
    END $inner$;
  $$,
  'P0001',
  'missing_initial_assignment_target_history',
  'Deferred constraint trigger raises missing_initial_assignment_target_history when revision 1 is absent'
);

-- ----------------------------------------------------------------------------
-- Tests 15–19: Immutable UPDATE/DELETE triggers on audit_events & history tables
-- ----------------------------------------------------------------------------
SELECT throws_ok(
  $$
    UPDATE app_core.audit_events
    SET reason = 'tampered'
    WHERE id = (SELECT id FROM app_core.audit_events LIMIT 1);
  $$,
  '42501',
  'immutable_table_modification_forbidden',
  'Immutable trigger blocks UPDATE on app_core.audit_events'
);

SELECT throws_ok(
  $$
    DELETE FROM app_core.audit_events
    WHERE id = (SELECT id FROM app_core.audit_events LIMIT 1);
  $$,
  '42501',
  'immutable_table_modification_forbidden',
  'Immutable trigger blocks DELETE on app_core.audit_events'
);

SELECT throws_ok(
  $$
    UPDATE app_core.work_assignment_target_history h
    SET target_quantity = 999
    FROM _t1_ids t
    WHERE h.work_assignment_id = t.assign_a AND h.revision_no = 1;
  $$,
  '42501',
  'immutable_table_modification_forbidden',
  'Immutable trigger blocks UPDATE on app_core.work_assignment_target_history'
);

SELECT throws_ok(
  $$
    DELETE FROM app_core.work_assignment_target_history h
    USING _t1_ids t
    WHERE h.work_assignment_id = t.assign_a AND h.revision_no = 1;
  $$,
  '42501',
  'immutable_table_modification_forbidden',
  'Immutable trigger blocks DELETE on app_core.work_assignment_target_history'
);

SELECT throws_ok(
  $$
    DELETE FROM app_core.work_assignment_status_history sh
    USING _t1_ids t
    WHERE sh.work_assignment_id = t.assign_a AND sh.revision_no = 1;
  $$,
  '42501',
  'immutable_table_modification_forbidden',
  'Immutable trigger blocks DELETE on app_core.work_assignment_status_history'
);

-- ----------------------------------------------------------------------------
-- Tests 20–22: Future date, retroactive linkage & category consistency on logs
-- ----------------------------------------------------------------------------
SELECT throws_ok(
  $$
    INSERT INTO app_core.daily_performance_logs (
      workspace_id, staff_profile_id, work_assignment_id, category_id,
      quality_option_id, recorded_by_profile_id, log_date,
      assigned_target_quantity, completed_quantity
    )
    SELECT t.ws_a, t.staff_a, t.assign_a, t.cat_a, t.qual_std, t.u_staff_a,
           (now() AT TIME ZONE 'UTC')::date + 1, 80, 10
    FROM _t1_ids t;
  $$,
  '22023',
  'future_log_date_not_allowed',
  'Future log_date is rejected by enforce_daily_log_invariants trigger'
);

SELECT throws_ok(
  $$
    INSERT INTO app_core.daily_performance_logs (
      workspace_id, staff_profile_id, work_assignment_id, category_id,
      quality_option_id, recorded_by_profile_id, log_date,
      assigned_target_quantity, completed_quantity
    )
    SELECT t.ws_a, t.staff_a, t.assign_new, t.cat_a, t.qual_std, t.u_staff_a,
           (now() AT TIME ZONE 'UTC')::date - 1, 30, 5
    FROM _t1_ids t;
  $$,
  '22023',
  'retroactive_assignment_linkage_not_allowed',
  'Retroactive assignment linkage (log_date < assignment created_at date) is rejected'
);

SELECT throws_ok(
  $$
    INSERT INTO app_core.daily_performance_logs (
      workspace_id, staff_profile_id, work_assignment_id, category_id,
      quality_option_id, recorded_by_profile_id, log_date,
      assigned_target_quantity, completed_quantity
    )
    SELECT t.ws_a, t.staff_a, t.assign_a, t.cat_alt, t.qual_std, t.u_staff_a,
           (now() AT TIME ZONE 'UTC')::date, 80, 10
    FROM _t1_ids t;
  $$,
  '22023',
  'assignment_category_mismatch',
  'Assignment-linked log with mismatched category_id is rejected'
);

-- ----------------------------------------------------------------------------
-- Tests 23–25: 4-column assignment ownership+category FK, ON UPDATE RESTRICT, cross-workspace FK
-- ----------------------------------------------------------------------------
SELECT throws_ok(
  $$
    INSERT INTO app_core.daily_performance_logs (
      workspace_id, staff_profile_id, work_assignment_id, category_id,
      quality_option_id, recorded_by_profile_id, log_date,
      assigned_target_quantity, completed_quantity
    )
    SELECT t.ws_a, t.staff_b, t.assign_a, t.cat_a, t.qual_std, t.u_staff_b,
           (now() AT TIME ZONE 'UTC')::date, 80, 5
    FROM _t1_ids t;
  $$,
  '23503',
  'insert or update on table "daily_performance_logs" violates foreign key constraint "fk_dpl_assignment_ownership"',
  '4-column ownership+category composite FK rejects logging Staff B against Staff A assignment'
);

-- Insert a valid log for Staff A against assign_a (with NULL optional duration)
INSERT INTO app_core.daily_performance_logs (
  workspace_id, staff_profile_id, work_assignment_id, category_id,
  quality_option_id, recorded_by_profile_id, log_date,
  assigned_target_quantity, completed_quantity, work_duration_minutes
)
SELECT t.ws_a, t.staff_a, t.assign_a, t.cat_a, t.qual_std, t.u_staff_a,
       (now() AT TIME ZONE 'UTC')::date, 80, 20, NULL
FROM _t1_ids t;

SELECT throws_ok(
  $$
    UPDATE app_core.work_assignments wa
    SET assigned_staff_id = t.staff_b
    FROM _t1_ids t
    WHERE wa.id = t.assign_a;
  $$,
  '23503',
  'update or delete on table "work_assignments" violates foreign key constraint "fk_dpl_assignment_ownership" on table "daily_performance_logs"',
  'ON UPDATE RESTRICT prevents reassigning an assignment after logs exist'
);

SELECT throws_ok(
  $$
    INSERT INTO app_core.staff_profiles (
      workspace_id, department_id, role_definition_id, employee_code, display_name
    )
    SELECT t.ws_a, t.dept_b, t.role_staff, 'EMP-XWS', 'Cross WS Attempt'
    FROM _t1_ids t;
  $$,
  '23503',
  'insert or update on table "staff_profiles" violates foreign key constraint "fk_staff_profiles_department"',
  'Composite FK rejects cross-workspace department reference on staff_profiles'
);

-- ----------------------------------------------------------------------------
-- Tests 26–30: Snapshot/link immutability, separate create/update audit, NULL duration
-- ----------------------------------------------------------------------------
SELECT throws_ok(
  $$
    UPDATE app_core.daily_performance_logs l
    SET work_assignment_id = NULL
    FROM _t1_ids t
    WHERE l.work_assignment_id = t.assign_a;
  $$,
  '42501',
  'log_assignment_link_immutable',
  'Mutating work_assignment_id on an existing daily_performance_log is blocked'
);

SELECT throws_ok(
  $$
    UPDATE app_core.daily_performance_logs l
    SET assigned_target_quantity = 999
    FROM _t1_ids t
    WHERE l.work_assignment_id = t.assign_a;
  $$,
  '42501',
  'historical_target_snapshot_immutable',
  'Mutating assigned_target_quantity on an assignment-linked log is blocked'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM app_core.audit_events ae, _t1_ids t
    WHERE ae.workspace_id = t.ws_a
      AND ae.entity_type = 'work_assignments'
      AND ae.entity_id = t.assign_a
      AND ae.action = 'create'
  ),
  1,
  'Immutable audit_events records exactly one create event for work_assignments'
);

SELECT ok(
  (
    SELECT count(*) >= 1
    FROM app_core.audit_events ae, _t1_ids t
    WHERE ae.workspace_id = t.ws_a
      AND ae.entity_type = 'work_assignments'
      AND ae.entity_id = t.assign_a
      AND ae.action = 'update'
  ),
  'Immutable audit_events records update events for work_assignments'
);

SELECT is(
  (
    SELECT l.work_duration_minutes IS NULL
    FROM app_core.daily_performance_logs l, _t1_ids t
    WHERE l.work_assignment_id = t.assign_a
    LIMIT 1
  ),
  true,
  'Optional work_duration_minutes persists as NULL when omitted (never coerced to 0)'
);

-- ----------------------------------------------------------------------------
-- Tests 31–34: Quarantine trigger invariants (future date, retroactive, category, immutability)
-- ----------------------------------------------------------------------------
SELECT throws_ok(
  $$
    INSERT INTO app_core.quarantined_log_submissions (
      workspace_id, staff_profile_id, work_assignment_id, category_id,
      quality_option_id, submitted_by_profile_id, source_idempotency_key,
      log_date, completed_quantity, server_received_at
    )
    SELECT t.ws_a, t.staff_a, t.assign_a, t.cat_a, t.qual_std, t.u_staff_a,
           gen_random_uuid(), (now() AT TIME ZONE 'UTC')::date + 1, 5, now()
    FROM _t1_ids t;
  $$,
  '22023',
  'future_log_date_not_allowed',
  'Quarantine trigger rejects future-dated submissions'
);

SELECT throws_ok(
  $$
    INSERT INTO app_core.quarantined_log_submissions (
      workspace_id, staff_profile_id, work_assignment_id, category_id,
      quality_option_id, submitted_by_profile_id, source_idempotency_key,
      log_date, completed_quantity, server_received_at
    )
    SELECT t.ws_a, t.staff_a, t.assign_new, t.cat_a, t.qual_std, t.u_staff_a,
           gen_random_uuid(), (now() AT TIME ZONE 'UTC')::date - 1, 5, now()
    FROM _t1_ids t;
  $$,
  '22023',
  'retroactive_assignment_linkage_not_allowed',
  'Quarantine trigger rejects retroactive assignment linkage'
);

SELECT throws_ok(
  $$
    INSERT INTO app_core.quarantined_log_submissions (
      workspace_id, staff_profile_id, work_assignment_id, category_id,
      quality_option_id, submitted_by_profile_id, source_idempotency_key,
      log_date, completed_quantity, server_received_at
    )
    SELECT t.ws_a, t.staff_a, t.assign_a, t.cat_alt, t.qual_std, t.u_staff_a,
           gen_random_uuid(), (now() AT TIME ZONE 'UTC')::date - 3, 5, now()
    FROM _t1_ids t;
  $$,
  '22023',
  'assignment_category_mismatch',
  'Quarantine trigger rejects category mismatch on assignment-linked submission'
);

SELECT throws_ok(
  $$
    UPDATE app_core.quarantined_log_submissions q
    SET completed_quantity = 999
    FROM _t1_ids t
    WHERE q.id = t.quar_a;
  $$,
  '42501',
  'quarantined_submission_payload_immutable',
  'Quarantine trigger blocks mutating submitted operational payload fields'
);

-- ----------------------------------------------------------------------------
-- Tests 35–36: Production immutability triggers have ZERO GUC bypass
-- ----------------------------------------------------------------------------
SELECT throws_ok(
  $$
    DO $inner$
    BEGIN
      PERFORM set_config('app.allow_test_history_delete', 'on', true);
      DELETE FROM app_core.work_assignment_target_history h
      USING _t1_ids t
      WHERE h.work_assignment_id = t.assign_a AND h.revision_no = 1;
    END $inner$;
  $$,
  '42501',
  'immutable_table_modification_forbidden',
  'No GUC bypass exists on work_assignment_target_history deletion in production trigger'
);

SELECT throws_ok(
  $$
    DO $inner$
    BEGIN
      PERFORM set_config('app.allow_test_history_delete', 'on', true);
      DELETE FROM app_core.audit_events
      WHERE id = (SELECT id FROM app_core.audit_events LIMIT 1);
    END $inner$;
  $$,
  '42501',
  'immutable_table_modification_forbidden',
  'audit_events can never be deleted even if a custom GUC is set'
);

-- ----------------------------------------------------------------------------
-- Tests 37–39: Bound staff_profiles.profile_id immutability & legitimate NULL -> non-NULL binding
-- ----------------------------------------------------------------------------
SELECT lives_ok(
  $$
    UPDATE app_core.staff_profiles sp
    SET profile_id = t.u_invitee,
        version    = version + 1,
        updated_at = now()
    FROM _t1_ids t
    WHERE sp.id = t.staff_inv
      AND sp.profile_id IS NULL;
  $$,
  'Legitimate server-side invitation binding succeeds for NULL -> valid profile_id'
);

SELECT throws_ok(
  $$
    UPDATE app_core.staff_profiles sp
    SET profile_id = t.u_sup,
        version    = version + 1,
        updated_at = now()
    FROM _t1_ids t
    WHERE sp.id = t.staff_inv;
  $$,
  '42501',
  'staff_profile_identity_immutable',
  'Reassigning an already-bound staff_profiles.profile_id to a different user is rejected'
);

SELECT throws_ok(
  $$
    UPDATE app_core.staff_profiles sp
    SET profile_id = NULL,
        version    = version + 1,
        updated_at = now()
    FROM _t1_ids t
    WHERE sp.id = t.staff_inv;
  $$,
  '42501',
  'staff_profile_identity_immutable',
  'Clearing an already-bound staff_profiles.profile_id to NULL is rejected'
);

-- ----------------------------------------------------------------------------
-- Test 40: Deferred constraint trigger rejects archiving role_definition with active staff
-- ----------------------------------------------------------------------------
SELECT throws_ok(
  $$
    DO $inner$
    DECLARE v_t _t1_ids%ROWTYPE;
    BEGIN
      SELECT * INTO v_t FROM _t1_ids;
      UPDATE app_core.role_definitions
      SET deleted_at = now(), version = version + 1
      WHERE workspace_id = v_t.ws_a
        AND id = v_t.role_staff;
      SET CONSTRAINTS ALL IMMEDIATE;
    END $inner$;
  $$,
  'P0001',
  'role_definition_in_use_by_active_staff',
  'Deferred constraint trigger prevents archiving a role_definition while active staff_profiles reference it'
);

-- ----------------------------------------------------------------------------
-- Tests 41–42: Duplicate workspace profile_id binding & soft-deleted row guard
-- ----------------------------------------------------------------------------
SELECT throws_ok(
  $$
    DO $inner$
    DECLARE
      v_t      _t1_ids%ROWTYPE;
      v_sp2_id uuid := gen_random_uuid();
    BEGIN
      SELECT * INTO v_t FROM _t1_ids;
      INSERT INTO app_core.staff_profiles (
        id, workspace_id, profile_id, department_id, role_definition_id, employee_code, display_name
      ) VALUES (
        v_sp2_id, v_t.ws_a, NULL, v_t.dept_a, v_t.role_staff, 'EMP-DUP-BIND', 'Duplicate Binding Target'
      );
      UPDATE app_core.staff_profiles
      SET profile_id = v_t.u_invitee, version = version + 1, updated_at = now()
      WHERE id = v_sp2_id;
    END $inner$;
  $$,
  '23505',
  'duplicate key value violates unique constraint "uq_staff_profiles_ws_profile_active"',
  'An auth user already bound to an active staff_profile in the workspace cannot be bound to a second staff_profile'
);

SELECT throws_ok(
  $$
    DO $inner$
    DECLARE
      v_t      _t1_ids%ROWTYPE;
      v_sp_del uuid := gen_random_uuid();
    BEGIN
      SELECT * INTO v_t FROM _t1_ids;
      INSERT INTO app_core.staff_profiles (
        id, workspace_id, profile_id, department_id, role_definition_id, employee_code, display_name, deleted_at, employment_status
      ) VALUES (
        v_sp_del, v_t.ws_a, NULL, v_t.dept_a, v_t.role_staff, 'EMP-DEL-BIND', 'Soft Deleted Unlinked Staff', now(), 'inactive'
      );
      UPDATE app_core.staff_profiles
      SET profile_id = v_t.u_sup, version = version + 1, updated_at = now()
      WHERE id = v_sp_del;
    END $inner$;
  $$,
  'P0001',
  'staff_profile_deleted_cannot_bind_identity',
  'Trusted server-side onboarding cannot bind a user identity onto a soft-deleted staff_profile'
);

SELECT * FROM finish();

ROLLBACK;
