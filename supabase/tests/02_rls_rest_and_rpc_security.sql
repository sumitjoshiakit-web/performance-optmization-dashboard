-- ============================================================================
-- Test Suite 02: FORCE RLS, Direct REST View Hardening, Privilege Escalation
--                Defense & SECURITY INVOKER RPC Boundaries
-- Target runtime: Local Supabase / PostgreSQL 15+ with pgTAP (`supabase test db`)
-- ============================================================================

BEGIN;

SET LOCAL search_path = public, extensions, app_core, pg_catalog;

SELECT plan(75);

-- ----------------------------------------------------------------------------
-- Tests 1–11: Structural security guarantees (FORCE RLS, extensions, zero anon,
--             and privilege boundaries for ALL 7 public SECURITY INVOKER RPCs)
-- ----------------------------------------------------------------------------
SELECT is(
  (
    SELECT count(*)::integer
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'app_core'
      AND c.relkind = 'r'
      AND c.relrowsecurity = true
      AND c.relforcerowsecurity = true
  ),
  14,
  'All 14 app_core tables have BOTH ENABLE and FORCE ROW LEVEL SECURITY'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM information_schema.role_table_grants
    WHERE grantee = 'anon'
      AND table_schema IN ('app_core', 'public')
      AND table_name IN (
        'workspaces', 'profiles', 'role_definitions', 'departments',
        'operation_categories', 'quality_options', 'staff_profiles',
        'work_assignments', 'work_assignment_target_history',
        'work_assignment_status_history', 'daily_performance_logs',
        'quarantined_log_submissions', 'idempotency_keys', 'audit_events'
      )
  ),
  0,
  'anon role holds zero table or view privileges on all 14 app_core tables and 13 public views'
);

SELECT is(
  has_schema_privilege('authenticated', 'extensions', 'USAGE')
    AND NOT has_schema_privilege('anon', 'extensions', 'USAGE'),
  true,
  'extensions schema grants USAGE to authenticated and revokes USAGE from anon'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef = false
      AND p.proname IN (
        'apply_outbox_mutation',
        'resolve_outbox_conflict',
        'resolve_quarantined_submission',
        'get_performance_report',
        'get_current_assignment_progress',
        'update_own_profile',
        'seed_workspace_defaults'
      )
  ),
  7,
  'All 7 public RPCs are configured strictly as SECURITY INVOKER (zero public SECURITY DEFINER)'
);

SELECT is(
  NOT has_function_privilege('anon', 'public.apply_outbox_mutation(uuid,uuid,text,text,uuid,integer,jsonb)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.apply_outbox_mutation(uuid,uuid,text,text,uuid,integer,jsonb)', 'EXECUTE'),
  true,
  'Privilege boundary verified for public.apply_outbox_mutation (anon=false, authenticated=true)'
);

SELECT is(
  NOT has_function_privilege('anon', 'public.resolve_outbox_conflict(uuid,uuid,text,uuid,integer,text,jsonb)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.resolve_outbox_conflict(uuid,uuid,text,uuid,integer,text,jsonb)', 'EXECUTE'),
  true,
  'Privilege boundary verified for public.resolve_outbox_conflict (anon=false, authenticated=true)'
);

SELECT is(
  NOT has_function_privilege('anon', 'public.resolve_quarantined_submission(uuid,uuid,text,text,uuid,integer)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.resolve_quarantined_submission(uuid,uuid,text,text,uuid,integer)', 'EXECUTE'),
  true,
  'Privilege boundary verified for public.resolve_quarantined_submission (anon=false, authenticated=true)'
);

SELECT is(
  NOT has_function_privilege('anon', 'public.get_performance_report(uuid,date,date,uuid,uuid,uuid)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.get_performance_report(uuid,date,date,uuid,uuid,uuid)', 'EXECUTE'),
  true,
  'Privilege boundary verified for public.get_performance_report (anon=false, authenticated=true)'
);

SELECT is(
  NOT has_function_privilege('anon', 'public.get_current_assignment_progress(uuid,uuid,uuid)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.get_current_assignment_progress(uuid,uuid,uuid)', 'EXECUTE'),
  true,
  'Privilege boundary verified for public.get_current_assignment_progress (anon=false, authenticated=true)'
);

SELECT is(
  NOT has_function_privilege('anon', 'public.update_own_profile(text,uuid)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.update_own_profile(text,uuid)', 'EXECUTE'),
  true,
  'Privilege boundary verified for public.update_own_profile (anon=false, authenticated=true)'
);

SELECT is(
  NOT has_function_privilege('anon', 'public.seed_workspace_defaults(uuid)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.seed_workspace_defaults(uuid)', 'EXECUTE'),
  true,
  'Privilege boundary verified for public.seed_workspace_defaults (anon=false, authenticated=true)'
);

-- ----------------------------------------------------------------------------
-- Fixture setup across two workspaces, admin, supervisors, staff & multi-workspace user
-- ----------------------------------------------------------------------------
CREATE TEMP TABLE _t2_ids (
  ws_a           uuid,
  ws_b           uuid,
  u_admin_a      uuid,
  u_sup_a        uuid,
  u_staff_a      uuid,
  u_staff_b      uuid,
  u_sup_b        uuid,
  u_multi        uuid,
  dept_a         uuid,
  dept_b         uuid,
  cat_a          uuid,
  cat_b          uuid,
  role_admin_a   uuid,
  role_sup_a     uuid,
  role_staff_a   uuid,
  qual_std_a     uuid,
  qual_std_b     uuid,
  staff_sup_a    uuid,
  staff_a        uuid,
  staff_b        uuid,
  assign_a       uuid,
  assign_b       uuid,
  log_today_a    uuid,
  log_prev_a           uuid,
  log_b                uuid,
  quarantine_a         uuid,
  role_custom_inuse_a  uuid,
  role_custom_unused_a uuid,
  role_archived_adm_a  uuid,
  staff_custom_a       uuid,
  staff_legacy_adm_a   uuid,
  staff_sup_created_a  uuid,
  u_onboard_a          uuid,
  staff_unlinked_a     uuid
);

GRANT SELECT ON _t2_ids TO authenticated;

