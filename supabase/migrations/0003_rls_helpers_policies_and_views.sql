-- ============================================================================
-- Migration 0003: FORCE RLS, Membership Helpers, Policies & Read-Only Views
-- News Blog Floor Operations — Staff Performance Management System
-- ============================================================================
-- Security boundary architecture:
--   1. Every operational table in `app_core` (all 14 tables) has ENABLE +
--      FORCE ROW LEVEL SECURITY.
--   2. `anon` has ZERO privileges on `app_core` tables, `extensions` schema,
--      `public` views, and RPCs.
--   3. `public` exposes strictly READ-ONLY views (`WITH (security_invoker = true)`)
--      with `REVOKE INSERT, UPDATE, DELETE, TRUNCATE` so PostgREST direct writes
--      are rejected immediately (`42501 permission denied for view`) while SELECT
--      enforces 100% of `app_core` FORCE RLS under the caller's live JWT.
--   4. All mutations flow through `public` SECURITY INVOKER RPCs (Migration 0004),
--      which run as `authenticated` and must satisfy BOTH RPC business validation
--      AND `app_core` FORCE RLS policies + triggers + composite FKs.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Migration Preflight Validation
--    Verify migration/function owner holds SUPERUSER or BYPASSRLS before
--    installing FORCE RLS-dependent SECURITY DEFINER membership helpers.
--    Never grant BYPASSRLS to `authenticated` or `anon`.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_can_bypass boolean;
BEGIN
  SELECT (r.rolsuper OR r.rolbypassrls)
  INTO v_can_bypass
  FROM pg_catalog.pg_roles r
  WHERE r.rolname = current_user;

  IF NOT COALESCE(v_can_bypass, false) THEN
    RAISE EXCEPTION 'migration_owner_requires_bypassrls'
      USING ERRCODE = '42501',
            DETAIL = format(
              'Role %s must hold SUPERUSER or BYPASSRLS before installing FORCE RLS-dependent SECURITY DEFINER helpers. Never grant BYPASSRLS to authenticated or anon.',
              current_user
            );
  END IF;
END
$$;

REVOKE ALL ON SCHEMA app_core FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA app_core TO authenticated;

-- Explicitly grant USAGE on `extensions` for SECURITY INVOKER calls to extensions.digest()
REVOKE ALL ON SCHEMA extensions FROM anon;
GRANT USAGE ON SCHEMA extensions TO authenticated;

-- ----------------------------------------------------------------------------
-- 1. Enable & FORCE Row Level Security on ALL 14 `app_core` tables
-- ----------------------------------------------------------------------------
ALTER TABLE app_core.workspaces                     ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_core.workspaces                     FORCE  ROW LEVEL SECURITY;
ALTER TABLE app_core.profiles                       ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_core.profiles                       FORCE  ROW LEVEL SECURITY;
ALTER TABLE app_core.role_definitions               ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_core.role_definitions               FORCE  ROW LEVEL SECURITY;
ALTER TABLE app_core.departments                    ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_core.departments                    FORCE  ROW LEVEL SECURITY;
ALTER TABLE app_core.operation_categories           ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_core.operation_categories           FORCE  ROW LEVEL SECURITY;
ALTER TABLE app_core.quality_options                ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_core.quality_options                FORCE  ROW LEVEL SECURITY;
ALTER TABLE app_core.staff_profiles                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_core.staff_profiles                 FORCE  ROW LEVEL SECURITY;
ALTER TABLE app_core.work_assignments               ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_core.work_assignments               FORCE  ROW LEVEL SECURITY;
ALTER TABLE app_core.work_assignment_target_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_core.work_assignment_target_history FORCE  ROW LEVEL SECURITY;
ALTER TABLE app_core.work_assignment_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_core.work_assignment_status_history FORCE  ROW LEVEL SECURITY;
ALTER TABLE app_core.daily_performance_logs         ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_core.daily_performance_logs         FORCE  ROW LEVEL SECURITY;
ALTER TABLE app_core.quarantined_log_submissions    ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_core.quarantined_log_submissions    FORCE  ROW LEVEL SECURITY;
ALTER TABLE app_core.idempotency_keys               ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_core.idempotency_keys               FORCE  ROW LEVEL SECURITY;
ALTER TABLE app_core.audit_events                   ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_core.audit_events                   FORCE  ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 2. Least-privilege table/column grants on `app_core` (ZERO DELETE/TRUNCATE, ZERO anon)
-- ----------------------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA app_core FROM PUBLIC, anon, authenticated;

GRANT SELECT, UPDATE         ON app_core.workspaces                     TO authenticated;
-- Column-level least privilege on profiles: `email`, `id`, `created_at` are never writable by authenticated.
GRANT SELECT                 ON app_core.profiles                       TO authenticated;
GRANT UPDATE (full_name, default_workspace_id, version, updated_at)
                             ON app_core.profiles                       TO authenticated;
