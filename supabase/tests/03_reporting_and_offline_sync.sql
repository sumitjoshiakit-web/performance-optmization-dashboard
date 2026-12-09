-- ============================================================================
-- Test Suite 03: Historical Reporting Math, Scheduled + Logged Accountability,
--                Historical Cancellation, Soft-Deleted Assignment Preservation,
--                Asia/Kolkata Timezone, Conflict Resolution & Offline Quarantine
-- Target runtime: Local Supabase / PostgreSQL 15+ with pgTAP (`supabase test db`)
-- ============================================================================

BEGIN;

SET LOCAL search_path = public, extensions, app_core, pg_catalog;

SELECT plan(50);

-- ----------------------------------------------------------------------------
-- Fixture setup (all historical report windows use deterministic 2024-* dates)
-- ----------------------------------------------------------------------------
CREATE TEMP TABLE _t3_ids (
  ws                    uuid,
  ws_ist                uuid,
  u_sup                 uuid,
  u_staff               uuid,
  dept                  uuid,
  dept_ist              uuid,
  cat                   uuid,
  cat_ist               uuid,
  qual_std              uuid,
  qual_exc              uuid,
  qual_std_ist          uuid,
  staff                 uuid,
  staff_ist             uuid,
  assign_eq1            uuid,
  assign_eq2            uuid,
  assign_rev            uuid,
  assign_tie            uuid,
  assign_zero           uuid,
  assign_unlogged       uuid,
  assign_canc_zero      uuid,
  assign_canc_log       uuid,
  assign_canc_after     uuid,
  assign_after          uuid,
  assign_arch_logged    uuid,
  assign_arch_after     uuid,
  assign_arch_during    uuid,
  assign_sync           uuid,
  assign_ist_hist       uuid,
  assign_ist_sync       uuid,
  idem_replay           uuid,
  idem_quar_app         uuid,
  idem_quar_rej         uuid,
  res_idem_app          uuid,
  idem_conflict         uuid
);

CREATE TEMP TABLE _t3_state (
  k   text  PRIMARY KEY,
  val jsonb NOT NULL
);

GRANT SELECT ON _t3_ids TO authenticated;
GRANT SELECT, INSERT, UPDATE ON _t3_state TO authenticated;