DO $$
DECLARE
  v_ws_a         uuid := gen_random_uuid();
  v_ws_b         uuid := gen_random_uuid();
  v_u_admin_a    uuid := gen_random_uuid();
  v_u_sup_a      uuid := gen_random_uuid();
  v_u_staff_a    uuid := gen_random_uuid();
  v_u_staff_b    uuid := gen_random_uuid();
  v_u_sup_b      uuid := gen_random_uuid();
  v_u_multi      uuid := gen_random_uuid();
  v_dept_a       uuid := gen_random_uuid();
  v_dept_b       uuid := gen_random_uuid();
  v_cat_a        uuid := gen_random_uuid();
  v_cat_b        uuid := gen_random_uuid();
  v_role_admin_a uuid;
  v_role_sup_a   uuid;
  v_role_staff_a uuid;
  v_role_sup_b   uuid;
  v_role_staff_b uuid;
  v_qual_std_a   uuid;
  v_qual_std_b   uuid;
  v_staff_adm_a  uuid := gen_random_uuid();
  v_staff_sup_a  uuid := gen_random_uuid();
  v_staff_a      uuid := gen_random_uuid();
  v_staff_b      uuid := gen_random_uuid();
  v_staff_sup_b  uuid := gen_random_uuid();
  v_staff_m_a    uuid := gen_random_uuid();
  v_staff_m_b    uuid := gen_random_uuid();
  v_assign_a     uuid := gen_random_uuid();
  v_assign_b     uuid := gen_random_uuid();
  v_log_prev_a   uuid := gen_random_uuid();
  v_log_b                uuid := gen_random_uuid();
  v_quarantine_a         uuid := gen_random_uuid();
  v_role_custom_inuse_a  uuid := gen_random_uuid();
  v_role_custom_unused_a uuid := gen_random_uuid();
  v_role_archived_adm_a  uuid := gen_random_uuid();
  v_staff_custom_a       uuid := gen_random_uuid();
  v_staff_legacy_adm_a   uuid := gen_random_uuid();
  v_staff_sup_created_a  uuid := gen_random_uuid();
  v_u_onboard_a          uuid := gen_random_uuid();
  v_staff_unlinked_a     uuid := gen_random_uuid();
  v_today                date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES
    (v_u_admin_a,   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'adma-t2@example.invalid',    '', now(), '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_u_sup_a,     '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'supa-t2@example.invalid',    '', now(), '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_u_staff_a,   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'staffa-t2@example.invalid',  '', now(), '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_u_staff_b,   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'staffb-t2@example.invalid',  '', now(), '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_u_sup_b,     '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'supb-t2@example.invalid',    '', now(), '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_u_multi,     '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'multi-t2@example.invalid',   '', now(), '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_u_onboard_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'onboard-t2@example.invalid', '', now(), '{}'::jsonb, '{}'::jsonb, now(), now());

  INSERT INTO app_core.workspaces (id, name, slug, timezone)
  VALUES
    (v_ws_a, 'Workspace A', 'workspace-a-t2', 'UTC'),
    (v_ws_b, 'Workspace B', 'workspace-b-t2', 'UTC');

  PERFORM app_core.seed_workspace_defaults(v_ws_a);
  PERFORM app_core.seed_workspace_defaults(v_ws_b);

  INSERT INTO app_core.profiles (id, email, full_name, default_workspace_id)
  VALUES
    (v_u_admin_a,   'adma-t2@example.invalid',    'Admin A',      v_ws_a),
    (v_u_sup_a,     'supa-t2@example.invalid',    'Supervisor A', v_ws_a),
    (v_u_staff_a,   'staffa-t2@example.invalid',  'Staff A',      v_ws_a),
    (v_u_staff_b,   'staffb-t2@example.invalid',  'Staff B',      v_ws_a),
    (v_u_sup_b,     'supb-t2@example.invalid',    'Supervisor B', v_ws_b),
    (v_u_multi,     'multi-t2@example.invalid',   'Multi User',   v_ws_a),
    (v_u_onboard_a, 'onboard-t2@example.invalid', 'Onboard User', NULL);

  INSERT INTO app_core.departments (id, workspace_id, name, code)
  VALUES
    (v_dept_a, v_ws_a, 'Desk A', 'DSKA'),
    (v_dept_b, v_ws_b, 'Desk B', 'DSKB');

  INSERT INTO app_core.operation_categories (id, workspace_id, name, unit_label)
  VALUES
    (v_cat_a, v_ws_a, 'Articles', 'articles'),
    (v_cat_b, v_ws_b, 'Posts', 'posts');

  SELECT id INTO v_role_admin_a FROM app_core.role_definitions WHERE workspace_id = v_ws_a AND role_key = 'workspace_admin';
  SELECT id INTO v_role_sup_a   FROM app_core.role_definitions WHERE workspace_id = v_ws_a AND role_key = 'floor_supervisor';
  SELECT id INTO v_role_staff_a FROM app_core.role_definitions WHERE workspace_id = v_ws_a AND role_key = 'floor_staff';
  SELECT id INTO v_role_sup_b   FROM app_core.role_definitions WHERE workspace_id = v_ws_b AND role_key = 'floor_supervisor';
  SELECT id INTO v_role_staff_b FROM app_core.role_definitions WHERE workspace_id = v_ws_b AND role_key = 'floor_staff';

  SELECT id INTO v_qual_std_a FROM app_core.quality_options WHERE workspace_id = v_ws_a AND code = 'standard';
  SELECT id INTO v_qual_std_b FROM app_core.quality_options WHERE workspace_id = v_ws_b AND code = 'standard';

  -- Custom roles for archived-role lifecycle & recovery tests
  INSERT INTO app_core.role_definitions (id, workspace_id, role_key, display_name, permissions, is_system_default)
  VALUES
    (
      v_role_custom_inuse_a, v_ws_a, 'copy_desk_inuse', 'Copy Desk (In Use)',
      jsonb_build_object(
        'can_view_workspace_logs', false, 'can_manage_workspace_logs', false,
        'can_manage_assignments', false, 'can_resolve_quarantine', false,
        'can_manage_staff', false, 'can_configure_workspace', false, 'can_export_reports', false
      ),
      false
    ),
    (
      v_role_custom_unused_a, v_ws_a, 'copy_desk_unused', 'Copy Desk (Unused)',
      jsonb_build_object(
        'can_view_workspace_logs', false, 'can_manage_workspace_logs', false,
        'can_manage_assignments', false, 'can_resolve_quarantine', false,
        'can_manage_staff', false, 'can_configure_workspace', false, 'can_export_reports', false
      ),
      false
    ),
    (
      v_role_archived_adm_a, v_ws_a, 'legacy_admin_role', 'Legacy Admin Role',
      jsonb_build_object(
        'can_view_workspace_logs', true, 'can_manage_workspace_logs', true,
        'can_manage_assignments', true, 'can_resolve_quarantine', true,
        'can_manage_staff', true, 'can_configure_workspace', true, 'can_export_reports', true
      ),
      false
    );

  INSERT INTO app_core.staff_profiles (id, workspace_id, profile_id, department_id, role_definition_id, employee_code, display_name)
  VALUES
    (v_staff_adm_a,        v_ws_a, v_u_admin_a, v_dept_a, v_role_admin_a,        'ADM-A',      'Admin A'),
    (v_staff_sup_a,        v_ws_a, v_u_sup_a,   v_dept_a, v_role_sup_a,          'SUP-A',      'Supervisor A'),
    (v_staff_a,            v_ws_a, v_u_staff_a, v_dept_a, v_role_staff_a,        'STF-A',      'Staff A'),
    (v_staff_b,            v_ws_a, v_u_staff_b, v_dept_a, v_role_staff_a,        'STF-B',      'Staff B'),
    (v_staff_sup_b,        v_ws_b, v_u_sup_b,   v_dept_b, v_role_sup_b,          'SUP-B',      'Supervisor B'),
    -- Multi-workspace user: supervisor in WS A, floor_staff in WS B
    (v_staff_m_a,          v_ws_a, v_u_multi,   v_dept_a, v_role_sup_a,          'MULTI-A',    'Multi User A'),
    (v_staff_m_b,          v_ws_b, v_u_multi,   v_dept_b, v_role_staff_b,        'MULTI-B',    'Multi User B'),
    -- Staff referencing custom active role & pre-existing archived admin role (for recovery test)
    (v_staff_custom_a,     v_ws_a, NULL,        v_dept_a, v_role_custom_inuse_a, 'STF-CUST-A', 'Custom Role Staff'),
    (v_staff_legacy_adm_a, v_ws_a, NULL,        v_dept_a, v_role_archived_adm_a, 'STF-LADM-A', 'Legacy Archived Admin Staff');

  -- Simulate a pre-existing legacy archived role reference (constraint trigger is DEFERRABLE;
  -- Test 63 reassigns v_staff_legacy_adm_a to an active role via workspace_admin recovery).
  UPDATE app_core.role_definitions
  SET deleted_at = now(), version = version + 1
  WHERE id = v_role_archived_adm_a;

  INSERT INTO app_core.work_assignments (
    id, workspace_id, department_id, assigned_staff_id, category_id,
    assigned_by_profile_id, title, target_quantity, scheduled_date, created_at, updated_at
  ) VALUES
    (v_assign_a, v_ws_a, v_dept_a, v_staff_a, v_cat_a, v_u_sup_a, 'Assign A', 40, v_today - 2, now() - interval '5 days', now() - interval '5 days'),
    (v_assign_b, v_ws_a, v_dept_a, v_staff_b, v_cat_a, v_u_sup_a, 'Assign B', 40, v_today - 2, now() - interval '5 days', now() - interval '5 days');

  -- Pre-existing prior-day log for Staff A (old server_received_at = 2 days ago) and a log for Staff B
  INSERT INTO app_core.daily_performance_logs (
    id, workspace_id, staff_profile_id, work_assignment_id, category_id,
    quality_option_id, recorded_by_profile_id, log_date,
    assigned_target_quantity, completed_quantity, server_received_at
  ) VALUES
    (v_log_prev_a, v_ws_a, v_staff_a, v_assign_a, v_cat_a, v_qual_std_a, v_u_staff_a, v_today - 2, 40, 12, now() - interval '2 days'),
    (v_log_b,      v_ws_a, v_staff_b, v_assign_b, v_cat_a, v_qual_std_a, v_u_staff_b, v_today,     40, 15, now());

  -- Pre-existing pending quarantined submission in WS A
  INSERT INTO app_core.quarantined_log_submissions (
    id, workspace_id, staff_profile_id, work_assignment_id, category_id,
    quality_option_id, submitted_by_profile_id, source_idempotency_key,
    log_date, completed_quantity, server_received_at, status
  ) VALUES (
    v_quarantine_a, v_ws_a, v_staff_a, v_assign_a, v_cat_a,
    v_qual_std_a, v_u_staff_a, gen_random_uuid(),
    v_today - 3, 9, now(), 'pending_review'
  );

  INSERT INTO _t2_ids VALUES (
    v_ws_a, v_ws_b, v_u_admin_a, v_u_sup_a, v_u_staff_a, v_u_staff_b, v_u_sup_b, v_u_multi,
    v_dept_a, v_dept_b, v_cat_a, v_cat_b, v_role_admin_a, v_role_sup_a, v_role_staff_a,
    v_qual_std_a, v_qual_std_b, v_staff_sup_a, v_staff_a, v_staff_b, v_assign_a, v_assign_b,
    gen_random_uuid(), v_log_prev_a, v_log_b, v_quarantine_a,
    v_role_custom_inuse_a, v_role_custom_unused_a, v_role_archived_adm_a,
    v_staff_custom_a, v_staff_legacy_adm_a, v_staff_sup_created_a,
    v_u_onboard_a, v_staff_unlinked_a
  );
END $$;

-- ----------------------------------------------------------------------------
-- Switch into authenticated Staff A session
-- ----------------------------------------------------------------------------
DO $$
DECLARE v_uid uuid;
BEGIN
  SELECT u_staff_a INTO v_uid FROM _t2_ids;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
END $$;
SET LOCAL ROLE authenticated;

-- ----------------------------------------------------------------------------
-- Tests 12–20: Direct view writes, immutable tables, profiles.email & update_own_profile
-- ----------------------------------------------------------------------------
SELECT throws_ok(
  $$
    INSERT INTO public.daily_performance_logs (
      workspace_id, staff_profile_id, category_id, quality_option_id,
      recorded_by_profile_id, log_date, assigned_target_quantity, completed_quantity
    )
    SELECT t.ws_a, t.staff_a, t.cat_a, t.qual_std_a, t.u_staff_a,
           (now() AT TIME ZONE 'UTC')::date, 10, 5
    FROM _t2_ids t;
  $$,
  '42501',
  'permission denied for view daily_performance_logs',
  'Direct INSERT on public.daily_performance_logs view is blocked with 42501'
);

SELECT throws_ok(
  $$
    UPDATE public.work_assignments
    SET assignment_status = 'in_progress'
    WHERE id = (SELECT assign_a FROM _t2_ids);
  $$,
  '42501',
  'permission denied for view work_assignments',
  'Direct UPDATE on public.work_assignments view is blocked with 42501'
);

SELECT throws_ok(
  $$
    DELETE FROM public.daily_performance_logs
    WHERE id = (SELECT log_prev_a FROM _t2_ids);
  $$,
  '42501',
  'permission denied for view daily_performance_logs',
  'Direct DELETE on public.daily_performance_logs view is blocked with 42501'
);

SELECT throws_ok(
  $$
    INSERT INTO app_core.audit_events (workspace_id, entity_type, entity_id, action)
    SELECT t.ws_a, 'daily_performance_logs', gen_random_uuid(), 'forged'
    FROM _t2_ids t;
  $$,
  '42501',
  'permission denied for table audit_events',
  'Authenticated role cannot INSERT directly into immutable app_core.audit_events'
);

SELECT throws_ok(
  $$
    INSERT INTO app_core.work_assignment_target_history (
      workspace_id, work_assignment_id, revision_no, target_quantity, effective_from, changed_by_profile_id
    )
    SELECT t.ws_a, t.assign_a, 99, 999, now(), t.u_staff_a
    FROM _t2_ids t;
  $$,
  '42501',
  'permission denied for table work_assignment_target_history',
  'Authenticated role cannot INSERT directly into immutable app_core.work_assignment_target_history'
);

SELECT throws_ok(
  $$
    INSERT INTO app_core.work_assignment_status_history (
      workspace_id, work_assignment_id, revision_no, assignment_status, effective_from, changed_by_profile_id
    )
    SELECT t.ws_a, t.assign_a, 99, 'completed', now(), t.u_staff_a
    FROM _t2_ids t;
  $$,
  '42501',
  'permission denied for table work_assignment_status_history',
  'Authenticated role cannot INSERT directly into immutable app_core.work_assignment_status_history'
);

SELECT throws_ok(
  $$
    UPDATE app_core.profiles
    SET email = 'spoofed@example.invalid'
    WHERE id = (SELECT u_staff_a FROM _t2_ids);
  $$,
  '42501',
  'permission denied for table profiles',
  'Column-level grants block authenticated user from mutating profiles.email'
);

SELECT is(
  (
    SELECT public.update_own_profile('Staff Alpha Updated', t.ws_a) ->> 'status'
    FROM _t2_ids t
  ),
  'committed',
  'public.update_own_profile updates authenticated caller full_name and valid default_workspace_id'
);

SELECT throws_ok(
  $$
    SELECT public.update_own_profile('Staff Alpha Updated', t.ws_b)
    FROM _t2_ids t;
  $$,
  '42501',
  'workspace_membership_required',
  'public.update_own_profile rejects setting default_workspace_id to a non-member workspace'
);

-- ----------------------------------------------------------------------------
-- Tests 21–31: SECURITY INVOKER RPC + FORCE RLS + Same-day self-edit + soft-delete policy
-- ----------------------------------------------------------------------------
SELECT is(
  (
    SELECT public.apply_outbox_mutation(
      t.ws_a,
      gen_random_uuid(),
      'create',
      'daily_performance_logs',
      t.log_today_a,
      NULL,
      jsonb_build_object(
        'staff_profile_id', t.staff_a,
        'work_assignment_id', t.assign_a,
        'category_id', t.cat_a,
        'quality_option_id', t.qual_std_a,
        'log_date', (now() AT TIME ZONE 'UTC')::date,
        'completed_quantity', 10
      )
    ) ->> 'status'
    FROM _t2_ids t
  ),
  'committed',
  'Staff A creates own log through SECURITY INVOKER apply_outbox_mutation passing FORCE RLS'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.daily_performance_logs l, _t2_ids t
    WHERE l.id = t.log_today_a
  ),
  1,
  'Staff A reads newly created own log through read-only security_invoker public view'
);

SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'create', 'daily_performance_logs', gen_random_uuid(), NULL,
      jsonb_build_object(
        'staff_profile_id', t.staff_b,
        'category_id', t.cat_a,
        'quality_option_id', t.qual_std_a,
        'log_date', (now() AT TIME ZONE 'UTC')::date,
        'completed_quantity', 5
      )
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'staff_impersonation_forbidden',
  'Staff A cannot impersonate Staff B when creating a performance log'
);

-- Anti-enumeration check (formerly Test 14): Staff A cannot see Staff B's assignment due to RLS
SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'create', 'daily_performance_logs', gen_random_uuid(), NULL,
      jsonb_build_object(
        'staff_profile_id', t.staff_a,
        'work_assignment_id', t.assign_b,
        'category_id', t.cat_a,
        'quality_option_id', t.qual_std_a,
        'log_date', (now() AT TIME ZONE 'UTC')::date,
        'completed_quantity', 5
      )
    )
    FROM _t2_ids t;
  $$,
  '23503',
  'work_assignment_not_found',
  'Staff A referencing RLS-hidden Staff B assignment returns anti-enumeration 23503 work_assignment_not_found'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.daily_performance_logs l, _t2_ids t
    WHERE l.id = t.log_b
  ),
  0,
  'RLS hides Staff B performance logs from Staff A'
);

SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'update', 'work_assignments', t.assign_a, 1,
      jsonb_build_object('target_quantity', 500)
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'assignment_field_modification_forbidden',
  'Floor staff cannot alter target_quantity on their own work_assignment'
);

SELECT is(
  (
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'update', 'work_assignments', t.assign_a, 1,
      jsonb_build_object('assignment_status', 'in_progress')
    ) ->> 'status'
    FROM _t2_ids t
  ),
  'committed',
  'Floor staff can transition assignment_status to in_progress on their own assignment'
);

SELECT is(
  (
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'update', 'daily_performance_logs', t.log_today_a, 1,
      jsonb_build_object('completed_quantity', 14)
    ) ->> 'status'
    FROM _t2_ids t
  ),
  'committed',
  'Staff A can self-edit their own log on the same workspace calendar day'
);

-- Critical Security fix verification (formerly Test 19): exact self_edit_window_expired, NOT P0002
SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'update', 'daily_performance_logs', t.log_prev_a, 1,
      jsonb_build_object('completed_quantity', 99)
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'self_edit_window_expired',
  'Staff A editing a prior-day log receives exact 42501 self_edit_window_expired (not misleading not_found)'
);

SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'soft_delete', 'daily_performance_logs', t.log_today_a, 2,
      jsonb_build_object('edit_reason', 'Staff trying to delete own log')
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'log_soft_delete_requires_supervisor',
  'Floor staff cannot soft-delete performance logs'
);