GRANT SELECT, INSERT, UPDATE ON app_core.role_definitions               TO authenticated;
GRANT SELECT, INSERT, UPDATE ON app_core.departments                    TO authenticated;
GRANT SELECT, INSERT, UPDATE ON app_core.operation_categories           TO authenticated;
GRANT SELECT, INSERT, UPDATE ON app_core.quality_options                TO authenticated;
-- Column-level least privilege on staff_profiles: `profile_id` and `created_at` are never
-- directly writable by `authenticated` on INSERT or UPDATE (and `id`/`workspace_id` are never
-- updatable). Authenticated staff creation MUST leave `profile_id = NULL`; initial identity
-- binding happens strictly through trusted server-side onboarding/invitation flows.
GRANT SELECT                 ON app_core.staff_profiles                 TO authenticated;
GRANT INSERT (id, workspace_id, department_id, role_definition_id, employee_code, display_name, employment_status)
                             ON app_core.staff_profiles                 TO authenticated;
GRANT UPDATE (department_id, role_definition_id, employee_code, display_name, employment_status, version, updated_at, deleted_at)
                             ON app_core.staff_profiles                 TO authenticated;
GRANT SELECT, INSERT, UPDATE ON app_core.work_assignments               TO authenticated;
GRANT SELECT, INSERT, UPDATE ON app_core.daily_performance_logs         TO authenticated;
GRANT SELECT, INSERT, UPDATE ON app_core.quarantined_log_submissions    TO authenticated;
GRANT SELECT, INSERT         ON app_core.idempotency_keys               TO authenticated;
-- Strictly immutable / trigger-populated tables: SELECT ONLY for authenticated.
GRANT SELECT                 ON app_core.work_assignment_target_history TO authenticated;
GRANT SELECT                 ON app_core.work_assignment_status_history TO authenticated;
GRANT SELECT                 ON app_core.audit_events                   TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. Narrow Read-Only SECURITY DEFINER RLS Helpers (prevent staff_profiles recursion)
--    All JSONB permission checks use strict JSON boolean comparison (`= 'true'::jsonb`)
--    so malformed JSONB values can never crash RLS evaluation.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_core.is_workspace_member(p_workspace_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL OR p_workspace_id IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM app_core.staff_profiles sp
      JOIN app_core.workspaces w ON w.id = sp.workspace_id
      WHERE sp.workspace_id = p_workspace_id
        AND sp.profile_id = auth.uid()
        AND sp.employment_status = 'active'
        AND sp.deleted_at IS NULL
        AND w.deleted_at IS NULL
    )
  END;
$$;