DO $$
DECLARE
  v_ws                 uuid := gen_random_uuid();
  v_ws_ist             uuid := gen_random_uuid();
  v_u_sup              uuid := gen_random_uuid();
  v_u_staff            uuid := gen_random_uuid();
  v_dept               uuid := gen_random_uuid();
  v_dept_ist           uuid := gen_random_uuid();
  v_cat                uuid := gen_random_uuid();
  v_cat_ist            uuid := gen_random_uuid();
  v_role_sup           uuid;
  v_role_staff         uuid;
  v_role_sup_ist       uuid;
  v_role_staff_ist     uuid;
  v_qual_std           uuid;
  v_qual_exc           uuid;
  v_qual_std_ist       uuid;
  v_staff_sup          uuid := gen_random_uuid();
  v_staff              uuid := gen_random_uuid();
  v_staff_sup_ist      uuid := gen_random_uuid();
  v_staff_ist          uuid := gen_random_uuid();

  -- Historical reporting assignments (deterministic 2024-* windows)
  v_assign_eq1         uuid := gen_random_uuid();
  v_assign_eq2         uuid := gen_random_uuid();
  v_assign_rev         uuid := gen_random_uuid();
  v_assign_tie         uuid := gen_random_uuid();
  v_assign_zero        uuid := gen_random_uuid();
  v_assign_unlogged    uuid := gen_random_uuid();
  v_assign_canc_zero   uuid := gen_random_uuid();
  v_assign_canc_log    uuid := gen_random_uuid();
  v_assign_canc_after  uuid := gen_random_uuid();
  v_assign_after       uuid := gen_random_uuid();
  v_assign_arch_logged uuid := gen_random_uuid();
  v_assign_arch_after  uuid := gen_random_uuid();
  v_assign_arch_during uuid := gen_random_uuid();

  -- Offline sync & Asia/Kolkata assignments
  v_assign_sync        uuid := gen_random_uuid();
  v_assign_ist_hist    uuid := gen_random_uuid();
  v_assign_ist_sync    uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES
    (v_u_sup,   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sup-t3@example.invalid',   '', now(), '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_u_staff, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'staff-t3@example.invalid', '', now(), '{}'::jsonb, '{}'::jsonb, now(), now());

  INSERT INTO app_core.workspaces (id, name, slug, timezone)
  VALUES
    (v_ws,     'Reporting Desk UTC', 'reporting-desk-utc-t3', 'UTC'),
    (v_ws_ist, 'Mumbai Desk IST',    'mumbai-desk-ist-t3',    'Asia/Kolkata');

  PERFORM app_core.seed_workspace_defaults(v_ws);
  PERFORM app_core.seed_workspace_defaults(v_ws_ist);

  INSERT INTO app_core.profiles (id, email, full_name, default_workspace_id)
  VALUES
    (v_u_sup,   'sup-t3@example.invalid',   'Supervisor Rep', v_ws),
    (v_u_staff, 'staff-t3@example.invalid', 'Staff Rep',      v_ws);

  INSERT INTO app_core.departments (id, workspace_id, name, code)
  VALUES
    (v_dept,     v_ws,     'Features Desk', 'FEAT'),
    (v_dept_ist, v_ws_ist, 'India Bureau',  'IND');

  INSERT INTO app_core.operation_categories (id, workspace_id, name, unit_label)
  VALUES
    (v_cat,     v_ws,     'Feature Edits', 'edits'),
    (v_cat_ist, v_ws_ist, 'Wire Despatches', 'items');

  SELECT id INTO v_role_sup       FROM app_core.role_definitions WHERE workspace_id = v_ws     AND role_key = 'floor_supervisor';
  SELECT id INTO v_role_staff     FROM app_core.role_definitions WHERE workspace_id = v_ws     AND role_key = 'floor_staff';
  SELECT id INTO v_role_sup_ist   FROM app_core.role_definitions WHERE workspace_id = v_ws_ist AND role_key = 'floor_supervisor';
  SELECT id INTO v_role_staff_ist FROM app_core.role_definitions WHERE workspace_id = v_ws_ist AND role_key = 'floor_staff';
  SELECT id INTO v_qual_std       FROM app_core.quality_options  WHERE workspace_id = v_ws     AND code = 'standard';
  SELECT id INTO v_qual_exc       FROM app_core.quality_options  WHERE workspace_id = v_ws     AND code = 'exception_flagged';
  SELECT id INTO v_qual_std_ist   FROM app_core.quality_options  WHERE workspace_id = v_ws_ist AND code = 'standard';

  INSERT INTO app_core.staff_profiles (id, workspace_id, profile_id, department_id, role_definition_id, employee_code, display_name)
  VALUES
    (v_staff_sup,     v_ws,     v_u_sup,   v_dept,     v_role_sup,       'SUP-R1',   'Supervisor Rep'),
    (v_staff,         v_ws,     v_u_staff, v_dept,     v_role_staff,     'STF-R1',   'Staff Rep'),
    (v_staff_sup_ist, v_ws_ist, v_u_sup,   v_dept_ist, v_role_sup_ist,   'SUP-IST1', 'Supervisor IST'),
    (v_staff_ist,     v_ws_ist, v_u_staff, v_dept_ist, v_role_staff_ist, 'STF-IST1', 'Staff IST');

  -- 1. Two distinct assignments with identical target_quantity = 50 (window: 2024-01-01..2024-01-05)
  INSERT INTO app_core.work_assignments (
    id, workspace_id, department_id, assigned_staff_id, category_id,
    assigned_by_profile_id, title, target_quantity, scheduled_date, created_at, updated_at
  ) VALUES
    (v_assign_eq1, v_ws, v_dept, v_staff, v_cat, v_u_sup, 'Identical Target 1', 50, DATE '2024-01-02', TIMESTAMPTZ '2024-01-01 08:00:00+00', TIMESTAMPTZ '2024-01-01 08:00:00+00'),
    (v_assign_eq2, v_ws, v_dept, v_staff, v_cat, v_u_sup, 'Identical Target 2', 50, DATE '2024-01-02', TIMESTAMPTZ '2024-01-01 08:00:00+00', TIMESTAMPTZ '2024-01-01 08:00:00+00');

  INSERT INTO app_core.daily_performance_logs (
    workspace_id, staff_profile_id, work_assignment_id, category_id,
    quality_option_id, recorded_by_profile_id, log_date,
    assigned_target_quantity, completed_quantity, work_duration_minutes, server_received_at
  ) VALUES
    (v_ws, v_staff, v_assign_eq1, v_cat, v_qual_std, v_u_staff, DATE '2024-01-02', 50, 15, 30,   TIMESTAMPTZ '2024-01-02 12:00:00+00'),
    (v_ws, v_staff, v_assign_eq1, v_cat, v_qual_std, v_u_staff, DATE '2024-01-03', 50, 15, 45,   TIMESTAMPTZ '2024-01-03 12:00:00+00'),
    (v_ws, v_staff, v_assign_eq2, v_cat, v_qual_exc, v_u_staff, DATE '2024-01-03', 50, 40, NULL, TIMESTAMPTZ '2024-01-03 16:00:00+00');

  -- 2. Target revisions across time (window: 2024-02-01..2024-02-10)
  INSERT INTO app_core.work_assignments (
    id, workspace_id, department_id, assigned_staff_id, category_id,
    assigned_by_profile_id, title, target_quantity, scheduled_date, created_at, updated_at
  ) VALUES (
    v_assign_rev, v_ws, v_dept, v_staff, v_cat, v_u_sup, 'Revised Target Assign', 40,
    DATE '2024-02-02', TIMESTAMPTZ '2024-01-31 09:00:00+00', TIMESTAMPTZ '2024-01-31 09:00:00+00'
  );

  INSERT INTO app_core.daily_performance_logs (
    workspace_id, staff_profile_id, work_assignment_id, category_id,
    quality_option_id, recorded_by_profile_id, log_date,
    assigned_target_quantity, completed_quantity, server_received_at
  ) VALUES (
    v_ws, v_staff, v_assign_rev, v_cat, v_qual_std, v_u_staff,
    DATE '2024-02-02', 40, 30, TIMESTAMPTZ '2024-02-02 15:00:00+00'
  );

  UPDATE app_core.work_assignments
  SET target_quantity = 60, version = version + 1, updated_at = TIMESTAMPTZ '2024-02-05 10:00:00+00'
  WHERE id = v_assign_rev;

  UPDATE app_core.work_assignments
  SET target_quantity = 90, version = version + 1, updated_at = TIMESTAMPTZ '2024-02-15 10:00:00+00'
  WHERE id = v_assign_rev;

  -- 3. Identical-timestamp target revisions (window: 2024-03-01..2024-03-05)
  INSERT INTO app_core.work_assignments (
    id, workspace_id, department_id, assigned_staff_id, category_id,
    assigned_by_profile_id, title, target_quantity, scheduled_date, created_at, updated_at
  ) VALUES (
    v_assign_tie, v_ws, v_dept, v_staff, v_cat, v_u_sup, 'Same-TS Revision', 55,
    DATE '2024-03-02', TIMESTAMPTZ '2024-03-01 10:00:00+00', TIMESTAMPTZ '2024-03-01 10:00:00+00'
  );

  UPDATE app_core.work_assignments
  SET target_quantity = 85, version = version + 1, updated_at = TIMESTAMPTZ '2024-03-01 10:00:00+00'
  WHERE id = v_assign_tie;

  -- 4. Zero target assignment (window: 2024-04-01..2024-04-05)
  INSERT INTO app_core.work_assignments (
    id, workspace_id, department_id, assigned_staff_id, category_id,
    assigned_by_profile_id, title, target_quantity, scheduled_date, created_at, updated_at
  ) VALUES (
    v_assign_zero, v_ws, v_dept, v_staff, v_cat, v_u_sup, 'Zero Target Task', 0,
    DATE '2024-04-02', TIMESTAMPTZ '2024-04-01 08:00:00+00', TIMESTAMPTZ '2024-04-01 08:00:00+00'
  );

  -- 5. Scheduled + Logged Accountability & Historical Cancellation (window: 2024-05-01..2024-05-10)
  --    a) Non-cancelled scheduled in period, ZERO logs -> INCLUDED (target 20)
  --    b) Cancelled DURING period (2024-05-02), ZERO logs -> EXCLUDED (target 99)
  --    c) Cancelled DURING period (2024-05-06), WITH 1 log -> INCLUDED (target 30)
  --    d) Active during period, ZERO logs, cancelled AFTER period (2024-05-15) -> INCLUDED (target 45)
  --    e) Created AFTER period_end_ts (2024-05-12) -> EXCLUDED (target 77)
  INSERT INTO app_core.work_assignments (
    id, workspace_id, department_id, assigned_staff_id, category_id,
    assigned_by_profile_id, title, target_quantity, scheduled_date, assignment_status, created_at, updated_at
  ) VALUES
    (v_assign_unlogged,   v_ws, v_dept, v_staff, v_cat, v_u_sup, 'Unlogged Active',        20, DATE '2024-05-03', 'assigned',  TIMESTAMPTZ '2024-05-01 08:00:00+00', TIMESTAMPTZ '2024-05-01 08:00:00+00'),
    (v_assign_canc_zero,  v_ws, v_dept, v_staff, v_cat, v_u_sup, 'Cancelled During Zero',  99, DATE '2024-05-04', 'assigned',  TIMESTAMPTZ '2024-05-01 08:00:00+00', TIMESTAMPTZ '2024-05-01 08:00:00+00'),
    (v_assign_canc_log,   v_ws, v_dept, v_staff, v_cat, v_u_sup, 'Cancelled With Log',     30, DATE '2024-05-05', 'assigned',  TIMESTAMPTZ '2024-05-01 08:00:00+00', TIMESTAMPTZ '2024-05-01 08:00:00+00'),
    (v_assign_canc_after, v_ws, v_dept, v_staff, v_cat, v_u_sup, 'Cancelled After Period', 45, DATE '2024-05-07', 'assigned',  TIMESTAMPTZ '2024-05-01 08:00:00+00', TIMESTAMPTZ '2024-05-01 08:00:00+00'),
    (v_assign_after,      v_ws, v_dept, v_staff, v_cat, v_u_sup, 'Created After End',      77, DATE '2024-05-06', 'assigned',  TIMESTAMPTZ '2024-05-12 08:00:00+00', TIMESTAMPTZ '2024-05-12 08:00:00+00');

  UPDATE app_core.work_assignments
  SET assignment_status = 'cancelled', version = version + 1, updated_at = TIMESTAMPTZ '2024-05-02 10:00:00+00'
  WHERE id = v_assign_canc_zero;

  INSERT INTO app_core.daily_performance_logs (
    workspace_id, staff_profile_id, work_assignment_id, category_id,
    quality_option_id, recorded_by_profile_id, log_date,
    assigned_target_quantity, completed_quantity, server_received_at
  ) VALUES (
    v_ws, v_staff, v_assign_canc_log, v_cat, v_qual_std, v_u_staff,
    DATE '2024-05-05', 30, 10, TIMESTAMPTZ '2024-05-05 14:00:00+00'
  );

  UPDATE app_core.work_assignments
  SET assignment_status = 'cancelled', version = version + 1, updated_at = TIMESTAMPTZ '2024-05-06 10:00:00+00'
  WHERE id = v_assign_canc_log;

  UPDATE app_core.work_assignments
  SET assignment_status = 'cancelled', version = version + 1, updated_at = TIMESTAMPTZ '2024-05-15 10:00:00+00'
  WHERE id = v_assign_canc_after;

  -- 6. Soft-deleted assignment historical lifecycle (window: 2024-06-01..2024-06-10)
  --    a) Logged assignment archived TODAY (target 40, completed 20) -> INCLUDED
  --    b) Zero-log assignment archived AFTER period (2024-06-15, target 60) -> INCLUDED
  --    c) Zero-log assignment archived DURING period (2024-06-04, target 80) -> EXCLUDED
  INSERT INTO app_core.work_assignments (
    id, workspace_id, department_id, assigned_staff_id, category_id,
    assigned_by_profile_id, title, target_quantity, scheduled_date, created_at, updated_at
  ) VALUES
    (v_assign_arch_logged, v_ws, v_dept, v_staff, v_cat, v_u_sup, 'Archived With Logs',    40, DATE '2024-06-03', TIMESTAMPTZ '2024-06-01 08:00:00+00', TIMESTAMPTZ '2024-06-01 08:00:00+00'),
    (v_assign_arch_after,  v_ws, v_dept, v_staff, v_cat, v_u_sup, 'Archived After Period', 60, DATE '2024-06-05', TIMESTAMPTZ '2024-06-01 08:00:00+00', TIMESTAMPTZ '2024-06-01 08:00:00+00'),
    (v_assign_arch_during, v_ws, v_dept, v_staff, v_cat, v_u_sup, 'Archived During Zero',  80, DATE '2024-06-06', TIMESTAMPTZ '2024-06-01 08:00:00+00', TIMESTAMPTZ '2024-06-01 08:00:00+00');

  INSERT INTO app_core.daily_performance_logs (
    workspace_id, staff_profile_id, work_assignment_id, category_id,
    quality_option_id, recorded_by_profile_id, log_date,
    assigned_target_quantity, completed_quantity, server_received_at
  ) VALUES (
    v_ws, v_staff, v_assign_arch_logged, v_cat, v_qual_std, v_u_staff,
    DATE '2024-06-03', 40, 20, TIMESTAMPTZ '2024-06-03 14:00:00+00'
  );

  UPDATE app_core.work_assignments
  SET deleted_at = now(), version = version + 1, updated_at = now()
  WHERE id = v_assign_arch_logged;

  UPDATE app_core.work_assignments
  SET deleted_at = TIMESTAMPTZ '2024-06-15 10:00:00+00', version = version + 1, updated_at = TIMESTAMPTZ '2024-06-15 10:00:00+00'
  WHERE id = v_assign_arch_after;

  UPDATE app_core.work_assignments
  SET deleted_at = TIMESTAMPTZ '2024-06-04 10:00:00+00', version = version + 1, updated_at = TIMESTAMPTZ '2024-06-04 10:00:00+00'
  WHERE id = v_assign_arch_during;

  -- 7. Offline sync assignment (created 10 days ago, initial target 50, updated later to 80)
  INSERT INTO app_core.work_assignments (
    id, workspace_id, department_id, assigned_staff_id, category_id,
    assigned_by_profile_id, title, target_quantity, scheduled_date, created_at, updated_at
  ) VALUES (
    v_assign_sync, v_ws, v_dept, v_staff, v_cat, v_u_sup, 'Offline Sync Task', 50,
    (now() AT TIME ZONE 'UTC')::date - 5, now() - interval '10 days', now() - interval '10 days'
  );

  -- 8. Non-UTC Asia/Kolkata (UTC+05:30) historical boundary & offline sync fixtures
  --    2024-07-05 23:59:59.999999+05:30 == 2024-07-05 18:29:59.999999+00
  --    rev 1 = 30 (2024-07-01 05:00+00), rev 2 = 65 (2024-07-05 18:00+00 = 23:30 IST inside window),
  --    rev 3 = 95 (2024-07-05 19:00+00 = 00:30 IST on 2024-07-06 outside window!)
  INSERT INTO app_core.work_assignments (
    id, workspace_id, department_id, assigned_staff_id, category_id,
    assigned_by_profile_id, title, target_quantity, scheduled_date, created_at, updated_at
  ) VALUES
    (v_assign_ist_hist, v_ws_ist, v_dept_ist, v_staff_ist, v_cat_ist, v_u_sup, 'IST Boundary Task', 30,
     DATE '2024-07-05', TIMESTAMPTZ '2024-07-01 05:00:00+00', TIMESTAMPTZ '2024-07-01 05:00:00+00'),
    (v_assign_ist_sync, v_ws_ist, v_dept_ist, v_staff_ist, v_cat_ist, v_u_sup, 'IST Offline Task',  40,
     (now() AT TIME ZONE 'Asia/Kolkata')::date - 5, now() - interval '10 days', now() - interval '10 days');

  UPDATE app_core.work_assignments
  SET target_quantity = 65, version = version + 1, updated_at = TIMESTAMPTZ '2024-07-05 18:00:00+00'
  WHERE id = v_assign_ist_hist;

  UPDATE app_core.work_assignments
  SET target_quantity = 95, version = version + 1, updated_at = TIMESTAMPTZ '2024-07-05 19:00:00+00'
  WHERE id = v_assign_ist_hist;

  INSERT INTO _t3_ids VALUES (
    v_ws, v_ws_ist, v_u_sup, v_u_staff, v_dept, v_dept_ist, v_cat, v_cat_ist,
    v_qual_std, v_qual_exc, v_qual_std_ist, v_staff, v_staff_ist,
    v_assign_eq1, v_assign_eq2, v_assign_rev, v_assign_tie, v_assign_zero,
    v_assign_unlogged, v_assign_canc_zero, v_assign_canc_log, v_assign_canc_after, v_assign_after,
    v_assign_arch_logged, v_assign_arch_after, v_assign_arch_during,
    v_assign_sync, v_assign_ist_hist, v_assign_ist_sync,
    gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()
  );
