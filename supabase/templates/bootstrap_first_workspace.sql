-- ============================================================================
-- CLI-ONLY TEMPLATE: First Workspace & First Workspace Admin Bootstrap
-- News Blog Floor Operations — Staff Performance Management System
-- ============================================================================
-- IMPORTANT SECURITY RULES:
--   1. Run ONLY from a trusted operator CLI (`psql` / Supabase CLI) against a
--      target database where Migrations 0001–0004 have already been applied.
--   2. NEVER run this from frontend code. NEVER expose `service_role` keys or
--      database superuser credentials in client bundles or `.env` VITE_ vars.
--   3. First create the initial administrator's `auth.users` account via
--      Supabase Auth Admin / Dashboard (public signup remains DISABLED), then
--      pass their real `auth.users.id` UUID via `-v admin_auth_user_id=...`.
--   4. Zero passwords, tokens, API keys, or secrets exist in this template.
--
-- Example CLI invocation (replace all values with real operator inputs):
--   psql "$SUPABASE_DB_URL" \
--     -v ON_ERROR_STOP=1 \
--     -v workspace_name='Newsroom Floor Operations' \
--     -v workspace_slug='newsroom-floor-ops' \
--     -v workspace_timezone='America/New_York' \
--     -v admin_auth_user_id='00000000-0000-0000-0000-000000000000' \
--     -v admin_email='admin@example.invalid' \
--     -v admin_full_name='Operations Admin' \
--     -v initial_department_name='Editorial Desk' \
--     -v initial_department_code='EDIT' \
--     -v admin_employee_code='ADMIN-001' \
--     -f supabase/templates/bootstrap_first_workspace.sql
-- ============================================================================

BEGIN;

-- Bind psql variables into transaction-local config parameters safely
SELECT set_config('bootstrap.workspace_name',          :'workspace_name',          true);
SELECT set_config('bootstrap.workspace_slug',          :'workspace_slug',          true);
SELECT set_config('bootstrap.workspace_timezone',      :'workspace_timezone',      true);
SELECT set_config('bootstrap.admin_auth_user_id',      :'admin_auth_user_id',      true);
SELECT set_config('bootstrap.admin_email',             :'admin_email',             true);
SELECT set_config('bootstrap.admin_full_name',         :'admin_full_name',         true);
SELECT set_config('bootstrap.initial_department_name', :'initial_department_name', true);
SELECT set_config('bootstrap.initial_department_code', :'initial_department_code', true);
SELECT set_config('bootstrap.admin_employee_code',     :'admin_employee_code',     true);

DO $$
DECLARE
  v_workspace_name     text := trim(current_setting('bootstrap.workspace_name'));
  v_workspace_slug     text := lower(trim(current_setting('bootstrap.workspace_slug')));
  v_workspace_timezone text := trim(current_setting('bootstrap.workspace_timezone'));
  v_admin_uid          uuid := trim(current_setting('bootstrap.admin_auth_user_id'))::uuid;
  v_admin_email        text := lower(trim(current_setting('bootstrap.admin_email')));
  v_admin_full_name    text := trim(current_setting('bootstrap.admin_full_name'));
  v_dept_name          text := trim(current_setting('bootstrap.initial_department_name'));
  v_dept_code          text := NULLIF(upper(trim(current_setting('bootstrap.initial_department_code'))), '');
  v_emp_code           text := upper(trim(current_setting('bootstrap.admin_employee_code')));

  v_workspace_id       uuid;
  v_department_id      uuid;
  v_admin_role_id      uuid;
  v_seed_summary       jsonb;
  v_staff_id           uuid;
BEGIN
  -- 1. Reject placeholder nil UUID or uncreated auth.users account
  IF v_admin_uid = '00000000-0000-0000-0000-000000000000'::uuid THEN
    RAISE EXCEPTION 'bootstrap_invalid_admin_uid: pass a real auth.users.id UUID';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_admin_uid) THEN
    RAISE EXCEPTION 'bootstrap_auth_user_missing: create auth.users record % before bootstrapping', v_admin_uid;
  END IF;

  PERFORM set_config('app.audit_reason', 'cli_first_workspace_bootstrap', true);

  -- 2. Create (or locate existing) initial workspace
  INSERT INTO app_core.workspaces (name, slug, timezone)
  VALUES (v_workspace_name, v_workspace_slug, v_workspace_timezone)
  ON CONFLICT (slug) DO UPDATE
    SET updated_at = app_core.workspaces.updated_at
  RETURNING id INTO v_workspace_id;

  -- 3. Seed default role definitions & Phase 1 quality options (standard, exception_flagged)
  v_seed_summary := app_core.seed_workspace_defaults(v_workspace_id);

  -- 4. Upsert admin profile row linked 1:1 with auth.users
  INSERT INTO app_core.profiles (id, email, full_name, default_workspace_id)
  VALUES (v_admin_uid, v_admin_email, v_admin_full_name, v_workspace_id)
  ON CONFLICT (id) DO UPDATE
    SET full_name            = EXCLUDED.full_name,
        default_workspace_id = COALESCE(app_core.profiles.default_workspace_id, EXCLUDED.default_workspace_id),
        updated_at           = now();

  -- 5. Create (or locate) initial department
  SELECT d.id
  INTO v_department_id
  FROM app_core.departments d
  WHERE d.workspace_id = v_workspace_id
    AND lower(trim(d.name)) = lower(v_dept_name)
    AND d.deleted_at IS NULL;

  IF v_department_id IS NULL THEN
    INSERT INTO app_core.departments (workspace_id, name, code, is_active)
    VALUES (v_workspace_id, v_dept_name, v_dept_code, true)
    RETURNING id INTO v_department_id;
  END IF;

  -- 6. Resolve seeded workspace_admin role definition
  SELECT rd.id
  INTO v_admin_role_id
  FROM app_core.role_definitions rd
  WHERE rd.workspace_id = v_workspace_id
    AND rd.role_key = 'workspace_admin'
    AND rd.deleted_at IS NULL;

  IF v_admin_role_id IS NULL THEN
    RAISE EXCEPTION 'bootstrap_admin_role_missing: seed_workspace_defaults did not create workspace_admin';
  END IF;

  -- 7. Link initial workspace administrator staff_profiles membership
  SELECT sp.id
  INTO v_staff_id
  FROM app_core.staff_profiles sp
  WHERE sp.workspace_id = v_workspace_id
    AND sp.profile_id = v_admin_uid
    AND sp.deleted_at IS NULL;

  IF v_staff_id IS NULL THEN
    INSERT INTO app_core.staff_profiles (
      workspace_id,
      profile_id,
      department_id,
      role_definition_id,
      employee_code,
      display_name,
      employment_status
    ) VALUES (
      v_workspace_id,
      v_admin_uid,
      v_department_id,
      v_admin_role_id,
      v_emp_code,
      v_admin_full_name,
      'active'
    )
    RETURNING id INTO v_staff_id;
  END IF;

  RAISE NOTICE 'Bootstrap complete: workspace_id=%, admin_staff_id=%, seed=%',
    v_workspace_id, v_staff_id, v_seed_summary;
END
$$;

COMMIT;