SELECT throws_ok(
  $$
    SELECT public.resolve_quarantined_submission(
      t.ws_a, t.quarantine_a, 'approve', 'Staff trying to self-approve', gen_random_uuid(), 1
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'quarantine_resolution_forbidden',
  'Floor staff cannot resolve quarantined submissions'
);

-- ----------------------------------------------------------------------------
-- Switch into authenticated Workspace B Supervisor (cross-workspace attacker)
-- ----------------------------------------------------------------------------
RESET ROLE;
DO $$
DECLARE v_uid uuid;
BEGIN
  SELECT u_sup_b INTO v_uid FROM _t2_ids;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
END $$;
SET LOCAL ROLE authenticated;

-- Tests 32–35: Cross-workspace reads, mutations, reporting & quarantine review blocked
SELECT is(
  (
    SELECT count(*)::integer
    FROM public.daily_performance_logs l, _t2_ids t
    WHERE l.workspace_id = t.ws_a
  ),
  0,
  'Workspace B supervisor sees zero Workspace A rows via public views'
);

SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'update', 'daily_performance_logs', t.log_prev_a, 1,
      jsonb_build_object('completed_quantity', 1, 'edit_reason', 'Cross WS attempt')
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'workspace_membership_required',
  'Workspace B supervisor is blocked from mutating Workspace A logs'
);

SELECT throws_ok(
  $$
    SELECT public.get_performance_report(
      t.ws_a, (now() AT TIME ZONE 'UTC')::date - 5, (now() AT TIME ZONE 'UTC')::date
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'workspace_membership_required',
  'Workspace B supervisor is blocked from querying Workspace A performance reports'
);

SELECT throws_ok(
  $$
    SELECT public.resolve_quarantined_submission(
      t.ws_a, t.quarantine_a, 'reject', 'Cross workspace supervisor attempt', gen_random_uuid(), 1
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'workspace_membership_required',
  'Workspace B supervisor is blocked from resolving Workspace A quarantined submissions'
);

-- ----------------------------------------------------------------------------
-- Switch into Multi-Workspace User (Supervisor in WS A, Floor Staff in WS B)
-- ----------------------------------------------------------------------------
RESET ROLE;
DO $$
DECLARE v_uid uuid;
BEGIN
  SELECT u_multi INTO v_uid FROM _t2_ids;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
END $$;
SET LOCAL ROLE authenticated;

-- Tests 36–37: Multi-workspace permission isolation (no permission bleed)
SELECT ok(
  (
    SELECT count(*) >= 2
    FROM public.daily_performance_logs l, _t2_ids t
    WHERE l.workspace_id = t.ws_a
  ),
  'Multi-workspace user sees workspace-wide logs in Workspace A where they are floor_supervisor'
);

SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_b, gen_random_uuid(), 'create', 'work_assignments', gen_random_uuid(), NULL,
      jsonb_build_object(
        'department_id', t.dept_b,
        'assigned_staff_id', gen_random_uuid(),
        'category_id', t.cat_b,
        'title', 'Unauthorized WS B assignment',
        'target_quantity', 10,
        'scheduled_date', (now() AT TIME ZONE 'UTC')::date
      )
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'assignment_management_forbidden',
  'Multi-workspace user supervisor rights in Workspace A do NOT bleed into Workspace B'
);

-- ----------------------------------------------------------------------------
-- Switch into Workspace A Floor Supervisor (has can_manage_staff, lacks can_configure_workspace)
-- ----------------------------------------------------------------------------
RESET ROLE;
DO $$
DECLARE v_uid uuid;
BEGIN
  SELECT u_sup_a INTO v_uid FROM _t2_ids;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
END $$;
SET LOCAL ROLE authenticated;

-- Test 38: Supervisor-visible ownership mismatch (companion to Test 24)
SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'create', 'daily_performance_logs', gen_random_uuid(), NULL,
      jsonb_build_object(
        'staff_profile_id', t.staff_a,
        'work_assignment_id', t.assign_b,
        'category_id', t.cat_a,
        'quality_option_id', t.qual_std_a,
        'log_date', (now() AT TIME ZONE 'UTC')::date,
        'completed_quantity', 5
      )
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'assignment_staff_mismatch',
  'Supervisor logging Staff A against visible Staff B assignment fails with 42501 assignment_staff_mismatch'
);

-- Tests 39–41: Critical Security — staff_profiles privilege escalation blocked at RPC, RLS & trigger layers
SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'update', 'staff_profiles', t.staff_sup_a, 1,
      jsonb_build_object('role_definition_id', t.role_admin_a)
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'self_role_escalation_forbidden',
  'Floor supervisor cannot promote themselves to workspace_admin via apply_outbox_mutation'
);

SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'update', 'staff_profiles', t.staff_a, 1,
      jsonb_build_object('role_definition_id', t.role_admin_a)
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'role_privilege_escalation_forbidden',
  'Floor supervisor cannot promote another staff member to workspace_admin via apply_outbox_mutation'
);

SELECT throws_ok(
  $$
    UPDATE app_core.staff_profiles sp
    SET role_definition_id = t.role_admin_a
    FROM _t2_ids t
    WHERE sp.id = t.staff_a;
  $$,
  '42501',
  'role_privilege_escalation_forbidden',
  'Defense-in-depth trigger blocks floor supervisor direct SQL promotion of another user to workspace_admin'
);