END $$;

-- ----------------------------------------------------------------------------
-- Switch to Supervisor session for historical reporting checks
-- ----------------------------------------------------------------------------
DO $$
DECLARE v_uid uuid;
BEGIN
  SELECT u_sup INTO v_uid FROM _t3_ids;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
END $$;
SET LOCAL ROLE authenticated;

-- Tests 1–6: Identical targets (50 + 50 = 100), multiple logs, optional durations, exception count
SELECT is(
  ((public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-01-01', DATE '2024-01-05')) ->> 'assignment_target_total')::numeric,
  100::numeric,
  'Two distinct assignments with identical target 50 sum to 100 (deduplicated by work_assignment_id)'
);

SELECT is(
  ((public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-01-01', DATE '2024-01-05')) ->> 'total_completed_quantity')::numeric,
  70::numeric,
  'Multiple logs across two assignments sum completed_quantity accurately (15 + 15 + 40 = 70)'
);

SELECT is(
  ((public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-01-01', DATE '2024-01-05')) ->> 'total_duration_minutes')::bigint,
  75::bigint,
  'Optional work_duration_minutes sums only logged durations (30 + 45 = 75)'
);

SELECT is(
  ((public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-01-01', DATE '2024-01-05')) ->> 'duration_logged_count')::integer,
  2,
  'duration_logged_count accurately reports 2 logs with duration'
);

SELECT is(
  ((public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-01-01', DATE '2024-01-05')) ->> 'duration_missing_count')::integer,
  1,
  'duration_missing_count accurately reports 1 log with NULL duration'
);

SELECT is(
  ((public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-01-01', DATE '2024-01-05')) ->> 'exception_flagged_count')::integer,
  1,
  'exception_flagged_count aggregates via configurable quality_options.is_exception_flag'
);

-- Tests 7–9: Target revisions before/during/after period (strict separation of 3 target concepts)
SELECT is(
  ((public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-02-01', DATE '2024-02-10') -> 'assignments' -> 0) ->> 'period_effective_target')::numeric,
  60::numeric,
  'Historical report uses period_effective_target = 60 effective at period_end_ts'
);

SELECT is(
  ((public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-02-01', DATE '2024-02-10') -> 'assignments' -> 0) ->> 'current_assignment_target')::numeric,
  90::numeric,
  'Historical report exposes current_assignment_target = 90 separately from period_effective_target'
);

SELECT is(
  ((public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-02-01', DATE '2024-02-10') -> 'assignments' -> 0) ->> 'latest_log_target_snapshot')::numeric,
  40::numeric,
  'Historical report preserves latest_log_target_snapshot = 40 distinctly from revised targets'
);

-- Test 10: Identical-timestamp revisions break ties via revision_no DESC, history_seq DESC
SELECT is(
  ((public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-03-01', DATE '2024-03-05') -> 'assignments' -> 0) ->> 'period_effective_target')::numeric,
  85::numeric,
  'Same-timestamp target revisions deterministically select highest revision_no / history_seq (85)'
);

-- Tests 11–12: Zero target returns NULL for combined_target_total and completion_percentage
SELECT is(
  (public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-04-01', DATE '2024-04-05')) ->> 'combined_target_total',
  NULL,
  'Zero combined target returns NULL for combined_target_total'
);

SELECT is(
  (public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-04-01', DATE '2024-04-05')) ->> 'completion_percentage',
  NULL,
  'Zero combined target returns NULL for completion_percentage (no division by zero)'
);

-- Tests 13–17: Scheduled + Logged Accountability + Historical Cancellation Status History
SELECT is(
  ((public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-05-01', DATE '2024-05-10')) ->> 'in_period_assignments_count')::integer,
  3,
  'Accountability includes unlogged active + logged cancelled + zero-log cancelled AFTER period (excludes cancelled-during-zero and post-period)'
);

SELECT is(
  ((public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-05-01', DATE '2024-05-10')) ->> 'logged_assignments_count')::integer,
  1,
  'logged_assignments_count equals 1 (cancelled assignment with log)'
);

SELECT is(
  ((public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-05-01', DATE '2024-05-10')) ->> 'unlogged_assignments_count')::integer,
  2,
  'unlogged_assignments_count equals 2 (unlogged active + zero-log cancelled after period)'
);

SELECT is(
  ((public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-05-01', DATE '2024-05-10')) ->> 'assignment_target_total')::numeric,
  95::numeric,
  'Accountability target total includes 20 + 30 + 45 = 95 using historical cancellation timestamps'
);

SELECT is(
  (
    SELECT (elem ->> 'period_effective_status') || '|' || (elem ->> 'assignment_status')
    FROM jsonb_array_elements(
      public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-05-01', DATE '2024-05-10') -> 'assignments'
    ) AS elem
    WHERE (elem ->> 'work_assignment_id')::uuid = (SELECT assign_canc_after FROM _t3_ids)
  ),
  'assigned|cancelled',
  'Assignment cancelled after period_end_ts shows period_effective_status = assigned and current status = cancelled'
);

-- Tests 18–21: Soft-deleted assignment historical lifecycle (denominator preservation + archived after period)
SELECT is(
  ((public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-06-01', DATE '2024-06-10')) ->> 'in_period_assignments_count')::integer,
  2,
  'Soft-deleted historical reporting retains archived-with-logs + archived-after-period; excludes archived-during-zero'
);

SELECT is(
  ((public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-06-01', DATE '2024-06-10')) ->> 'assignment_target_total')::numeric,
  100::numeric,
  'Archiving an assignment today preserves its historical target (40 + 60 = 100) in the denominator'
);

SELECT is(
  ((public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-06-01', DATE '2024-06-10')) ->> 'completion_percentage')::numeric,
  20.00::numeric,
  'Historical completion_percentage remains accurate (20 / 100 = 20.00%) after assignment archival'
);

SELECT is(
  (
    SELECT ((elem ->> 'is_archived')::boolean) AND ((elem ->> 'title') LIKE '%(Archived)')
    FROM jsonb_array_elements(
      public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-06-01', DATE '2024-06-10') -> 'assignments'
    ) AS elem
    WHERE (elem ->> 'work_assignment_id')::uuid = (SELECT assign_arch_logged FROM _t3_ids)
  ),
  true,
  'Soft-deleted assignment in historical report carries is_archived = true and (Archived) title suffix'
);

-- ----------------------------------------------------------------------------
-- Tests 22–23: Missing mandatory target history & status history raise integrity errors
-- ----------------------------------------------------------------------------
RESET ROLE;
ALTER TABLE app_core.work_assignment_target_history DISABLE TRIGGER block_target_history_mutation;
DELETE FROM app_core.work_assignment_target_history
WHERE work_assignment_id = (SELECT assign_zero FROM _t3_ids);
ALTER TABLE app_core.work_assignment_target_history ENABLE TRIGGER block_target_history_mutation;

DO $$
DECLARE v_uid uuid;
BEGIN
  SELECT u_sup INTO v_uid FROM _t3_ids;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
END $$;
SET LOCAL ROLE authenticated;

SELECT throws_ok(
  $$
    SELECT public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-04-01', DATE '2024-04-05');
  $$,
  'P0001',
  'missing_assignment_target_history',
  'Missing mandatory work_assignment_target_history raises missing_assignment_target_history (no silent fallback)'
);

RESET ROLE;
ALTER TABLE app_core.work_assignment_status_history DISABLE TRIGGER block_status_history_mutation;
DELETE FROM app_core.work_assignment_status_history
WHERE work_assignment_id = (SELECT assign_zero FROM _t3_ids);
ALTER TABLE app_core.work_assignment_status_history ENABLE TRIGGER block_status_history_mutation;

DO $$
DECLARE v_uid uuid;
BEGIN
  SELECT u_sup INTO v_uid FROM _t3_ids;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
END $$;
SET LOCAL ROLE authenticated;

SELECT throws_ok(
  $$
    SELECT public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-04-01', DATE '2024-04-05');
  $$,
  'P0001',
  'missing_assignment_status_history',
  'Missing mandatory work_assignment_status_history raises missing_assignment_status_history'
);

-- ----------------------------------------------------------------------------
-- Update assign_sync target to 80 on server & verify get_current_assignment_progress
-- ----------------------------------------------------------------------------
DO $$
DECLARE v_t _t3_ids%ROWTYPE;
BEGIN
  SELECT * INTO v_t FROM _t3_ids;
  PERFORM public.apply_outbox_mutation(
    v_t.ws, gen_random_uuid(), 'update', 'work_assignments', v_t.assign_sync, 1,
    jsonb_build_object('target_quantity', 80, 'change_reason', 'Mid-shift quota update')
  );
END $$;

-- Tests 24–25: public.get_current_assignment_progress
SELECT is(
  (
    SELECT (p.current_assignment_target = 80 AND p.target_revision_count = 2)
    FROM public.get_current_assignment_progress((SELECT ws FROM _t3_ids), (SELECT staff FROM _t3_ids), NULL) p
    WHERE p.work_assignment_id = (SELECT assign_sync FROM _t3_ids)
  ),
  true,
  'get_current_assignment_progress returns live current_assignment_target (80) and target_revision_count (2)'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.get_current_assignment_progress((SELECT ws FROM _t3_ids), (SELECT staff FROM _t3_ids), NULL) p
    WHERE p.work_assignment_id = (SELECT assign_arch_logged FROM _t3_ids)
  ),
  0,
  'get_current_assignment_progress excludes soft-deleted assignments from live progress view'
);

-- ----------------------------------------------------------------------------
-- Switch to Floor Staff session for offline grace window, conflict & quarantine tests
-- ----------------------------------------------------------------------------
RESET ROLE;
DO $$
DECLARE v_uid uuid;
BEGIN
  SELECT u_staff INTO v_uid FROM _t3_ids;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
END $$;
SET LOCAL ROLE authenticated;

-- Tests 26–30: Midnight crossing (23:55 offline creation on yesterday, synced today within 24h grace)
DO $$
DECLARE
  v_t   _t3_ids%ROWTYPE;
  v_res jsonb;
BEGIN
  SELECT * INTO v_t FROM _t3_ids;
  v_res := public.apply_outbox_mutation(
    v_t.ws,
    v_t.idem_replay,
    'create',
    'daily_performance_logs',
    gen_random_uuid(),
    NULL,
    jsonb_build_object(
      'staff_profile_id', v_t.staff,
      'work_assignment_id', v_t.assign_sync,
      'category_id', v_t.cat,
      'quality_option_id', v_t.qual_std,
      'log_date', (now() AT TIME ZONE 'UTC')::date - 1,
      'client_observed_target_quantity', 50,
      'completed_quantity', 22,
      'client_recorded_at', ((((now() AT TIME ZONE 'UTC')::date - 1)::timestamp + time '23:55:00') AT TIME ZONE 'UTC')
    )
  );
  INSERT INTO _t3_state (k, val) VALUES ('midnight_res', v_res);
END $$;

SELECT is(
  (SELECT val ->> 'status' FROM _t3_state WHERE k = 'midnight_res'),
  'committed',
  '23:55 offline creation synced next day within bounded 24h grace commits directly'
);

SELECT ok(
  (
    SELECT
      ((val -> 'record' ->> 'log_date')::date = (now() AT TIME ZONE 'UTC')::date - 1)
      AND ((val -> 'record' ->> 'client_recorded_at')::timestamptz < (val -> 'record' ->> 'server_received_at')::timestamptz)
    FROM _t3_state
    WHERE k = 'midnight_res'
  ),
  'Midnight offline log preserves original log_date and stores client_recorded_at separately from server_received_at'
);

SELECT is(
  (SELECT (val -> 'record' ->> 'assigned_target_quantity')::numeric FROM _t3_state WHERE k = 'midnight_res'),
  80::numeric,
  'Server canonical target (80) overrides stale client_observed_target_quantity (50) during offline sync'
);

SELECT is(
  (SELECT (val -> 'record' ->> 'client_observed_target_quantity')::numeric FROM _t3_state WHERE k = 'midnight_res'),
  50::numeric,
  'Untrusted client_observed_target_quantity (50) is preserved separately for diagnostics'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.audit_events ae
    JOIN _t3_state r ON r.k = 'midnight_res'
    WHERE ae.entity_id = (r.val -> 'record' ->> 'id')::uuid
      AND ae.action = 'target_snapshot_mismatch'
  ),
  1,
  'Target mismatch emits immutable target_snapshot_mismatch audit event'
);

-- Tests 31–32: Idempotency replay & payload mismatch
SELECT is(
  (
    SELECT public.apply_outbox_mutation(
      t.ws,
      t.idem_replay,
      'create',
      'daily_performance_logs',
      (r.val -> 'record' ->> 'id')::uuid,
      NULL,
      jsonb_build_object(
        'staff_profile_id', t.staff,
        'work_assignment_id', t.assign_sync,
        'category_id', t.cat,
        'quality_option_id', t.qual_std,
        'log_date', (now() AT TIME ZONE 'UTC')::date - 1,
        'client_observed_target_quantity', 50,
        'completed_quantity', 22,
        'client_recorded_at', ((((now() AT TIME ZONE 'UTC')::date - 1)::timestamp + time '23:55:00') AT TIME ZONE 'UTC')
      )
    ) ->> 'status'
    FROM _t3_ids t
    JOIN _t3_state r ON r.k = 'midnight_res'
  ),
  'deduplicated',
  'Replaying an identical outbox mutation with same idempotency_key returns deduplicated'
);

SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws,
      t.idem_replay,
      'create',
      'daily_performance_logs',
      gen_random_uuid(),
      NULL,
      jsonb_build_object(
        'staff_profile_id', t.staff,
        'category_id', t.cat,
        'quality_option_id', t.qual_std,
        'log_date', (now() AT TIME ZONE 'UTC')::date - 1,
        'completed_quantity', 999
      )
    )
    FROM _t3_ids t;
  $$,
  '22023',
  'idempotency_payload_mismatch',
  'Reusing an idempotency_key with a different payload raises idempotency_payload_mismatch'
);

-- Tests 33–35: Optimistic concurrency conflict detection & public.resolve_outbox_conflict
DO $$
DECLARE
  v_t          _t3_ids%ROWTYPE;
  v_log_id     uuid := gen_random_uuid();
  v_conflict   jsonb;
BEGIN
  SELECT * INTO v_t FROM _t3_ids;
  -- Create a same-day log (v1)
  PERFORM public.apply_outbox_mutation(
    v_t.ws, gen_random_uuid(), 'create', 'daily_performance_logs', v_log_id, NULL,
    jsonb_build_object(
      'staff_profile_id', v_t.staff,
      'work_assignment_id', v_t.assign_sync,
      'category_id', v_t.cat,
      'quality_option_id', v_t.qual_std,
      'log_date', (now() AT TIME ZONE 'UTC')::date,
      'completed_quantity', 10
    )
  );
  -- Advance to v2
  PERFORM public.apply_outbox_mutation(
    v_t.ws, gen_random_uuid(), 'update', 'daily_performance_logs', v_log_id, 1,
    jsonb_build_object('completed_quantity', 15)
  );
  -- Attempt stale update with base_version = 1 using idem_conflict -> conflict (must NOT burn key)
  v_conflict := public.apply_outbox_mutation(
    v_t.ws, v_t.idem_conflict, 'update', 'daily_performance_logs', v_log_id, 1,
    jsonb_build_object('completed_quantity', 20)
  );
  INSERT INTO _t3_state (k, val) VALUES ('conflict_res', v_conflict);
END $$;

SELECT is(
  (
    SELECT (val ->> 'status') || '|v' || (val ->> 'server_version')
    FROM _t3_state
    WHERE k = 'conflict_res'
  ),
  'conflict|v2',
  'Stale base_version returns optimistic concurrency status = conflict with server_version = 2'
);

SELECT is(
  (
    SELECT public.resolve_outbox_conflict(
      t.ws,
      gen_random_uuid(),
      'daily_performance_logs',
      (r.val ->> 'entity_id')::uuid,
      2,
      'accept_server',
      '{}'::jsonb
    ) ->> 'status'
    FROM _t3_ids t
    JOIN _t3_state r ON r.k = 'conflict_res'
  ),
  'accepted_server',
  'resolve_outbox_conflict with accept_server returns accepted_server and authoritative snapshot'
);

SELECT is(
  (
    SELECT (res ->> 'status') || '|v' || (res ->> 'version')
    FROM (
      SELECT public.resolve_outbox_conflict(
        t.ws,
        gen_random_uuid(),
        'daily_performance_logs',
        (r.val ->> 'entity_id')::uuid,
        2,
        'keep_local',
        jsonb_build_object('completed_quantity', 21)
      ) AS res
      FROM _t3_ids t
      JOIN _t3_state r ON r.k = 'conflict_res'
    ) sub
  ),
  'committed|v3',
  'resolve_outbox_conflict with keep_local against current server_version = 2 commits v3'
);

-- Test 36: Future log_date hard-rejected
SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws, gen_random_uuid(), 'create', 'daily_performance_logs', gen_random_uuid(), NULL,
      jsonb_build_object(
        'staff_profile_id', t.staff,
        'category_id', t.cat,
        'quality_option_id', t.qual_std,
        'log_date', (now() AT TIME ZONE 'UTC')::date + 1,
        'completed_quantity', 5
      )
    )
    FROM _t3_ids t;
  $$,
  '22023',
  'future_log_date_not_allowed',
  'Future-dated offline submission is hard-rejected'
);

-- Tests 37–44: Expired (>24h, using today - 3 / today - 4 to avoid midnight flake) quarantine workflow
DO $$
DECLARE
  v_t   _t3_ids%ROWTYPE;
  v_res jsonb;
BEGIN
  SELECT * INTO v_t FROM _t3_ids;

  v_res := public.apply_outbox_mutation(
    v_t.ws,
    v_t.idem_quar_app,
    'create',
    'daily_performance_logs',
    gen_random_uuid(),
    NULL,
    jsonb_build_object(
      'staff_profile_id', v_t.staff,
      'work_assignment_id', v_t.assign_sync,
      'category_id', v_t.cat,
      'quality_option_id', v_t.qual_std,
      'log_date', (now() AT TIME ZONE 'UTC')::date - 3,
      'completed_quantity', 11,
      -- Tampered client timestamp pretending to be right now
      'client_recorded_at', now()
    )
  );
  INSERT INTO _t3_state (k, val) VALUES ('quar_app_res', v_res);

  v_res := public.apply_outbox_mutation(
    v_t.ws,
    v_t.idem_quar_rej,
    'create',
    'daily_performance_logs',
    gen_random_uuid(),
    NULL,
    jsonb_build_object(
      'staff_profile_id', v_t.staff,
      'work_assignment_id', v_t.assign_sync,
      'category_id', v_t.cat,
      'quality_option_id', v_t.qual_std,
      'log_date', (now() AT TIME ZONE 'UTC')::date - 4,
      'completed_quantity', 7
    )
  );
  INSERT INTO _t3_state (k, val) VALUES ('quar_rej_res', v_res);
END $$;

SELECT is(
  (SELECT val ->> 'status' FROM _t3_state WHERE k = 'quar_app_res'),
  'quarantined',
  'Expired (>24h) offline submission commits cleanly via non-throwing quarantine branch'
);

SELECT is(
  (SELECT (val ->> 'client_clock_skew_flagged')::boolean FROM _t3_state WHERE k = 'quar_app_res'),
  true,
  'Tampered client_recorded_at does not bypass server grace window and flags client_clock_skew_flagged'
);

-- Tests 39–40: Non-UTC Asia/Kolkata (UTC+05:30) offline grace window & expiry (as Floor Staff)
SELECT is(
  (
    SELECT public.apply_outbox_mutation(
      t.ws_ist,
      gen_random_uuid(),
      'create',
      'daily_performance_logs',
      gen_random_uuid(),
      NULL,
      jsonb_build_object(
        'staff_profile_id', t.staff_ist,
        'work_assignment_id', t.assign_ist_sync,
        'category_id', t.cat_ist,
        'quality_option_id', t.qual_std_ist,
        'log_date', (now() AT TIME ZONE 'Asia/Kolkata')::date - 1,
        'completed_quantity', 12,
        'client_recorded_at', ((((now() AT TIME ZONE 'Asia/Kolkata')::date - 1)::timestamp + time '23:55:00') AT TIME ZONE 'Asia/Kolkata')
      )
    ) ->> 'status'
    FROM _t3_ids t
  ),
  'committed',
  'Asia/Kolkata workspace commits 23:55 IST offline creation within bounded 24h workspace grace window'
);

SELECT is(
  (
    SELECT public.apply_outbox_mutation(
      t.ws_ist,
      gen_random_uuid(),
      'create',
      'daily_performance_logs',
      gen_random_uuid(),
      NULL,
      jsonb_build_object(
        'staff_profile_id', t.staff_ist,
        'work_assignment_id', t.assign_ist_sync,
        'category_id', t.cat_ist,
        'quality_option_id', t.qual_std_ist,
        'log_date', (now() AT TIME ZONE 'Asia/Kolkata')::date - 3,
        'completed_quantity', 6
      )
    ) ->> 'status'
    FROM _t3_ids t
  ),
  'quarantined',
  'Asia/Kolkata workspace quarantines expired (>24h) offline submission'
);

-- Switch to Supervisor session (simulating cross-device review + Asia/Kolkata report boundary)
RESET ROLE;
DO $$
DECLARE v_uid uuid;
BEGIN
  SELECT u_sup INTO v_uid FROM _t3_ids;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
END $$;
SET LOCAL ROLE authenticated;

-- Test 41: Asia/Kolkata reporting boundary precision (23:30 IST included, 00:30 IST next day excluded)
SELECT is(
  (
    ((public.get_performance_report((SELECT ws_ist FROM _t3_ids), DATE '2024-07-01', DATE '2024-07-05') -> 'assignments' -> 0) ->> 'period_effective_target')::numeric
  ),
  65::numeric,
  'Asia/Kolkata historical report includes 23:30 IST target revision (65) and excludes 00:30 IST next-day revision (95)'
);

SELECT is(
  (
    SELECT q.status
    FROM public.quarantined_log_submissions q
    JOIN _t3_state r ON r.k = 'quar_app_res'
    WHERE q.id = (r.val ->> 'quarantine_id')::uuid
  ),
  'pending_review',
  'Quarantined submission is visible cross-device to authorized workspace supervisor'
);

-- Tests 43–47: Supervisor approval, single materialization, replay dedupe, double-resolution guard, rejection
DO $$
DECLARE
  v_t   _t3_ids%ROWTYPE;
  v_qid uuid;
  v_res jsonb;
BEGIN
  SELECT * INTO v_t FROM _t3_ids;
  SELECT (val ->> 'quarantine_id')::uuid INTO v_qid FROM _t3_state WHERE k = 'quar_app_res';
  v_res := public.resolve_quarantined_submission(
    v_t.ws,
    v_qid,
    'approve',
    'Confirmed shift connectivity outage on floor tablet',
    v_t.res_idem_app,
    1
  );
  INSERT INTO _t3_state (k, val) VALUES ('resolve_app', v_res);
END $$;

SELECT is(
  (SELECT val ->> 'status' FROM _t3_state WHERE k = 'resolve_app'),
  'committed',
  'Supervisor approves quarantined submission with mandatory resolution_reason'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.daily_performance_logs l
    JOIN _t3_state r ON r.k = 'quar_app_res'
    WHERE l.quarantined_submission_id = (r.val ->> 'quarantine_id')::uuid
  ),
  1,
  'Approved quarantined submission materializes exactly one daily_performance_logs row'
);

SELECT is(
  (
    SELECT public.resolve_quarantined_submission(
      t.ws,
      (r.val ->> 'quarantine_id')::uuid,
      'approve',
      'Confirmed shift connectivity outage on floor tablet',
      t.res_idem_app,
      1
    ) ->> 'status'
    FROM _t3_ids t
    JOIN _t3_state r ON r.k = 'quar_app_res'
  ),
  'deduplicated',
  'Replaying quarantine approval with same resolution_idempotency_key returns deduplicated'
);

-- Critical Security fix verification (formerly Test 32): exact P0001 quarantined_submission_already_resolved
SELECT throws_ok(
  $$
    SELECT public.resolve_quarantined_submission(
      t.ws,
      (r.val ->> 'quarantine_id')::uuid,
      'reject',
      'Second resolution attempt after approval',
      gen_random_uuid(),
      2
    )
    FROM _t3_ids t
    JOIN _t3_state r ON r.k = 'quar_app_res';
  $$,
  'P0001',
  'quarantined_submission_already_resolved',
  'Second resolution on an already-resolved quarantined submission raises exact P0001 quarantined_submission_already_resolved'
);

SELECT is(
  (
    SELECT (
      (res -> 'quarantine_record' ->> 'status') = 'rejected'
      AND (res -> 'quarantine_record' ->> 'resulting_log_id') IS NULL
    )
    FROM (
      SELECT public.resolve_quarantined_submission(
        t.ws,
        (r.val ->> 'quarantine_id')::uuid,
        'reject',
        'Duplicate entry already recorded on paper backup',
        gen_random_uuid(),
        1
      ) AS res
      FROM _t3_ids t
      JOIN _t3_state r ON r.k = 'quar_rej_res'
    ) sub
  ),
  true,
  'Supervisor rejection retains quarantined submission with status = rejected and NULL resulting_log_id'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.audit_events ae
    JOIN _t3_state r ON r.k = 'quar_rej_res'
    WHERE ae.entity_type = 'quarantined_log_submissions'
      AND ae.entity_id = (r.val ->> 'quarantine_id')::uuid
      AND ae.action = 'quarantine_rejected'
  ),
  1,
  'Quarantine rejection writes immutable quarantine_rejected audit event'
);

-- ----------------------------------------------------------------------------
-- Test 49: Soft-deleted dimension preserves historical reporting with (Archived) label
-- ----------------------------------------------------------------------------
RESET ROLE;
UPDATE app_core.departments
SET deleted_at = now(), is_active = false, version = version + 1
WHERE id = (SELECT dept FROM _t3_ids);

DO $$
DECLARE v_uid uuid;
BEGIN
  SELECT u_sup INTO v_uid FROM _t3_ids;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
END $$;
SET LOCAL ROLE authenticated;

SELECT ok(
  (
    SELECT (
      (public.get_performance_report((SELECT ws FROM _t3_ids), DATE '2024-01-01', DATE '2024-01-05') -> 'assignments' -> 0)
      ->> 'department_name'
    ) LIKE '%(Archived)'
  ),
  'Soft-deleted department preserves historical report rows with (Archived) label suffix'
);

-- ----------------------------------------------------------------------------
-- Test 50: Idempotency key was NOT burned when earlier mutation returned conflict
-- ----------------------------------------------------------------------------
RESET ROLE;
DO $$
DECLARE v_uid uuid;
BEGIN
  SELECT u_staff INTO v_uid FROM _t3_ids;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
END $$;
SET LOCAL ROLE authenticated;

SELECT is(
  (
    SELECT (res ->> 'status') || '|v' || (res ->> 'version')
    FROM (
      SELECT public.apply_outbox_mutation(
        t.ws,
        t.idem_conflict,
        'update',
        'daily_performance_logs',
        (r.val ->> 'entity_id')::uuid,
        3,
        jsonb_build_object('completed_quantity', 25)
      ) AS res
      FROM _t3_ids t
      JOIN _t3_state r ON r.k = 'conflict_res'
    ) sub
  ),
  'committed|v4',
  'Optimistic concurrency conflict does not burn idempotency_key; retrying with updated base_version commits v4'
);

SELECT * FROM finish();

ROLLBACK;