CREATE OR REPLACE FUNCTION app_core.current_staff_id(p_workspace_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
  SELECT sp.id
  FROM app_core.staff_profiles sp
  JOIN app_core.workspaces w ON w.id = sp.workspace_id
  WHERE auth.uid() IS NOT NULL
    AND sp.workspace_id = p_workspace_id
    AND sp.profile_id = auth.uid()
    AND sp.employment_status = 'active'
    AND sp.deleted_at IS NULL
    AND w.deleted_at IS NULL
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION app_core.has_workspace_permission(
  p_workspace_id uuid,
  p_permission   text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL OR p_workspace_id IS NULL OR p_permission IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM app_core.staff_profiles sp
      JOIN app_core.workspaces w ON w.id = sp.workspace_id
      JOIN app_core.role_definitions rd
        ON rd.workspace_id = sp.workspace_id
       AND rd.id = sp.role_definition_id
      WHERE sp.workspace_id = p_workspace_id
        AND sp.profile_id = auth.uid()
        AND sp.employment_status = 'active'
        AND sp.deleted_at IS NULL
        AND w.deleted_at IS NULL
        AND rd.deleted_at IS NULL
        AND COALESCE((rd.permissions -> p_permission) = 'true'::jsonb, false)
    )
  END;
$$;

CREATE OR REPLACE FUNCTION app_core.workspace_today(p_workspace_id uuid)
RETURNS date
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
  SELECT (now() AT TIME ZONE w.timezone)::date
  FROM app_core.workspaces w
  WHERE w.id = p_workspace_id
    AND w.deleted_at IS NULL;
$$;

CREATE OR REPLACE FUNCTION app_core.shares_workspace_with_profile(p_target_profile_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL OR p_target_profile_id IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM app_core.staff_profiles caller_sp
      JOIN app_core.workspaces w
        ON w.id = caller_sp.workspace_id
      JOIN app_core.staff_profiles target_sp
        ON target_sp.workspace_id = caller_sp.workspace_id
      JOIN app_core.role_definitions rd
        ON rd.workspace_id = caller_sp.workspace_id
       AND rd.id = caller_sp.role_definition_id
      WHERE caller_sp.profile_id = auth.uid()
        AND caller_sp.employment_status = 'active'
        AND caller_sp.deleted_at IS NULL
        AND w.deleted_at IS NULL
        AND rd.deleted_at IS NULL
        AND target_sp.profile_id = p_target_profile_id
        AND (
          COALESCE((rd.permissions -> 'can_view_workspace_logs') = 'true'::jsonb, false)
          OR COALESCE((rd.permissions -> 'can_manage_workspace_logs') = 'true'::jsonb, false)
          OR COALESCE((rd.permissions -> 'can_resolve_quarantine') = 'true'::jsonb, false)
          OR COALESCE((rd.permissions -> 'can_manage_assignments') = 'true'::jsonb, false)
          OR COALESCE((rd.permissions -> 'can_manage_staff') = 'true'::jsonb, false)
          OR COALESCE((rd.permissions -> 'can_configure_workspace') = 'true'::jsonb, false)
        )
    )
  END;
$$;

-- Anti-privilege-escalation helper:
-- Returns true ONLY if the authenticated caller holds `can_configure_workspace`, OR
-- holds `can_manage_staff` AND possesses EVERY true permission enabled on the target role.
CREATE OR REPLACE FUNCTION app_core.can_assign_role_definition(
  p_workspace_id              uuid,
  p_target_role_definition_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL
      OR p_workspace_id IS NULL
      OR p_target_role_definition_id IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM app_core.staff_profiles caller_sp
      JOIN app_core.workspaces w
        ON w.id = caller_sp.workspace_id
      JOIN app_core.role_definitions caller_rd
        ON caller_rd.workspace_id = caller_sp.workspace_id
       AND caller_rd.id = caller_sp.role_definition_id
      JOIN app_core.role_definitions target_rd
        ON target_rd.workspace_id = caller_sp.workspace_id
       AND target_rd.id = p_target_role_definition_id
      WHERE caller_sp.workspace_id = p_workspace_id
        AND caller_sp.profile_id = auth.uid()
        AND caller_sp.employment_status = 'active'
        AND caller_sp.deleted_at IS NULL
        AND w.deleted_at IS NULL
        AND caller_rd.deleted_at IS NULL
        AND target_rd.deleted_at IS NULL
        AND (
          COALESCE((caller_rd.permissions -> 'can_configure_workspace') = 'true'::jsonb, false)
          OR (
            COALESCE((caller_rd.permissions -> 'can_manage_staff') = 'true'::jsonb, false)
            AND NOT EXISTS (
              SELECT 1
              FROM jsonb_each(target_rd.permissions) AS kv(perm_key, perm_val)
              WHERE kv.perm_val = 'true'::jsonb
                AND NOT COALESCE((caller_rd.permissions -> kv.perm_key) = 'true'::jsonb, false)
            )
          )
        )
    )
  END;
$$;

-- Existing-role management helper (separated from NEW active-role assignment):
-- Allows workspace_admin (or a supervisor whose permissions dominate the existing
-- role's permissions) to manage/recover a staff_profiles row even if its existing
-- role_definition was previously archived. NEVER permits assigning an archived role
-- as a NEW role (enforced by can_assign_role_definition).
CREATE OR REPLACE FUNCTION app_core.can_manage_existing_staff_role(
  p_workspace_id                uuid,
  p_existing_role_definition_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL
      OR p_workspace_id IS NULL
      OR p_existing_role_definition_id IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM app_core.staff_profiles caller_sp
      JOIN app_core.workspaces w
        ON w.id = caller_sp.workspace_id
      JOIN app_core.role_definitions caller_rd
        ON caller_rd.workspace_id = caller_sp.workspace_id
       AND caller_rd.id = caller_sp.role_definition_id
      JOIN app_core.role_definitions existing_rd
        ON existing_rd.workspace_id = caller_sp.workspace_id
       AND existing_rd.id = p_existing_role_definition_id
      WHERE caller_sp.workspace_id = p_workspace_id
        AND caller_sp.profile_id = auth.uid()
        AND caller_sp.employment_status = 'active'
        AND caller_sp.deleted_at IS NULL
        AND w.deleted_at IS NULL
        AND caller_rd.deleted_at IS NULL
        AND (
          COALESCE((caller_rd.permissions -> 'can_configure_workspace') = 'true'::jsonb, false)
          OR (
            COALESCE((caller_rd.permissions -> 'can_manage_staff') = 'true'::jsonb, false)
            AND NOT EXISTS (
              SELECT 1
              FROM jsonb_each(existing_rd.permissions) AS kv(perm_key, perm_val)
              WHERE kv.perm_val = 'true'::jsonb
                AND NOT COALESCE((caller_rd.permissions -> kv.perm_key) = 'true'::jsonb, false)
            )
          )
        )
    )
  END;
$$;

REVOKE ALL ON FUNCTION app_core.is_workspace_member(uuid)                   FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION app_core.current_staff_id(uuid)                      FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION app_core.has_workspace_permission(uuid, text)        FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION app_core.workspace_today(uuid)                       FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION app_core.shares_workspace_with_profile(uuid)         FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION app_core.can_assign_role_definition(uuid, uuid)      FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION app_core.can_manage_existing_staff_role(uuid, uuid)  FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION app_core.is_workspace_member(uuid)                  TO authenticated;
GRANT EXECUTE ON FUNCTION app_core.current_staff_id(uuid)                     TO authenticated;
GRANT EXECUTE ON FUNCTION app_core.has_workspace_permission(uuid, text)       TO authenticated;
GRANT EXECUTE ON FUNCTION app_core.workspace_today(uuid)                      TO authenticated;
GRANT EXECUTE ON FUNCTION app_core.shares_workspace_with_profile(uuid)        TO authenticated;
GRANT EXECUTE ON FUNCTION app_core.can_assign_role_definition(uuid, uuid)     TO authenticated;
GRANT EXECUTE ON FUNCTION app_core.can_manage_existing_staff_role(uuid, uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. Row Level Security Policies (all 14 `app_core` tables)
-- ----------------------------------------------------------------------------

-- 4.1 workspaces
DROP POLICY IF EXISTS workspaces_select ON app_core.workspaces;
CREATE POLICY workspaces_select ON app_core.workspaces
  FOR SELECT TO authenticated
  USING (app_core.is_workspace_member(id));

DROP POLICY IF EXISTS workspaces_update ON app_core.workspaces;
CREATE POLICY workspaces_update ON app_core.workspaces
  FOR UPDATE TO authenticated
  USING (app_core.has_workspace_permission(id, 'can_configure_workspace'))
  WITH CHECK (app_core.has_workspace_permission(id, 'can_configure_workspace'));

-- 4.2 profiles
DROP POLICY IF EXISTS profiles_select ON app_core.profiles;
CREATE POLICY profiles_select ON app_core.profiles
  FOR SELECT TO authenticated
  USING (id = auth.uid() OR app_core.shares_workspace_with_profile(id));

DROP POLICY IF EXISTS profiles_update ON app_core.profiles;
CREATE POLICY profiles_update ON app_core.profiles
  FOR UPDATE TO authenticated
  USING (id = auth.uid())
  WITH CHECK (
    id = auth.uid()
    AND (default_workspace_id IS NULL OR app_core.is_workspace_member(default_workspace_id))
  );

-- 4.3 role_definitions
DROP POLICY IF EXISTS role_definitions_select ON app_core.role_definitions;
CREATE POLICY role_definitions_select ON app_core.role_definitions
  FOR SELECT TO authenticated
  USING (app_core.is_workspace_member(workspace_id));

DROP POLICY IF EXISTS role_definitions_insert ON app_core.role_definitions;
CREATE POLICY role_definitions_insert ON app_core.role_definitions
  FOR INSERT TO authenticated
  WITH CHECK (app_core.has_workspace_permission(workspace_id, 'can_configure_workspace'));

DROP POLICY IF EXISTS role_definitions_update ON app_core.role_definitions;
CREATE POLICY role_definitions_update ON app_core.role_definitions
  FOR UPDATE TO authenticated
  USING (app_core.has_workspace_permission(workspace_id, 'can_configure_workspace'))
  WITH CHECK (app_core.has_workspace_permission(workspace_id, 'can_configure_workspace'));

-- 4.4 departments
DROP POLICY IF EXISTS departments_select ON app_core.departments;
CREATE POLICY departments_select ON app_core.departments
  FOR SELECT TO authenticated
  USING (app_core.is_workspace_member(workspace_id));

DROP POLICY IF EXISTS departments_insert ON app_core.departments;
CREATE POLICY departments_insert ON app_core.departments
  FOR INSERT TO authenticated
  WITH CHECK (app_core.has_workspace_permission(workspace_id, 'can_configure_workspace'));

DROP POLICY IF EXISTS departments_update ON app_core.departments;
CREATE POLICY departments_update ON app_core.departments
  FOR UPDATE TO authenticated
  USING (app_core.has_workspace_permission(workspace_id, 'can_configure_workspace'))
  WITH CHECK (app_core.has_workspace_permission(workspace_id, 'can_configure_workspace'));

-- 4.5 operation_categories
DROP POLICY IF EXISTS operation_categories_select ON app_core.operation_categories;
CREATE POLICY operation_categories_select ON app_core.operation_categories
  FOR SELECT TO authenticated
  USING (app_core.is_workspace_member(workspace_id));

DROP POLICY IF EXISTS operation_categories_insert ON app_core.operation_categories;
CREATE POLICY operation_categories_insert ON app_core.operation_categories
  FOR INSERT TO authenticated
  WITH CHECK (app_core.has_workspace_permission(workspace_id, 'can_configure_workspace'));

DROP POLICY IF EXISTS operation_categories_update ON app_core.operation_categories;
CREATE POLICY operation_categories_update ON app_core.operation_categories
  FOR UPDATE TO authenticated
  USING (app_core.has_workspace_permission(workspace_id, 'can_configure_workspace'))
  WITH CHECK (app_core.has_workspace_permission(workspace_id, 'can_configure_workspace'));

-- 4.6 quality_options
DROP POLICY IF EXISTS quality_options_select ON app_core.quality_options;
CREATE POLICY quality_options_select ON app_core.quality_options
  FOR SELECT TO authenticated
  USING (app_core.is_workspace_member(workspace_id));

DROP POLICY IF EXISTS quality_options_insert ON app_core.quality_options;
CREATE POLICY quality_options_insert ON app_core.quality_options
  FOR INSERT TO authenticated
  WITH CHECK (app_core.has_workspace_permission(workspace_id, 'can_configure_workspace'));

DROP POLICY IF EXISTS quality_options_update ON app_core.quality_options;
CREATE POLICY quality_options_update ON app_core.quality_options
  FOR UPDATE TO authenticated
  USING (app_core.has_workspace_permission(workspace_id, 'can_configure_workspace'))
  WITH CHECK (app_core.has_workspace_permission(workspace_id, 'can_configure_workspace'));

-- 4.7 staff_profiles (hardened against self-promotion and privilege escalation)
DROP POLICY IF EXISTS staff_profiles_select ON app_core.staff_profiles;
CREATE POLICY staff_profiles_select ON app_core.staff_profiles
  FOR SELECT TO authenticated
  USING (
    app_core.is_workspace_member(workspace_id)
    AND (
      profile_id = auth.uid()
      OR app_core.has_workspace_permission(workspace_id, 'can_view_workspace_logs')
      OR app_core.has_workspace_permission(workspace_id, 'can_manage_workspace_logs')
      OR app_core.has_workspace_permission(workspace_id, 'can_resolve_quarantine')
      OR app_core.has_workspace_permission(workspace_id, 'can_manage_assignments')
      OR app_core.has_workspace_permission(workspace_id, 'can_manage_staff')
      OR app_core.has_workspace_permission(workspace_id, 'can_configure_workspace')
    )
  );

DROP POLICY IF EXISTS staff_profiles_insert ON app_core.staff_profiles;
CREATE POLICY staff_profiles_insert ON app_core.staff_profiles
  FOR INSERT TO authenticated
  WITH CHECK (
    app_core.has_workspace_permission(workspace_id, 'can_manage_staff')
    AND app_core.can_assign_role_definition(workspace_id, role_definition_id)
    AND profile_id IS NULL
  );

DROP POLICY IF EXISTS staff_profiles_update ON app_core.staff_profiles;
CREATE POLICY staff_profiles_update ON app_core.staff_profiles
  FOR UPDATE TO authenticated
  USING (
    app_core.has_workspace_permission(workspace_id, 'can_manage_staff')
    AND app_core.can_manage_existing_staff_role(workspace_id, role_definition_id)
    AND (
      profile_id IS DISTINCT FROM auth.uid()
      OR app_core.has_workspace_permission(workspace_id, 'can_configure_workspace')
    )
  )
  WITH CHECK (
    app_core.has_workspace_permission(workspace_id, 'can_manage_staff')
    AND (
      app_core.can_assign_role_definition(workspace_id, role_definition_id)
      OR (
        deleted_at IS NOT NULL
        AND app_core.can_manage_existing_staff_role(workspace_id, role_definition_id)
      )
    )
    AND (
      profile_id IS DISTINCT FROM auth.uid()
      OR app_core.has_workspace_permission(workspace_id, 'can_configure_workspace')
    )
  );

-- 4.8 work_assignments
DROP POLICY IF EXISTS work_assignments_select ON app_core.work_assignments;
CREATE POLICY work_assignments_select ON app_core.work_assignments
  FOR SELECT TO authenticated
  USING (
    app_core.is_workspace_member(workspace_id)
    AND (
      assigned_staff_id = app_core.current_staff_id(workspace_id)
      OR app_core.has_workspace_permission(workspace_id, 'can_view_workspace_logs')
      OR app_core.has_workspace_permission(workspace_id, 'can_manage_workspace_logs')
      OR app_core.has_workspace_permission(workspace_id, 'can_resolve_quarantine')
      OR app_core.has_workspace_permission(workspace_id, 'can_manage_assignments')
    )
  );

DROP POLICY IF EXISTS work_assignments_insert ON app_core.work_assignments;
CREATE POLICY work_assignments_insert ON app_core.work_assignments
  FOR INSERT TO authenticated
  WITH CHECK (
    app_core.has_workspace_permission(workspace_id, 'can_manage_assignments')
    AND assigned_by_profile_id = auth.uid()
  );

DROP POLICY IF EXISTS work_assignments_update ON app_core.work_assignments;
CREATE POLICY work_assignments_update ON app_core.work_assignments
  FOR UPDATE TO authenticated
  USING (
    app_core.is_workspace_member(workspace_id)
    AND (
      app_core.has_workspace_permission(workspace_id, 'can_manage_assignments')
      OR assigned_staff_id = app_core.current_staff_id(workspace_id)
    )
  )
  WITH CHECK (
    app_core.is_workspace_member(workspace_id)
    AND (
      app_core.has_workspace_permission(workspace_id, 'can_manage_assignments')
      OR assigned_staff_id = app_core.current_staff_id(workspace_id)
    )
  );

-- 4.9 work_assignment_target_history (SELECT ONLY; zero DML policies)
DROP POLICY IF EXISTS target_history_select ON app_core.work_assignment_target_history;
CREATE POLICY target_history_select ON app_core.work_assignment_target_history
  FOR SELECT TO authenticated
  USING (
    app_core.is_workspace_member(workspace_id)
    AND (
      app_core.has_workspace_permission(workspace_id, 'can_view_workspace_logs')
      OR app_core.has_workspace_permission(workspace_id, 'can_manage_workspace_logs')
      OR app_core.has_workspace_permission(workspace_id, 'can_resolve_quarantine')
      OR app_core.has_workspace_permission(workspace_id, 'can_manage_assignments')
      OR EXISTS (
        SELECT 1
        FROM app_core.work_assignments wa
        WHERE wa.workspace_id = work_assignment_target_history.workspace_id
          AND wa.id = work_assignment_target_history.work_assignment_id
          AND wa.assigned_staff_id = app_core.current_staff_id(work_assignment_target_history.workspace_id)
      )
    )
  );

-- 4.9b work_assignment_status_history (SELECT ONLY; zero DML policies)
DROP POLICY IF EXISTS status_history_select ON app_core.work_assignment_status_history;
CREATE POLICY status_history_select ON app_core.work_assignment_status_history
  FOR SELECT TO authenticated
  USING (
    app_core.is_workspace_member(workspace_id)
    AND (
      app_core.has_workspace_permission(workspace_id, 'can_view_workspace_logs')
      OR app_core.has_workspace_permission(workspace_id, 'can_manage_workspace_logs')
      OR app_core.has_workspace_permission(workspace_id, 'can_resolve_quarantine')
      OR app_core.has_workspace_permission(workspace_id, 'can_manage_assignments')
      OR EXISTS (
        SELECT 1
        FROM app_core.work_assignments wa
        WHERE wa.workspace_id = work_assignment_status_history.workspace_id
          AND wa.id = work_assignment_status_history.work_assignment_id
          AND wa.assigned_staff_id = app_core.current_staff_id(work_assignment_status_history.workspace_id)
      )
    )
  );

-- 4.10 daily_performance_logs (ownership + same-day staff self-edit enforced at RLS)
DROP POLICY IF EXISTS dpl_select ON app_core.daily_performance_logs;
CREATE POLICY dpl_select ON app_core.daily_performance_logs
  FOR SELECT TO authenticated
  USING (
    app_core.is_workspace_member(workspace_id)
    AND (
      staff_profile_id = app_core.current_staff_id(workspace_id)
      OR app_core.has_workspace_permission(workspace_id, 'can_view_workspace_logs')
      OR app_core.has_workspace_permission(workspace_id, 'can_manage_workspace_logs')
      OR app_core.has_workspace_permission(workspace_id, 'can_resolve_quarantine')
    )
  );

DROP POLICY IF EXISTS dpl_insert ON app_core.daily_performance_logs;
CREATE POLICY dpl_insert ON app_core.daily_performance_logs
  FOR INSERT TO authenticated
  WITH CHECK (
    app_core.is_workspace_member(workspace_id)
    AND (
      (
        staff_profile_id = app_core.current_staff_id(workspace_id)
        AND recorded_by_profile_id = auth.uid()
        AND quarantined_submission_id IS NULL
      )
      OR app_core.has_workspace_permission(workspace_id, 'can_manage_workspace_logs')
      OR app_core.has_workspace_permission(workspace_id, 'can_resolve_quarantine')
    )
    AND (
      work_assignment_id IS NULL
      OR EXISTS (
        SELECT 1
        FROM app_core.work_assignments wa
        WHERE wa.workspace_id = daily_performance_logs.workspace_id
          AND wa.id = daily_performance_logs.work_assignment_id
          AND wa.assigned_staff_id = daily_performance_logs.staff_profile_id
          AND wa.category_id = daily_performance_logs.category_id
      )
    )
  );

DROP POLICY IF EXISTS dpl_update ON app_core.daily_performance_logs;
CREATE POLICY dpl_update ON app_core.daily_performance_logs
  FOR UPDATE TO authenticated
  USING (
    app_core.is_workspace_member(workspace_id)
    AND (
      (
        staff_profile_id = app_core.current_staff_id(workspace_id)
        AND recorded_by_profile_id = auth.uid()
        AND log_date = app_core.workspace_today(workspace_id)
        AND deleted_at IS NULL
      )
      OR app_core.has_workspace_permission(workspace_id, 'can_manage_workspace_logs')
    )
  )
  WITH CHECK (
    app_core.is_workspace_member(workspace_id)
    AND (
      (
        staff_profile_id = app_core.current_staff_id(workspace_id)
        AND recorded_by_profile_id = auth.uid()
        AND log_date = app_core.workspace_today(workspace_id)
        AND deleted_at IS NULL
      )
      OR app_core.has_workspace_permission(workspace_id, 'can_manage_workspace_logs')
    )
    AND (
      work_assignment_id IS NULL
      OR EXISTS (
        SELECT 1
        FROM app_core.work_assignments wa
        WHERE wa.workspace_id = daily_performance_logs.workspace_id
          AND wa.id = daily_performance_logs.work_assignment_id
          AND wa.assigned_staff_id = daily_performance_logs.staff_profile_id
          AND wa.category_id = daily_performance_logs.category_id
      )
    )
  );

-- 4.11 quarantined_log_submissions
DROP POLICY IF EXISTS quarantined_select ON app_core.quarantined_log_submissions;
CREATE POLICY quarantined_select ON app_core.quarantined_log_submissions
  FOR SELECT TO authenticated
  USING (
    app_core.is_workspace_member(workspace_id)
    AND (
      (submitted_by_profile_id = auth.uid() AND staff_profile_id = app_core.current_staff_id(workspace_id))
      OR app_core.has_workspace_permission(workspace_id, 'can_resolve_quarantine')
      OR app_core.has_workspace_permission(workspace_id, 'can_manage_workspace_logs')
    )
  );

DROP POLICY IF EXISTS quarantined_insert ON app_core.quarantined_log_submissions;
CREATE POLICY quarantined_insert ON app_core.quarantined_log_submissions
  FOR INSERT TO authenticated
  WITH CHECK (
    app_core.is_workspace_member(workspace_id)
    AND status = 'pending_review'
    AND submitted_by_profile_id = auth.uid()
    AND staff_profile_id = app_core.current_staff_id(workspace_id)
    AND (
      work_assignment_id IS NULL
      OR EXISTS (
        SELECT 1
        FROM app_core.work_assignments wa
        WHERE wa.workspace_id = quarantined_log_submissions.workspace_id
          AND wa.id = quarantined_log_submissions.work_assignment_id
          AND wa.assigned_staff_id = quarantined_log_submissions.staff_profile_id
          AND wa.category_id = quarantined_log_submissions.category_id
      )
    )
  );

DROP POLICY IF EXISTS quarantined_update ON app_core.quarantined_log_submissions;
CREATE POLICY quarantined_update ON app_core.quarantined_log_submissions
  FOR UPDATE TO authenticated
  USING (
    app_core.is_workspace_member(workspace_id)
    AND status = 'pending_review'
    AND (
      app_core.has_workspace_permission(workspace_id, 'can_resolve_quarantine')
      OR app_core.has_workspace_permission(workspace_id, 'can_manage_workspace_logs')
    )
  )
  WITH CHECK (
    app_core.is_workspace_member(workspace_id)
    AND status IN ('approved', 'rejected')
    AND resolved_by_profile_id = auth.uid()
    AND (
      app_core.has_workspace_permission(workspace_id, 'can_resolve_quarantine')
      OR app_core.has_workspace_permission(workspace_id, 'can_manage_workspace_logs')
    )
  );

-- 4.12 idempotency_keys
DROP POLICY IF EXISTS idempotency_keys_select ON app_core.idempotency_keys;
CREATE POLICY idempotency_keys_select ON app_core.idempotency_keys
  FOR SELECT TO authenticated
  USING (
    app_core.is_workspace_member(workspace_id)
    AND (
      actor_user_id = auth.uid()
      OR app_core.has_workspace_permission(workspace_id, 'can_manage_workspace_logs')
    )
  );

DROP POLICY IF EXISTS idempotency_keys_insert ON app_core.idempotency_keys;
CREATE POLICY idempotency_keys_insert ON app_core.idempotency_keys
  FOR INSERT TO authenticated
  WITH CHECK (
    app_core.is_workspace_member(workspace_id)
    AND actor_user_id = auth.uid()
  );

-- 4.13 audit_events (SELECT ONLY; zero DML policies)
DROP POLICY IF EXISTS audit_events_select ON app_core.audit_events;
CREATE POLICY audit_events_select ON app_core.audit_events
  FOR SELECT TO authenticated
  USING (
    app_core.is_workspace_member(workspace_id)
    AND (
      actor_user_id = auth.uid()
      OR app_core.has_workspace_permission(workspace_id, 'can_view_workspace_logs')
      OR app_core.has_workspace_permission(workspace_id, 'can_manage_workspace_logs')
      OR app_core.has_workspace_permission(workspace_id, 'can_resolve_quarantine')
      OR app_core.has_workspace_permission(workspace_id, 'can_configure_workspace')
    )
  );

-- ----------------------------------------------------------------------------
-- 5. Strictly Read-Only `public` Views (`WITH (security_invoker = true)`)
-- ----------------------------------------------------------------------------
-- PostgreSQL enforces view-level privileges BEFORE base table privileges.
-- Revoking INSERT/UPDATE/DELETE/TRUNCATE on every `public` view guarantees
-- PostgREST direct writes (`POST/PATCH/DELETE /rest/v1/<view>`) fail with
-- `42501 permission denied for view`, while `GET /rest/v1/<view>` enforces
-- 100% of `app_core` FORCE RLS via `security_invoker = true`.
-- `app_core.idempotency_keys` is intentionally NOT exposed as a public view.

CREATE OR REPLACE VIEW public.workspaces
  WITH (security_invoker = true) AS
  SELECT id, name, slug, timezone, version, created_at, updated_at, deleted_at
  FROM app_core.workspaces;

CREATE OR REPLACE VIEW public.profiles
  WITH (security_invoker = true) AS
  SELECT id, email, full_name, default_workspace_id, version, created_at, updated_at
  FROM app_core.profiles;

CREATE OR REPLACE VIEW public.role_definitions
  WITH (security_invoker = true) AS
  SELECT id, workspace_id, role_key, display_name, permissions, is_system_default,
         version, created_at, updated_at, deleted_at
  FROM app_core.role_definitions;

CREATE OR REPLACE VIEW public.departments
  WITH (security_invoker = true) AS
  SELECT id, workspace_id, name, code, is_active, version, created_at, updated_at, deleted_at
  FROM app_core.departments;

CREATE OR REPLACE VIEW public.operation_categories
  WITH (security_invoker = true) AS
  SELECT id, workspace_id, name, unit_label, is_active, version, created_at, updated_at, deleted_at
  FROM app_core.operation_categories;

CREATE OR REPLACE VIEW public.quality_options
  WITH (security_invoker = true) AS
  SELECT id, workspace_id, code, label, is_exception_flag, sort_order, is_active,
         version, created_at, updated_at, deleted_at
  FROM app_core.quality_options;

CREATE OR REPLACE VIEW public.staff_profiles
  WITH (security_invoker = true) AS
  SELECT id, workspace_id, profile_id, department_id, role_definition_id,
         employee_code, display_name, employment_status,
         version, created_at, updated_at, deleted_at
  FROM app_core.staff_profiles;

CREATE OR REPLACE VIEW public.work_assignments
  WITH (security_invoker = true) AS
  SELECT id, workspace_id, department_id, assigned_staff_id, category_id,
         assigned_by_profile_id, title, description, target_quantity,
         scheduled_date, due_date, assignment_status,
         version, created_at, updated_at, deleted_at
  FROM app_core.work_assignments;

CREATE OR REPLACE VIEW public.work_assignment_target_history
  WITH (security_invoker = true) AS
  SELECT id, history_seq, workspace_id, work_assignment_id, revision_no,
         target_quantity, effective_from, changed_by_profile_id, change_reason, created_at
  FROM app_core.work_assignment_target_history;

CREATE OR REPLACE VIEW public.work_assignment_status_history
  WITH (security_invoker = true) AS
  SELECT id, history_seq, workspace_id, work_assignment_id, revision_no,
         assignment_status, effective_from, changed_by_profile_id, change_reason, created_at
  FROM app_core.work_assignment_status_history;

CREATE OR REPLACE VIEW public.daily_performance_logs
  WITH (security_invoker = true) AS
  SELECT id, entry_seq, workspace_id, staff_profile_id, work_assignment_id,
         category_id, quality_option_id, recorded_by_profile_id,
         quarantined_submission_id, log_date, assigned_target_quantity,
         client_observed_target_quantity, completed_quantity,
         work_duration_minutes, blocker_exception_notes,
         client_recorded_at, server_received_at,
         version, created_at, updated_at, deleted_at
  FROM app_core.daily_performance_logs;

CREATE OR REPLACE VIEW public.quarantined_log_submissions
  WITH (security_invoker = true) AS
  SELECT id, workspace_id, staff_profile_id, work_assignment_id, category_id,
         quality_option_id, submitted_by_profile_id, source_idempotency_key,
         log_date, manual_target_quantity, client_observed_target_quantity,
         completed_quantity, work_duration_minutes, blocker_exception_notes,
         client_recorded_at, server_received_at, client_clock_skew_flagged,
         quarantine_reason, status, resolved_by_profile_id, resolved_at,
         resolution_reason, resolution_idempotency_key, resulting_log_id,
         version, created_at, updated_at
  FROM app_core.quarantined_log_submissions;

CREATE OR REPLACE VIEW public.audit_events
  WITH (security_invoker = true) AS
  SELECT id, event_seq, workspace_id, actor_user_id, entity_type, entity_id,
         action, reason, before_state, after_state, metadata,
         idempotency_key, created_at
  FROM app_core.audit_events;

-- Lock down ALL 13 public views strictly to SELECT for `authenticated` only.
REVOKE ALL ON public.workspaces                     FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.profiles                       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.role_definitions               FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.departments                    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.operation_categories           FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.quality_options                FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.staff_profiles                 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.work_assignments               FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.work_assignment_target_history FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.work_assignment_status_history FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.daily_performance_logs         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.quarantined_log_submissions    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.audit_events                   FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.workspaces                     TO authenticated;
GRANT SELECT ON public.profiles                       TO authenticated;
GRANT SELECT ON public.role_definitions               TO authenticated;
GRANT SELECT ON public.departments                    TO authenticated;
GRANT SELECT ON public.operation_categories           TO authenticated;
GRANT SELECT ON public.quality_options                TO authenticated;
GRANT SELECT ON public.staff_profiles                 TO authenticated;
GRANT SELECT ON public.work_assignments               TO authenticated;
GRANT SELECT ON public.work_assignment_target_history TO authenticated;
GRANT SELECT ON public.work_assignment_status_history TO authenticated;
GRANT SELECT ON public.daily_performance_logs         TO authenticated;
GRANT SELECT ON public.quarantined_log_submissions    TO authenticated;
GRANT SELECT ON public.audit_events                   TO authenticated;