-- Test 42: work_assignments.created_at immutability for supervisors
SELECT throws_ok(
  $$
    UPDATE app_core.work_assignments wa
    SET created_at = now() - interval '30 days'
    FROM _t2_ids t
    WHERE wa.id = t.assign_a;
  $$,
  '42501',
  'assignment_identity_immutable',
  'Trigger blocks supervisor from tampering with work_assignments.created_at'
);

-- Tests 43–49: Supervisor historical edit (including forward log_date correction), soft-delete, quarantine & seed_workspace_defaults
SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'update', 'daily_performance_logs', t.log_prev_a, 1,
      jsonb_build_object('completed_quantity', 18)
    )
    FROM _t2_ids t;
  $$,
  '22023',
  'historical_edit_reason_required',
  'Supervisor historical edit without edit_reason is rejected'
);

SELECT is(
  (
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'update', 'daily_performance_logs', t.log_prev_a, 1,
      jsonb_build_object(
        'completed_quantity', 18,
        'log_date', (now() AT TIME ZONE 'UTC')::date,
        'edit_reason', 'Verified against shift sheet'
      )
    ) ->> 'status'
    FROM _t2_ids t
  ),
  'committed',
  'Supervisor historical edit succeeds with edit_reason and allows correcting log_date up to current workspace today'
);

SELECT is(
  (
    SELECT ae.reason
    FROM public.audit_events ae, _t2_ids t
    WHERE ae.workspace_id = t.ws_a
      AND ae.entity_type = 'daily_performance_logs'
      AND ae.entity_id = t.log_prev_a
      AND ae.action = 'update'
    ORDER BY ae.event_seq DESC
    LIMIT 1
  ),
  'Verified against shift sheet',
  'Supervisor historical edit persists reason into immutable audit_events'
);

SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'soft_delete', 'daily_performance_logs', t.log_prev_a, 2,
      '{}'::jsonb
    )
    FROM _t2_ids t;
  $$,
  '22023',
  'historical_edit_reason_required',
  'Supervisor soft_delete on daily_performance_logs without reason is rejected'
);

SELECT is(
  (
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'soft_delete', 'daily_performance_logs', t.log_prev_a, 2,
      jsonb_build_object('edit_reason', 'Duplicate shift submission confirmed')
    ) ->> 'status'
    FROM _t2_ids t
  ),
  'committed',
  'Supervisor soft_delete on daily_performance_logs succeeds with valid audit reason'
);

SELECT throws_ok(
  $$
    SELECT public.resolve_quarantined_submission(
      t.ws_a, t.quarantine_a, 'approve', '  ', gen_random_uuid(), 1
    )
    FROM _t2_ids t;
  $$,
  '22023',
  'resolution_reason_required',
  'Supervisor quarantine resolution with blank resolution_reason is rejected'
);

SELECT throws_ok(
  $$
    SELECT public.seed_workspace_defaults(t.ws_a)
    FROM _t2_ids t;
  $$,
  '42501',
  'workspace_configuration_forbidden',
  'Floor supervisor without can_configure_workspace cannot invoke public.seed_workspace_defaults'
);

-- ----------------------------------------------------------------------------
-- Test 50: Workspace Admin can invoke public.seed_workspace_defaults idempotently
-- ----------------------------------------------------------------------------
RESET ROLE;
DO $$
DECLARE v_uid uuid;
BEGIN
  SELECT u_admin_a INTO v_uid FROM _t2_ids;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
END $$;
SET LOCAL ROLE authenticated;

SELECT is(
  (
    SELECT ((public.seed_workspace_defaults(t.ws_a)) ->> 'roles_inserted')::integer
         + ((public.seed_workspace_defaults(t.ws_a)) ->> 'quality_options_inserted')::integer
    FROM _t2_ids t
  ),
  0,
  'Workspace admin can invoke public.seed_workspace_defaults idempotently without duplicating defaults'
);

-- ----------------------------------------------------------------------------
-- Tests 51–59: Positive Floor Supervisor Staff Management, Profile Identity
--              Immutability, Archived-Role Recovery Escalation Block & Log Soft-Delete
-- ----------------------------------------------------------------------------
RESET ROLE;
DO $$
DECLARE v_uid uuid;
BEGIN
  SELECT u_sup_a INTO v_uid FROM _t2_ids;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
END $$;
SET LOCAL ROLE authenticated;

SELECT is(
  (
    SELECT public.apply_outbox_mutation(
      t.ws_a,
      gen_random_uuid(),
      'create',
      'staff_profiles',
      t.staff_sup_created_a,
      NULL,
      jsonb_build_object(
        'department_id', t.dept_a,
        'role_definition_id', t.role_staff_a,
        'employee_code', 'SUP-NEW-01',
        'display_name', 'Supervisor Onboarded Staff',
        'employment_status', 'active'
      )
    ) ->> 'status'
    FROM _t2_ids t
  ),
  'committed',
  'Legitimate floor_supervisor (can_manage_staff, no can_configure_workspace) can create a floor_staff profile'
);

SELECT is(
  (
    SELECT public.apply_outbox_mutation(
      t.ws_a,
      gen_random_uuid(),
      'update',
      'staff_profiles',
      t.staff_sup_created_a,
      1,
      jsonb_build_object(
        'display_name', 'Supervisor Updated Staff',
        'employee_code', 'SUP-NEW-01A'
      )
    ) ->> 'status'
    FROM _t2_ids t
  ),
  'committed',
  'Legitimate floor_supervisor can update permitted staff_profiles fields'
);

SELECT is(
  (
    SELECT public.apply_outbox_mutation(
      t.ws_a,
      gen_random_uuid(),
      'soft_delete',
      'staff_profiles',
      t.staff_sup_created_a,
      2,
      jsonb_build_object('edit_reason', 'Seasonal shift contract ended')
    ) ->> 'status'
    FROM _t2_ids t
  ),
  'committed',
  'Legitimate floor_supervisor can soft-delete a permitted staff_profiles record with audit reason'
);

SELECT is(
  (
    SELECT ae.action || '|' || COALESCE(ae.reason, '')
    FROM public.audit_events ae, _t2_ids t
    WHERE ae.workspace_id = t.ws_a
      AND ae.entity_type = 'staff_profiles'
      AND ae.entity_id = t.staff_sup_created_a
      AND ae.action = 'soft_delete'
    ORDER BY ae.event_seq DESC
    LIMIT 1
  ),
  'soft_delete|Seasonal shift contract ended',
  'Supervisor staff soft-delete persists immutable soft_delete audit event with reason'
);

SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'update', 'staff_profiles', t.staff_a, 1,
      jsonb_build_object('profile_id', t.u_staff_b)
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'staff_profile_identity_immutable',
  'Floor supervisor cannot reassign another staff member profile_id via apply_outbox_mutation'
);

SELECT throws_ok(
  $$
    UPDATE app_core.staff_profiles sp
    SET profile_id = t.u_staff_b
    FROM _t2_ids t
    WHERE sp.id = t.staff_a;
  $$,
  '42501',
  'permission denied for table staff_profiles',
  'Column-level grants block authenticated floor supervisor from mutating staff_profiles.profile_id in direct SQL'
);

SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'update', 'staff_profiles', t.staff_legacy_adm_a, 1,
      jsonb_build_object('role_definition_id', t.role_staff_a)
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'role_privilege_escalation_forbidden',
  'Floor supervisor cannot use archived-role recovery path to modify staff holding higher-privileged archived role'
);

SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'update', 'staff_profiles', t.staff_a, 1,
      jsonb_build_object('role_definition_id', t.role_archived_adm_a)
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'role_privilege_escalation_forbidden',
  'Floor supervisor cannot assign a higher-privileged archived role to another staff member'
);

SELECT is(
  (
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'soft_delete', 'daily_performance_logs', t.log_today_a, 2,
      jsonb_build_object('edit_reason', 'Supervisor soft-deleting same-day log for deleted-record check')
    ) ->> 'status'
    FROM _t2_ids t
  ),
  'committed',
  'Floor supervisor soft-deletes Staff A same-day log (advancing version to 3)'
);

-- ----------------------------------------------------------------------------
-- Tests 60–63: Workspace Admin Archived-Role Archival Guard, Recovery & Non-Assignability
-- ----------------------------------------------------------------------------
RESET ROLE;
DO $$
DECLARE v_uid uuid;
BEGIN
  SELECT u_admin_a INTO v_uid FROM _t2_ids;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
END $$;
SET LOCAL ROLE authenticated;

SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'soft_delete', 'role_definitions', t.role_custom_inuse_a, 1,
      jsonb_build_object('edit_reason', 'Attempting to archive role with active staff')
    )
    FROM _t2_ids t;
  $$,
  'P0001',
  'role_definition_in_use_by_active_staff',
  'Archiving a role_definition with active staff references is rejected'
);

SELECT is(
  (
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'soft_delete', 'role_definitions', t.role_custom_unused_a, 1,
      jsonb_build_object('edit_reason', 'Retiring unreferenced custom role')
    ) ->> 'status'
    FROM _t2_ids t
  ),
  'committed',
  'Archiving an unreferenced custom role_definition succeeds'
);

SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'create', 'staff_profiles', gen_random_uuid(), NULL,
      jsonb_build_object(
        'department_id', t.dept_a,
        'role_definition_id', t.role_custom_unused_a,
        'employee_code', 'ARCH-ROLE-01',
        'display_name', 'Archived Role Attempt'
      )
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'archived_role_definition_not_assignable',
  'An archived role_definition cannot be assigned to a new staff_profile'
);

SELECT is(
  (
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'update', 'staff_profiles', t.staff_legacy_adm_a, 1,
      jsonb_build_object('role_definition_id', t.role_staff_a)
    ) ->> 'status'
    FROM _t2_ids t
  ),
  'committed',
  'Workspace admin can recover and reassign a staff_profile referencing a pre-existing archived role'
);

-- ----------------------------------------------------------------------------
-- Tests 64–65: Soft-deleted same-day log canonical error & anti-enumeration
-- ----------------------------------------------------------------------------
RESET ROLE;
DO $$
DECLARE v_uid uuid;
BEGIN
  SELECT u_staff_a INTO v_uid FROM _t2_ids;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
END $$;
SET LOCAL ROLE authenticated;

SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'update', 'daily_performance_logs', t.log_today_a, 3,
      jsonb_build_object('completed_quantity', 19)
    )
    FROM _t2_ids t;
  $$,
  'P0001',
  'daily_performance_log_deleted',
  'Staff A editing their own soft-deleted same-day log receives canonical P0001 daily_performance_log_deleted'
);

RESET ROLE;
DO $$
DECLARE v_uid uuid;
BEGIN
  SELECT u_staff_b INTO v_uid FROM _t2_ids;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
END $$;
SET LOCAL ROLE authenticated;

SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a, gen_random_uuid(), 'update', 'daily_performance_logs', t.log_today_a, 3,
      jsonb_build_object('completed_quantity', 19)
    )
    FROM _t2_ids t;
  $$,
  'P0002',
  'daily_performance_log_not_found',
  'Staff B cannot probe Staff A soft-deleted log (anti-enumeration P0002 daily_performance_log_not_found)'
);

-- ----------------------------------------------------------------------------
-- Tests 66–75: Initial staff_profiles.profile_id Binding Security, Trusted
--              Server-Side Onboarding, Duplicate Binding & Immutability
-- ----------------------------------------------------------------------------
RESET ROLE;
DO $$
DECLARE v_uid uuid;
BEGIN
  SELECT u_sup_a INTO v_uid FROM _t2_ids;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
END $$;
SET LOCAL ROLE authenticated;

-- Test 66: Supervisor creates an unlinked staff profile (profile_id = NULL) successfully
SELECT is(
  (
    SELECT (res ->> 'status') = 'committed'
           AND (res -> 'record' ->> 'profile_id') IS NULL
    FROM (
      SELECT public.apply_outbox_mutation(
        t.ws_a,
        gen_random_uuid(),
        'create',
        'staff_profiles',
        t.staff_unlinked_a,
        NULL,
        jsonb_build_object(
          'department_id', t.dept_a,
          'role_definition_id', t.role_staff_a,
          'employee_code', 'UNLINKED-01',
          'display_name', 'Unlinked Invitee Staff',
          'employment_status', 'active'
        )
      ) AS res
      FROM _t2_ids t
    ) sub
  ),
  true,
  'Floor supervisor creates an unlinked staff_profile with profile_id = NULL successfully'
);

-- Test 67: Supervisor attempting to bind an arbitrary existing auth.users UUID via RPC INSERT is rejected
SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a,
      gen_random_uuid(),
      'create',
      'staff_profiles',
      gen_random_uuid(),
      NULL,
      jsonb_build_object(
        'profile_id', t.u_sup_b,
        'department_id', t.dept_a,
        'role_definition_id', t.role_staff_a,
        'employee_code', 'HIJACK-RPC-01',
        'display_name', 'Hijacked User Attempt'
      )
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'staff_profile_identity_binding_forbidden',
  'Floor supervisor cannot supply an arbitrary existing auth user UUID during staff_profiles creation via RPC'
);

-- Test 68: Direct SQL INSERT supplying profile_id as authenticated supervisor is blocked by column-level ACL
SELECT throws_ok(
  $$
    INSERT INTO app_core.staff_profiles (
      workspace_id, profile_id, department_id, role_definition_id, employee_code, display_name
    )
    SELECT t.ws_a, t.u_sup_b, t.dept_a, t.role_staff_a, 'HIJACK-SQL-01', 'Hijacked Direct SQL'
    FROM _t2_ids t;
  $$,
  '42501',
  'permission denied for table staff_profiles',
  'Column-level INSERT grants block authenticated supervisor from setting staff_profiles.profile_id in direct SQL'
);

-- Test 69: Supervisor cannot bind NULL -> non-NULL profile_id via RPC UPDATE
SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a,
      gen_random_uuid(),
      'update',
      'staff_profiles',
      t.staff_unlinked_a,
      1,
      jsonb_build_object('profile_id', t.u_onboard_a)
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'staff_profile_identity_immutable',
  'Floor supervisor cannot bind NULL -> non-NULL profile_id via apply_outbox_mutation update'
);

-- Test 70: Even workspace_admin cannot bind an arbitrary existing auth user UUID during staff_profiles INSERT
RESET ROLE;
DO $$
DECLARE v_uid uuid;
BEGIN
  SELECT u_admin_a INTO v_uid FROM _t2_ids;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
END $$;
SET LOCAL ROLE authenticated;

SELECT throws_ok(
  $$
    SELECT public.apply_outbox_mutation(
      t.ws_a,
      gen_random_uuid(),
      'create',
      'staff_profiles',
      gen_random_uuid(),
      NULL,
      jsonb_build_object(
        'profile_id', t.u_sup_b,
        'department_id', t.dept_a,
        'role_definition_id', t.role_staff_a,
        'employee_code', 'ADM-BIND-01',
        'display_name', 'Admin Arbitrary Bind Attempt'
      )
    )
    FROM _t2_ids t;
  $$,
  '42501',
  'staff_profile_identity_binding_forbidden',
  'Workspace admin cannot supply an arbitrary existing auth user UUID during staff_profiles creation via RPC'
);

-- Tests 71–74: Trusted server-side onboarding binds intended user, blocks duplicate binding & locks bound identity
RESET ROLE;
DO $$
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
END $$;

SELECT lives_ok(
  $$
    UPDATE app_core.staff_profiles sp
    SET profile_id = t.u_onboard_a,
        version    = version + 1,
        updated_at = now()
    FROM _t2_ids t
    WHERE sp.id = t.staff_unlinked_a
      AND sp.profile_id IS NULL;
  $$,
  'Trusted server-side onboarding flow binds intended auth user to unlinked staff_profile successfully'
);

SELECT throws_ok(
  $$
    DO $inner$
    DECLARE
      v_t      _t2_ids%ROWTYPE;
      v_sp2_id uuid := gen_random_uuid();
    BEGIN
      SELECT * INTO v_t FROM _t2_ids;
      INSERT INTO app_core.staff_profiles (
        id, workspace_id, profile_id, department_id, role_definition_id, employee_code, display_name
      ) VALUES (
        v_sp2_id, v_t.ws_a, NULL, v_t.dept_a, v_t.role_staff_a, 'UNLINKED-02', 'Second Unlinked Profile'
      );
      UPDATE app_core.staff_profiles
      SET profile_id = v_t.u_onboard_a, version = version + 1, updated_at = now()
      WHERE id = v_sp2_id;
    END $inner$;
  $$,
  '23505',
  'duplicate key value violates unique constraint "uq_staff_profiles_ws_profile_active"',
  'A user already bound to an active staff_profile in Workspace A cannot be bound to another staff_profile'
);

SELECT throws_ok(
  $$
    UPDATE app_core.staff_profiles sp
    SET profile_id = t.u_staff_a,
        version    = version + 1,
        updated_at = now()
    FROM _t2_ids t
    WHERE sp.id = t.staff_unlinked_a;
  $$,
  '42501',
  'staff_profile_identity_immutable',
  'Bound staff_profiles.profile_id cannot be changed to another user even in server-side context'
);

SELECT throws_ok(
  $$
    UPDATE app_core.staff_profiles sp
    SET profile_id = NULL,
        version    = version + 1,
        updated_at = now()
    FROM _t2_ids t
    WHERE sp.id = t.staff_unlinked_a;
  $$,
  '42501',
  'staff_profile_identity_immutable',
  'Bound staff_profiles.profile_id cannot be cleared to NULL even in server-side context'
);

-- Test 75: authenticated role with stripped/empty JWT (auth.uid() IS NULL) cannot bypass trigger security
SET LOCAL ROLE authenticated;

SELECT throws_ok(
  $$
    INSERT INTO app_core.staff_profiles (
      workspace_id, department_id, role_definition_id, employee_code, display_name
    )
    SELECT t.ws_a, t.dept_a, t.role_staff_a, 'NO-JWT-SPOOF', 'Unauthenticated Role Probe'
    FROM _t2_ids t;
  $$,
  '42501',
  'authentication_required',
  'authenticated role with NULL auth.uid() fails closed and cannot spoof trusted server-side onboarding'
);

SELECT * FROM finish();

ROLLBACK;
