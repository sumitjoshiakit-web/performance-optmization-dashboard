-- ============================================================================
-- Migration 0004: SECURITY INVOKER Operational RPCs, Reporting & Seeding
-- News Blog Floor Operations — Staff Performance Management System
-- ============================================================================
-- Architecture & security guarantees:
--   1. Every operational RPC in `public` is `SECURITY INVOKER` with pinned
--      `SET search_path = pg_catalog, public, extensions`. Calls execute under
--      the caller's live `authenticated` role and MUST pass BOTH RPC business
--      validation AND `app_core` FORCE RLS policies + triggers + composite FKs.
--   2. Zero `anon` EXECUTE privileges on any RPC.
--   3. Expired offline submissions (> 24h bounded grace window) persist cleanly
--      via a NON-THROWING commit branch into `app_core.quarantined_log_submissions`
--      so normal mutation rollback never discards them.
--   4. Historical reporting implements Scheduled + Logged Accountability and
--      raises `missing_assignment_target_history` if mandatory target history
--      is absent (never silently falling back to `assigned_target_quantity`).
--   5. `app_core.seed_workspace_defaults(uuid)` is CLI/migration-only;
--      `public.seed_workspace_defaults(uuid)` is permission-gated SECURITY INVOKER.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0a. Migration Preflight Validation
--     Verify migration/function owner holds SUPERUSER or BYPASSRLS before
--     installing FORCE RLS-dependent SECURITY DEFINER triggers/helpers.
--     Never grant BYPASSRLS to `authenticated` or `anon`.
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
              'Role %s must hold SUPERUSER or BYPASSRLS before installing FORCE RLS-dependent SECURITY DEFINER functions. Never grant BYPASSRLS to authenticated or anon.',
              current_user
            );
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- 0b. Defense-in-depth trigger: enforce work_assignments identity immutability
--     for ALL authenticated callers, and restrict non-supervisor updates strictly
--     to valid `assignment_status` transitions ('in_progress', 'completed').
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_core.trg_enforce_assignment_update_permissions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
BEGIN
  -- Allow superuser / CLI migrations where auth.uid() is NULL.
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  -- Enforce identity/provenance immutability for ALL authenticated callers (including supervisors).
  IF OLD.id IS DISTINCT FROM NEW.id
     OR OLD.workspace_id IS DISTINCT FROM NEW.workspace_id
     OR OLD.created_at IS DISTINCT FROM NEW.created_at
     OR OLD.assigned_by_profile_id IS DISTINCT FROM NEW.assigned_by_profile_id THEN
    RAISE EXCEPTION 'assignment_identity_immutable'
      USING ERRCODE = '42501';
  END IF;

  IF NOT app_core.has_workspace_permission(NEW.workspace_id, 'can_manage_assignments') THEN
    IF OLD.department_id IS DISTINCT FROM NEW.department_id
       OR OLD.assigned_staff_id IS DISTINCT FROM NEW.assigned_staff_id
       OR OLD.category_id IS DISTINCT FROM NEW.category_id
       OR OLD.title IS DISTINCT FROM NEW.title
       OR OLD.description IS DISTINCT FROM NEW.description
       OR OLD.target_quantity IS DISTINCT FROM NEW.target_quantity
       OR OLD.scheduled_date IS DISTINCT FROM NEW.scheduled_date
       OR OLD.due_date IS DISTINCT FROM NEW.due_date
       OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at THEN
      RAISE EXCEPTION 'assignment_field_modification_forbidden'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.assignment_status NOT IN ('in_progress', 'completed') THEN
      RAISE EXCEPTION 'invalid_staff_assignment_status_transition'
        USING ERRCODE = '42501';
    END IF;

    IF OLD.assignment_status = 'cancelled' THEN
      RAISE EXCEPTION 'cancelled_assignment_cannot_be_updated_by_staff'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_core.trg_enforce_assignment_update_permissions() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_assignment_update_permissions ON app_core.work_assignments;
CREATE TRIGGER enforce_assignment_update_permissions
  BEFORE UPDATE ON app_core.work_assignments
  FOR EACH ROW
  EXECUTE FUNCTION app_core.trg_enforce_assignment_update_permissions();

-- ----------------------------------------------------------------------------
-- 0c. Defense-in-depth trigger on staff_profiles: prevent privilege escalation,
--     non-admin self-promotion/self-modification, and identity tampering.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_core.trg_enforce_staff_role_assignment_security()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
DECLARE
  v_actor_uid             uuid := auth.uid();
  v_caller_role           text := COALESCE(NULLIF(pg_catalog.current_setting('role', true), ''), 'none');
  v_effective_caller_role text;
  v_jwt_role              text;
  v_jwt_claims_raw        text;
  v_is_trusted_server     boolean := false;
  v_is_admin              boolean;
BEGIN
  -- Unconditionally protect an already-bound profile_id across ALL callers
  -- (including superuser, service_role, and CLI sessions).
  IF TG_OP = 'UPDATE'
     AND OLD.profile_id IS NOT NULL
     AND OLD.profile_id IS DISTINCT FROM NEW.profile_id THEN
    RAISE EXCEPTION 'staff_profile_identity_immutable'
      USING ERRCODE = '42501',
            DETAIL = 'Bound staff_profiles.profile_id cannot be reassigned or cleared.';
  END IF;

  -- Never allow binding an auth user onto an already soft-deleted staff_profiles row.
  IF TG_OP = 'UPDATE'
     AND OLD.profile_id IS NULL
     AND NEW.profile_id IS NOT NULL
     AND OLD.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'staff_profile_deleted_cannot_bind_identity'
      USING ERRCODE = 'P0001',
            DETAIL = 'Cannot bind a user identity onto a soft-deleted staff_profiles row.';
  END IF;

  -- Verify whether this execution originates from a trusted server/CLI/bootstrap path.
  -- Do NOT rely solely on `auth.uid() IS NULL`: also reject `authenticated`/`anon`
  -- database or JWT roles and require `service_role` or a SUPERUSER/BYPASSRLS role.
  v_effective_caller_role := CASE
    WHEN v_caller_role = 'none' THEN session_user
    ELSE v_caller_role
  END;

  v_jwt_role := NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), '');
  IF v_jwt_role IS NULL THEN
    v_jwt_claims_raw := NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '');
    IF v_jwt_claims_raw IS NOT NULL THEN
      BEGIN
        v_jwt_role := NULLIF(v_jwt_claims_raw::jsonb ->> 'role', '');
      EXCEPTION
        WHEN others THEN
          v_jwt_role := NULL;
      END;
    END IF;
  END IF;

  v_is_trusted_server :=
    v_actor_uid IS NULL
    AND COALESCE(v_jwt_role, '') NOT IN ('authenticated', 'anon')
    AND v_effective_caller_role NOT IN ('authenticated', 'anon')
    AND (
      v_effective_caller_role = 'service_role'
      OR EXISTS (
        SELECT 1
        FROM pg_catalog.pg_roles r
        WHERE r.rolname = v_effective_caller_role
          AND (r.rolsuper OR r.rolbypassrls)
      )
    );

  -- Allow verified server-side CLI bootstrap and trusted invitation/onboarding binding.
  IF v_is_trusted_server THEN
    RETURN NEW;
  END IF;

  -- Authenticated / non-trusted callers must NEVER bind a profile_id during INSERT.
  -- Staff creation must leave profile_id = NULL until trusted server-side onboarding binds it.
  IF TG_OP = 'INSERT' AND NEW.profile_id IS NOT NULL THEN
    RAISE EXCEPTION 'staff_profile_identity_binding_forbidden'
      USING ERRCODE = '42501',
            DETAIL = 'Authenticated callers must create unlinked staff profiles (profile_id = NULL); identity binding requires trusted server-side onboarding.';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.id IS DISTINCT FROM NEW.id
       OR OLD.workspace_id IS DISTINCT FROM NEW.workspace_id
       OR OLD.created_at IS DISTINCT FROM NEW.created_at
       OR OLD.profile_id IS DISTINCT FROM NEW.profile_id THEN
      RAISE EXCEPTION 'staff_profile_identity_immutable'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Fail closed if a non-trusted caller lacks an authenticated user ID.
  IF v_actor_uid IS NULL THEN
    RAISE EXCEPTION 'authentication_required'
      USING ERRCODE = '42501';
  END IF;

  v_is_admin := app_core.has_workspace_permission(NEW.workspace_id, 'can_configure_workspace');

  -- Non-admins (e.g., floor_supervisor with can_manage_staff) must NEVER modify or create
  -- their own staff_profiles record.
  IF NOT v_is_admin THEN
    IF NEW.profile_id = v_actor_uid
       OR (TG_OP = 'UPDATE' AND OLD.profile_id = v_actor_uid) THEN
      RAISE EXCEPTION 'self_role_escalation_forbidden'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Prevent tampering with an existing staff member holding permissions caller does not possess
  -- (permits recovery/reassignment of archived roles when caller dominates existing permissions).
  IF TG_OP = 'UPDATE'
     AND NOT app_core.can_manage_existing_staff_role(NEW.workspace_id, OLD.role_definition_id) THEN
    RAISE EXCEPTION 'role_privilege_escalation_forbidden'
      USING ERRCODE = '42501';
  END IF;

  -- Soft-deleting an existing staff profile without changing its role is permitted once
  -- existing-role dominance above passed; all active updates and inserts require an ACTIVE role.
  IF NOT (TG_OP = 'UPDATE' AND NEW.deleted_at IS NOT NULL AND OLD.role_definition_id = NEW.role_definition_id) THEN
    -- First enforce privilege dominance (blocks escalation via active, archived, or cross-workspace roles).
    IF NOT app_core.can_manage_existing_staff_role(NEW.workspace_id, NEW.role_definition_id) THEN
      RAISE EXCEPTION 'role_privilege_escalation_forbidden'
        USING ERRCODE = '42501';
    END IF;

    -- Never allow assigning an archived role_definition as a NEW role assignment.
    IF NOT app_core.can_assign_role_definition(NEW.workspace_id, NEW.role_definition_id) THEN
      RAISE EXCEPTION 'archived_role_definition_not_assignable'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_core.trg_enforce_staff_role_assignment_security() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_staff_role_assignment_security ON app_core.staff_profiles;
CREATE TRIGGER enforce_staff_role_assignment_security
  BEFORE INSERT OR UPDATE ON app_core.staff_profiles
  FOR EACH ROW
  EXECUTE FUNCTION app_core.trg_enforce_staff_role_assignment_security();

-- ----------------------------------------------------------------------------
-- 1. Workspace Default Seeding (Roles + Configurable Quality Options)
--    CLI/migration-only `app_core` helper + permission-gated `public` wrapper
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_core.seed_workspace_defaults(p_workspace_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
DECLARE
  v_ws_exists        boolean;
  v_roles_inserted   integer := 0;
  v_quality_inserted integer := 0;
  v_row_count        integer := 0;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM app_core.workspaces w
    WHERE w.id = p_workspace_id
      AND w.deleted_at IS NULL
  ) INTO v_ws_exists;

  IF NOT v_ws_exists THEN
    RAISE EXCEPTION 'workspace_not_found' USING ERRCODE = '23503';
  END IF;

  PERFORM set_config('app.audit_reason', 'seed_workspace_defaults', true);

  -- Default role definitions (capability-driven, per-workspace)
  INSERT INTO app_core.role_definitions (
    workspace_id, role_key, display_name, permissions, is_system_default
  )
  VALUES
    (
      p_workspace_id,
      'floor_staff',
      'Floor Staff',
      jsonb_build_object(
        'can_view_workspace_logs', false,
        'can_manage_workspace_logs', false,
        'can_manage_assignments', false,
        'can_resolve_quarantine', false,
        'can_manage_staff', false,
        'can_configure_workspace', false,
        'can_export_reports', false
      ),
      true
    ),
    (
      p_workspace_id,
      'floor_supervisor',
      'Floor Supervisor',
      jsonb_build_object(
        'can_view_workspace_logs', true,
        'can_manage_workspace_logs', true,
        'can_manage_assignments', true,
        'can_resolve_quarantine', true,
        'can_manage_staff', true,
        'can_configure_workspace', false,
        'can_export_reports', true
      ),
      true
    ),
    (
      p_workspace_id,
      'workspace_admin',
      'Workspace Administrator',
      jsonb_build_object(
        'can_view_workspace_logs', true,
        'can_manage_workspace_logs', true,
        'can_manage_assignments', true,
        'can_resolve_quarantine', true,
        'can_manage_staff', true,
        'can_configure_workspace', true,
        'can_export_reports', true
      ),
      true
    )
  ON CONFLICT (workspace_id, role_key) WHERE deleted_at IS NULL DO NOTHING;

  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_roles_inserted := v_row_count;

  -- Approved Phase 1 default quality indicators (configurable; never hardcoded in logic)
  INSERT INTO app_core.quality_options (
    workspace_id, code, label, is_exception_flag, sort_order, is_active
  )
  VALUES
    (p_workspace_id, 'standard', 'Standard', false, 10, true),
    (p_workspace_id, 'exception_flagged', 'Exception Flagged', true, 20, true)
  ON CONFLICT (workspace_id, code) WHERE deleted_at IS NULL DO NOTHING;

  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_quality_inserted := v_row_count;

  RETURN jsonb_build_object(
    'workspace_id', p_workspace_id,
    'roles_inserted', v_roles_inserted,
    'quality_options_inserted', v_quality_inserted
  );
END;
$$;

REVOKE ALL ON FUNCTION app_core.seed_workspace_defaults(uuid) FROM PUBLIC, anon, authenticated;

-- Permission-gated SECURITY INVOKER wrapper for authorized workspace admins
CREATE OR REPLACE FUNCTION public.seed_workspace_defaults(p_workspace_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_roles_inserted   integer := 0;
  v_quality_inserted integer := 0;
  v_row_count        integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'authentication_required' USING ERRCODE = '42501';
  END IF;

  IF NOT app_core.has_workspace_permission(p_workspace_id, 'can_configure_workspace') THEN
    RAISE EXCEPTION 'workspace_configuration_forbidden' USING ERRCODE = '42501';
  END IF;

  PERFORM set_config('app.audit_reason', 'seed_workspace_defaults', true);

  INSERT INTO app_core.role_definitions (
    workspace_id, role_key, display_name, permissions, is_system_default
  )
  VALUES
    (
      p_workspace_id,
      'floor_staff',
      'Floor Staff',
      jsonb_build_object(
        'can_view_workspace_logs', false,
        'can_manage_workspace_logs', false,
        'can_manage_assignments', false,
        'can_resolve_quarantine', false,
        'can_manage_staff', false,
        'can_configure_workspace', false,
        'can_export_reports', false
      ),
      true
    ),
    (
      p_workspace_id,
      'floor_supervisor',
      'Floor Supervisor',
      jsonb_build_object(
        'can_view_workspace_logs', true,
        'can_manage_workspace_logs', true,
        'can_manage_assignments', true,
        'can_resolve_quarantine', true,
        'can_manage_staff', true,
        'can_configure_workspace', false,
        'can_export_reports', true
      ),
      true
    ),
    (
      p_workspace_id,
      'workspace_admin',
      'Workspace Administrator',
      jsonb_build_object(
        'can_view_workspace_logs', true,
        'can_manage_workspace_logs', true,
        'can_manage_assignments', true,
        'can_resolve_quarantine', true,
        'can_manage_staff', true,
        'can_configure_workspace', true,
        'can_export_reports', true
      ),
      true
    )
  ON CONFLICT (workspace_id, role_key) WHERE deleted_at IS NULL DO NOTHING;

  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_roles_inserted := v_row_count;

  INSERT INTO app_core.quality_options (
    workspace_id, code, label, is_exception_flag, sort_order, is_active
  )
  VALUES
    (p_workspace_id, 'standard', 'Standard', false, 10, true),
    (p_workspace_id, 'exception_flagged', 'Exception Flagged', true, 20, true)
  ON CONFLICT (workspace_id, code) WHERE deleted_at IS NULL DO NOTHING;

  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_quality_inserted := v_row_count;

  RETURN jsonb_build_object(
    'workspace_id', p_workspace_id,
    'roles_inserted', v_roles_inserted,
    'quality_options_inserted', v_quality_inserted
  );
END;
$$;

REVOKE ALL ON FUNCTION public.seed_workspace_defaults(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.seed_workspace_defaults(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. public.update_own_profile (SECURITY INVOKER)
--    Allows an authenticated user to update their display name and non-authoritative
--    `default_workspace_id` UI preference hint (never email).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_own_profile(
  p_full_name            text,
  p_default_workspace_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_actor_uid uuid := auth.uid();
  v_profile   app_core.profiles%ROWTYPE;
BEGIN
  IF v_actor_uid IS NULL THEN
    RAISE EXCEPTION 'authentication_required' USING ERRCODE = '42501';
  END IF;

  IF p_full_name IS NULL OR length(trim(p_full_name)) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'invalid_full_name' USING ERRCODE = '22023';
  END IF;

  IF p_default_workspace_id IS NOT NULL
     AND NOT app_core.is_workspace_member(p_default_workspace_id) THEN
    RAISE EXCEPTION 'workspace_membership_required' USING ERRCODE = '42501';
  END IF;

  UPDATE app_core.profiles
  SET full_name            = trim(p_full_name),
      default_workspace_id = p_default_workspace_id,
      version              = version + 1,
      updated_at           = now()
  WHERE id = v_actor_uid
  RETURNING * INTO v_profile;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile_not_found' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object(
    'status', 'committed',
    'record', to_jsonb(v_profile)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_own_profile(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_own_profile(text, uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. public.apply_outbox_mutation (SECURITY INVOKER)
--    Single atomic operational mutation gateway with:
--      - Server-side idempotency deduplication & SHA-256 payload mismatch rejection
--      - Optimistic concurrency (`version` conflict detection returning server snapshot)
--      - 24-hour bounded offline creation grace window + non-throwing quarantine branch
--      - Canonical server target snapshot at `server_received_at`
--      - Same-day staff self-edit enforcement & audited supervisor historical edits
--      - Full enforcement of `app_core` FORCE RLS policies + triggers
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_outbox_mutation(
  p_workspace_id    uuid,
  p_idempotency_key uuid,
  p_operation_type  text,
  p_entity_type     text,
  p_entity_id       uuid,
  p_base_version    integer,
  p_payload         jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_actor_uid           uuid := auth.uid();
  v_server_now          timestamptz := now();
  v_ws_tz               text;
  v_ws_today            date;
  v_request_hash        text;
  v_existing_idem       app_core.idempotency_keys%ROWTYPE;
  v_caller_staff_id     uuid;
  v_is_log_supervisor   boolean;
  v_is_assign_mgr       boolean;
  v_is_staff_mgr        boolean;
  v_is_ws_admin         boolean;
  v_edit_reason         text;
  v_change_reason       text;
  v_response            jsonb;

  -- Daily performance log & quarantine locals
  v_log_id              uuid;
  v_staff_profile_id    uuid;
  v_work_assignment_id  uuid;
  v_category_id         uuid;
  v_quality_option_id   uuid;
  v_log_date            date;
  v_completed_qty       numeric;
  v_manual_target_qty   numeric;
  v_canonical_target    numeric;
  v_client_obs_target   numeric;
  v_duration_minutes    integer;
  v_blocker_notes       text;
  v_client_recorded_at  timestamptz;
  v_grace_deadline      timestamptz;
  v_clock_skew_flagged  boolean := false;
  v_assign_row          app_core.work_assignments%ROWTYPE;
  v_log_row             app_core.daily_performance_logs%ROWTYPE;
  v_quarantine_row      app_core.quarantined_log_submissions%ROWTYPE;

  -- Admin & config entity row variables
  v_dept_row            app_core.departments%ROWTYPE;
  v_cat_row             app_core.operation_categories%ROWTYPE;
  v_qual_row            app_core.quality_options%ROWTYPE;
  v_role_row            app_core.role_definitions%ROWTYPE;
  v_staff_row           app_core.staff_profiles%ROWTYPE;
  v_ws_row              app_core.workspaces%ROWTYPE;
  v_target_role_id      uuid;
BEGIN
  -- 1. Authentication & active workspace membership check
  IF v_actor_uid IS NULL THEN
    RAISE EXCEPTION 'authentication_required' USING ERRCODE = '42501';
  END IF;

  IF p_workspace_id IS NULL OR p_idempotency_key IS NULL OR p_entity_id IS NULL THEN
    RAISE EXCEPTION 'missing_required_mutation_identifiers' USING ERRCODE = '22023';
  END IF;

  IF p_operation_type NOT IN ('create', 'update', 'soft_delete') THEN
    RAISE EXCEPTION 'invalid_operation_type'
      USING ERRCODE = '22023',
            DETAIL = format('Unsupported operation_type: %s', COALESCE(p_operation_type, 'NULL'));
  END IF;

  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'invalid_mutation_payload' USING ERRCODE = '22023';
  END IF;

  IF NOT app_core.is_workspace_member(p_workspace_id) THEN
    RAISE EXCEPTION 'workspace_membership_required' USING ERRCODE = '42501';
  END IF;

  SELECT w.timezone
  INTO v_ws_tz
  FROM app_core.workspaces w
  WHERE w.id = p_workspace_id
    AND w.deleted_at IS NULL;

  IF v_ws_tz IS NULL THEN
    RAISE EXCEPTION 'workspace_not_found' USING ERRCODE = '23503';
  END IF;

  v_ws_today := (v_server_now AT TIME ZONE v_ws_tz)::date;

  -- 2. Deterministic SHA-256 request fingerprint for idempotency safety
  v_request_hash := encode(
    extensions.digest(
      convert_to(
        jsonb_build_object(
          'workspace_id', p_workspace_id,
          'operation_type', p_operation_type,
          'entity_type', p_entity_type,
          'entity_id', p_entity_id,
          'base_version', p_base_version,
          'payload', p_payload
        )::text,
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  );

  -- Serialize concurrent in-flight requests sharing the same (workspace, actor, idempotency_key)
  -- under PostgreSQL READ COMMITTED so simultaneous identical retries return 'deduplicated'
  -- instead of racing on the PK constraint. Released automatically on COMMIT or ROLLBACK.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_workspace_id::text || ':' || v_actor_uid::text || ':' || p_idempotency_key::text,
      0
    )
  );

  SELECT *
  INTO v_existing_idem
  FROM app_core.idempotency_keys ik
  WHERE ik.workspace_id = p_workspace_id
    AND ik.actor_user_id = v_actor_uid
    AND ik.idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing_idem.request_hash <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency_payload_mismatch' USING ERRCODE = '22023';
    END IF;

    RETURN jsonb_build_object(
      'status', 'deduplicated',
      'idempotency_key', p_idempotency_key,
      'original_response', v_existing_idem.response_snapshot
    );
  END IF;

  -- 3. Resolve caller capabilities & transaction-local audit context
  v_caller_staff_id   := app_core.current_staff_id(p_workspace_id);
  v_is_log_supervisor := app_core.has_workspace_permission(p_workspace_id, 'can_manage_workspace_logs');
  v_is_assign_mgr     := app_core.has_workspace_permission(p_workspace_id, 'can_manage_assignments');
  v_is_staff_mgr      := app_core.has_workspace_permission(p_workspace_id, 'can_manage_staff');
  v_is_ws_admin       := app_core.has_workspace_permission(p_workspace_id, 'can_configure_workspace');

  v_edit_reason   := NULLIF(trim(COALESCE(p_payload ->> 'edit_reason', p_payload ->> 'reason', '')), '');
  v_change_reason := NULLIF(trim(COALESCE(p_payload ->> 'change_reason', v_edit_reason, '')), '');

  PERFORM set_config('app.idempotency_key', p_idempotency_key::text, true);
  PERFORM set_config('app.audit_reason', COALESCE(v_edit_reason, ''), true);
  PERFORM set_config('app.change_reason', COALESCE(v_change_reason, ''), true);
  PERFORM set_config('app.audit_metadata', '{}', true);

  -- ==========================================================================
  -- ENTITY A: daily_performance_logs
  -- ==========================================================================
  IF p_entity_type = 'daily_performance_logs' THEN

    IF p_operation_type = 'create' THEN
      v_log_id := COALESCE(p_entity_id, gen_random_uuid());
      v_staff_profile_id := COALESCE(
        NULLIF(p_payload ->> 'staff_profile_id', '')::uuid,
        v_caller_staff_id
      );

      -- Prevent staff impersonation unless caller has supervisor log management capability
      IF NOT v_is_log_supervisor AND v_staff_profile_id IS DISTINCT FROM v_caller_staff_id THEN
        RAISE EXCEPTION 'staff_impersonation_forbidden' USING ERRCODE = '42501';
      END IF;

      v_work_assignment_id := NULLIF(p_payload ->> 'work_assignment_id', '')::uuid;
      v_category_id        := NULLIF(p_payload ->> 'category_id', '')::uuid;
      v_quality_option_id  := NULLIF(p_payload ->> 'quality_option_id', '')::uuid;
      v_log_date           := (p_payload ->> 'log_date')::date;
      v_completed_qty      := (p_payload ->> 'completed_quantity')::numeric;
      v_manual_target_qty  := NULLIF(p_payload ->> 'assigned_target_quantity', '')::numeric;
      v_client_obs_target  := NULLIF(p_payload ->> 'client_observed_target_quantity', '')::numeric;
      v_duration_minutes   := NULLIF(p_payload ->> 'work_duration_minutes', '')::integer;
      v_blocker_notes      := NULLIF(p_payload ->> 'blocker_exception_notes', '');
      v_client_recorded_at := NULLIF(p_payload ->> 'client_recorded_at', '')::timestamptz;

      IF v_log_date IS NULL OR v_category_id IS NULL OR v_quality_option_id IS NULL OR v_completed_qty IS NULL THEN
        RAISE EXCEPTION 'missing_required_log_fields' USING ERRCODE = '22023';
      END IF;

      -- Hard-reject future dates using server-authoritative workspace date
      IF v_log_date > v_ws_today THEN
        RAISE EXCEPTION 'future_log_date_not_allowed' USING ERRCODE = '22023';
      END IF;

      -- Flag suspicious / tampered client timestamps (informational audit signal; never trusted for auth)
      IF v_client_recorded_at IS NOT NULL THEN
        IF v_client_recorded_at > (v_server_now + interval '5 minutes')
           OR (v_client_recorded_at AT TIME ZONE v_ws_tz)::date <> v_log_date
           OR v_client_recorded_at < (v_server_now - interval '48 hours') THEN
          v_clock_skew_flagged := true;
        END IF;
      END IF;

      PERFORM set_config(
        'app.audit_metadata',
        jsonb_build_object(
          'client_recorded_at', v_client_recorded_at,
          'server_received_at', v_server_now,
          'client_clock_skew_flagged', v_clock_skew_flagged
        )::text,
        true
      );

      -- Validate assignment ownership, retroactive linkage, and fetch canonical server target
      IF v_work_assignment_id IS NOT NULL THEN
        SELECT *
        INTO v_assign_row
        FROM app_core.work_assignments wa
        WHERE wa.workspace_id = p_workspace_id
          AND wa.id = v_work_assignment_id
          AND wa.deleted_at IS NULL;

        IF NOT FOUND THEN
          RAISE EXCEPTION 'work_assignment_not_found' USING ERRCODE = '23503';
        END IF;

        IF v_assign_row.assigned_staff_id <> v_staff_profile_id THEN
          RAISE EXCEPTION 'assignment_staff_mismatch' USING ERRCODE = '42501';
        END IF;

        IF v_category_id IS DISTINCT FROM v_assign_row.category_id THEN
          RAISE EXCEPTION 'assignment_category_mismatch' USING ERRCODE = '22023';
        END IF;

        IF v_log_date < (v_assign_row.created_at AT TIME ZONE v_ws_tz)::date THEN
          RAISE EXCEPTION 'retroactive_assignment_linkage_not_allowed' USING ERRCODE = '22023';
        END IF;

        -- Canonical server-authoritative target at server_received_at
        v_canonical_target := v_assign_row.target_quantity;
      ELSE
        v_canonical_target := COALESCE(v_manual_target_qty, 0);
      END IF;

      -- Bounded 24-hour offline creation grace window (server time in workspace timezone)
      v_grace_deadline := ((v_log_date + 1)::timestamp AT TIME ZONE v_ws_tz) + interval '24 hours';

      IF v_server_now > v_grace_deadline THEN
        IF NOT v_is_log_supervisor THEN
          -- NON-THROWING QUARANTINE COMMIT BRANCH:
          -- Persists the expired offline submission safely to the server for
          -- cross-device supervisor review without rolling back the transaction.
          INSERT INTO app_core.quarantined_log_submissions (
            workspace_id,
            staff_profile_id,
            work_assignment_id,
            category_id,
            quality_option_id,
            submitted_by_profile_id,
            source_idempotency_key,
            log_date,
            manual_target_quantity,
            client_observed_target_quantity,
            completed_quantity,
            work_duration_minutes,
            blocker_exception_notes,
            client_recorded_at,
            server_received_at,
            client_clock_skew_flagged,
            quarantine_reason,
            status
          ) VALUES (
            p_workspace_id,
            v_staff_profile_id,
            v_work_assignment_id,
            v_category_id,
            v_quality_option_id,
            v_actor_uid,
            p_idempotency_key,
            v_log_date,
            CASE WHEN v_work_assignment_id IS NULL THEN COALESCE(v_manual_target_qty, 0) ELSE NULL END,
            v_client_obs_target,
            v_completed_qty,
            v_duration_minutes,
            v_blocker_notes,
            v_client_recorded_at,
            v_server_now,
            v_clock_skew_flagged,
            'grace_window_expired',
            'pending_review'
          )
          RETURNING * INTO v_quarantine_row;

          v_response := jsonb_build_object(
            'status', 'quarantined',
            'reason', 'grace_window_expired',
            'quarantine_id', v_quarantine_row.id,
            'client_clock_skew_flagged', v_clock_skew_flagged,
            'quarantine_record', to_jsonb(v_quarantine_row)
          );

          INSERT INTO app_core.idempotency_keys (
            workspace_id, actor_user_id, idempotency_key,
            operation_type, entity_type, entity_id, request_hash, response_snapshot
          ) VALUES (
            p_workspace_id, v_actor_uid, p_idempotency_key,
            p_operation_type, p_entity_type, v_quarantine_row.id, v_request_hash, v_response
          );

          RETURN v_response;
        ELSE
          -- Supervisors recording historical entries past the 24h window must supply an audit reason.
          IF v_edit_reason IS NULL OR length(v_edit_reason) < 3 THEN
            RAISE EXCEPTION 'historical_edit_reason_required' USING ERRCODE = '22023';
          END IF;
        END IF;
      END IF;

      -- Normal commit path into daily_performance_logs
      INSERT INTO app_core.daily_performance_logs (
        id,
        workspace_id,
        staff_profile_id,
        work_assignment_id,
        category_id,
        quality_option_id,
        recorded_by_profile_id,
        log_date,
        assigned_target_quantity,
        client_observed_target_quantity,
        completed_quantity,
        work_duration_minutes,
        blocker_exception_notes,
        client_recorded_at,
        server_received_at
      ) VALUES (
        v_log_id,
        p_workspace_id,
        v_staff_profile_id,
        v_work_assignment_id,
        v_category_id,
        v_quality_option_id,
        v_actor_uid,
        v_log_date,
        v_canonical_target,
        v_client_obs_target,
        v_completed_qty,
        v_duration_minutes,
        v_blocker_notes,
        v_client_recorded_at,
        v_server_now
      )
      RETURNING * INTO v_log_row;

      v_response := jsonb_build_object(
        'status', 'committed',
        'entity_type', p_entity_type,
        'entity_id', v_log_row.id,
        'version', v_log_row.version,
        'client_clock_skew_flagged', v_clock_skew_flagged,
        'record', to_jsonb(v_log_row)
      );

    ELSIF p_operation_type IN ('update', 'soft_delete') THEN
      IF p_base_version IS NULL THEN
        RAISE EXCEPTION 'base_version_required' USING ERRCODE = '22023';
      END IF;

      -- IMPORTANT: Use a normal SELECT (never SELECT ... FOR UPDATE) so restrictive
      -- `dpl_update` RLS USING rules do not hide prior-day logs and produce a
      -- misleading `not_found` error before explicit same-day validation runs.
      SELECT *
      INTO v_log_row
      FROM app_core.daily_performance_logs l
      WHERE l.workspace_id = p_workspace_id
        AND l.id = p_entity_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'daily_performance_log_not_found' USING ERRCODE = 'P0002';
      END IF;

      -- Authorization, soft-delete policy & same-day self-edit vs audited supervisor historical edit
      IF NOT v_is_log_supervisor THEN
        IF p_operation_type = 'soft_delete' THEN
          RAISE EXCEPTION 'log_soft_delete_requires_supervisor' USING ERRCODE = '42501';
        END IF;

        IF v_log_row.staff_profile_id <> v_caller_staff_id
           OR v_log_row.recorded_by_profile_id <> v_actor_uid THEN
          RAISE EXCEPTION 'log_modification_forbidden' USING ERRCODE = '42501';
        END IF;

        IF v_log_row.deleted_at IS NOT NULL THEN
          RAISE EXCEPTION 'daily_performance_log_deleted' USING ERRCODE = 'P0001';
        END IF;

        IF v_log_row.log_date <> v_ws_today THEN
          RAISE EXCEPTION 'self_edit_window_expired' USING ERRCODE = '42501';
        END IF;

        IF p_payload ? 'log_date' AND (p_payload ->> 'log_date')::date IS DISTINCT FROM v_log_row.log_date THEN
          RAISE EXCEPTION 'staff_cannot_change_log_date' USING ERRCODE = '42501';
        END IF;
      ELSE
        -- Historical supervisor edits and soft deletes require a mandatory non-empty audit reason
        IF v_log_row.log_date <> v_ws_today
           OR (p_payload ? 'log_date' AND (p_payload ->> 'log_date')::date IS DISTINCT FROM v_log_row.log_date)
           OR p_operation_type = 'soft_delete' THEN
          IF v_edit_reason IS NULL OR length(v_edit_reason) < 3 THEN
            RAISE EXCEPTION 'historical_edit_reason_required' USING ERRCODE = '22023';
          END IF;
        END IF;
      END IF;

      -- Assignment-linked logs cannot diverge from their assignment's category_id
      IF p_operation_type = 'update'
         AND v_log_row.work_assignment_id IS NOT NULL
         AND p_payload ? 'category_id'
         AND NULLIF(p_payload ->> 'category_id', '')::uuid IS DISTINCT FROM v_log_row.category_id THEN
        RAISE EXCEPTION 'assignment_category_mismatch' USING ERRCODE = '22023';
      END IF;

      -- Optimistic concurrency conflict check (do NOT persist idempotency key on conflict)
      IF v_log_row.version <> p_base_version THEN
        RETURN jsonb_build_object(
          'status', 'conflict',
          'entity_type', p_entity_type,
          'entity_id', v_log_row.id,
          'expected_version', p_base_version,
          'server_version', v_log_row.version,
          'server_snapshot', to_jsonb(v_log_row)
        );
      END IF;

      -- Atomic guarded UPDATE with version predicate & RETURNING (handles concurrent races)
      IF p_operation_type = 'soft_delete' THEN
        UPDATE app_core.daily_performance_logs
        SET deleted_at = COALESCE(deleted_at, v_server_now),
            version    = version + 1,
            updated_at = v_server_now
        WHERE workspace_id = p_workspace_id
          AND id = p_entity_id
          AND version = p_base_version
        RETURNING * INTO v_log_row;
      ELSE
        UPDATE app_core.daily_performance_logs
        SET category_id              = COALESCE(NULLIF(p_payload ->> 'category_id', '')::uuid, category_id),
            quality_option_id        = COALESCE(NULLIF(p_payload ->> 'quality_option_id', '')::uuid, quality_option_id),
            log_date                 = CASE
                                         WHEN p_payload ? 'log_date' THEN (p_payload ->> 'log_date')::date
                                         ELSE log_date
                                       END,
            assigned_target_quantity = CASE
                                         WHEN work_assignment_id IS NULL AND p_payload ? 'assigned_target_quantity'
                                           THEN (p_payload ->> 'assigned_target_quantity')::numeric
                                         ELSE assigned_target_quantity
                                       END,
            completed_quantity       = CASE
                                         WHEN p_payload ? 'completed_quantity'
                                           THEN (p_payload ->> 'completed_quantity')::numeric
                                         ELSE completed_quantity
                                       END,
            work_duration_minutes    = CASE
                                         WHEN p_payload ? 'work_duration_minutes'
                                           THEN NULLIF(p_payload ->> 'work_duration_minutes', '')::integer
                                         ELSE work_duration_minutes
                                       END,
            blocker_exception_notes  = CASE
                                         WHEN p_payload ? 'blocker_exception_notes'
                                           THEN NULLIF(p_payload ->> 'blocker_exception_notes', '')
                                         ELSE blocker_exception_notes
                                       END,
            version                  = version + 1,
            updated_at               = v_server_now
        WHERE workspace_id = p_workspace_id
          AND id = p_entity_id
          AND version = p_base_version
        RETURNING * INTO v_log_row;
      END IF;

      -- Re-check row if atomic guarded UPDATE matched 0 rows (concurrent version bump or midnight cutoff)
      IF NOT FOUND THEN
        SELECT *
        INTO v_log_row
        FROM app_core.daily_performance_logs l
        WHERE l.workspace_id = p_workspace_id
          AND l.id = p_entity_id;

        IF FOUND AND v_log_row.version <> p_base_version THEN
          RETURN jsonb_build_object(
            'status', 'conflict',
            'entity_type', p_entity_type,
            'entity_id', v_log_row.id,
            'expected_version', p_base_version,
            'server_version', v_log_row.version,
            'server_snapshot', to_jsonb(v_log_row)
          );
        END IF;

        IF NOT v_is_log_supervisor THEN
          IF FOUND AND v_log_row.deleted_at IS NOT NULL THEN
            RAISE EXCEPTION 'daily_performance_log_deleted' USING ERRCODE = 'P0001';
          END IF;
          RAISE EXCEPTION 'self_edit_window_expired' USING ERRCODE = '42501';
        END IF;

        RAISE EXCEPTION 'daily_performance_log_not_found' USING ERRCODE = 'P0002';
      END IF;

      v_response := jsonb_build_object(
        'status', 'committed',
        'entity_type', p_entity_type,
        'entity_id', v_log_row.id,
        'version', v_log_row.version,
        'record', to_jsonb(v_log_row)
      );
    END IF;

  -- ==========================================================================
  -- ENTITY B: work_assignments
  -- ==========================================================================
  ELSIF p_entity_type = 'work_assignments' THEN

    IF p_operation_type = 'create' THEN
      IF NOT v_is_assign_mgr THEN
        RAISE EXCEPTION 'assignment_management_forbidden' USING ERRCODE = '42501';
      END IF;

      INSERT INTO app_core.work_assignments (
        id,
        workspace_id,
        department_id,
        assigned_staff_id,
        category_id,
        assigned_by_profile_id,
        title,
        description,
        target_quantity,
        scheduled_date,
        due_date,
        assignment_status
      ) VALUES (
        COALESCE(p_entity_id, gen_random_uuid()),
        p_workspace_id,
        (p_payload ->> 'department_id')::uuid,
        (p_payload ->> 'assigned_staff_id')::uuid,
        (p_payload ->> 'category_id')::uuid,
        v_actor_uid,
        p_payload ->> 'title',
        NULLIF(p_payload ->> 'description', ''),
        (p_payload ->> 'target_quantity')::numeric,
        (p_payload ->> 'scheduled_date')::date,
        NULLIF(p_payload ->> 'due_date', '')::date,
        COALESCE(NULLIF(p_payload ->> 'assignment_status', ''), 'assigned')
      )
      RETURNING * INTO v_assign_row;

      v_response := jsonb_build_object(
        'status', 'committed',
        'entity_type', p_entity_type,
        'entity_id', v_assign_row.id,
        'version', v_assign_row.version,
        'record', to_jsonb(v_assign_row)
      );

    ELSIF p_operation_type IN ('update', 'soft_delete') THEN
      IF p_base_version IS NULL THEN
        RAISE EXCEPTION 'base_version_required' USING ERRCODE = '22023';
      END IF;

      SELECT *
      INTO v_assign_row
      FROM app_core.work_assignments wa
      WHERE wa.workspace_id = p_workspace_id
        AND wa.id = p_entity_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'work_assignment_not_found' USING ERRCODE = 'P0002';
      END IF;

      IF v_assign_row.version <> p_base_version THEN
        RETURN jsonb_build_object(
          'status', 'conflict',
          'entity_type', p_entity_type,
          'entity_id', v_assign_row.id,
          'expected_version', p_base_version,
          'server_version', v_assign_row.version,
          'server_snapshot', to_jsonb(v_assign_row)
        );
      END IF;

      IF p_operation_type = 'soft_delete' THEN
        IF NOT v_is_assign_mgr THEN
          RAISE EXCEPTION 'assignment_management_forbidden' USING ERRCODE = '42501';
        END IF;

        UPDATE app_core.work_assignments
        SET deleted_at = COALESCE(deleted_at, clock_timestamp()),
            version    = version + 1,
            updated_at = clock_timestamp()
        WHERE workspace_id = p_workspace_id
          AND id = p_entity_id
        RETURNING * INTO v_assign_row;

      ELSIF NOT v_is_assign_mgr THEN
        -- Floor staff may ONLY transition assignment_status on their own assignment
        IF v_assign_row.assigned_staff_id <> v_caller_staff_id THEN
          RAISE EXCEPTION 'assignment_modification_forbidden' USING ERRCODE = '42501';
        END IF;

        IF (p_payload - 'assignment_status' - 'edit_reason' - 'reason') <> '{}'::jsonb THEN
          RAISE EXCEPTION 'assignment_field_modification_forbidden' USING ERRCODE = '42501';
        END IF;

        IF COALESCE(p_payload ->> 'assignment_status', '') NOT IN ('in_progress', 'completed') THEN
          RAISE EXCEPTION 'invalid_staff_assignment_status_transition' USING ERRCODE = '42501';
        END IF;

        UPDATE app_core.work_assignments
        SET assignment_status = p_payload ->> 'assignment_status',
            version           = version + 1,
            updated_at        = clock_timestamp()
        WHERE workspace_id = p_workspace_id
          AND id = p_entity_id
        RETURNING * INTO v_assign_row;

      ELSE
        -- Supervisor / assignment manager full update (target & status changes auto-append monotonic history)
        UPDATE app_core.work_assignments
        SET department_id     = COALESCE(NULLIF(p_payload ->> 'department_id', '')::uuid, department_id),
            assigned_staff_id = COALESCE(NULLIF(p_payload ->> 'assigned_staff_id', '')::uuid, assigned_staff_id),
            category_id       = COALESCE(NULLIF(p_payload ->> 'category_id', '')::uuid, category_id),
            title             = COALESCE(NULLIF(p_payload ->> 'title', ''), title),
            description       = CASE
                                  WHEN p_payload ? 'description' THEN NULLIF(p_payload ->> 'description', '')
                                  ELSE description
                                END,
            target_quantity   = CASE
                                  WHEN p_payload ? 'target_quantity' THEN (p_payload ->> 'target_quantity')::numeric
                                  ELSE target_quantity
                                END,
            scheduled_date    = COALESCE(NULLIF(p_payload ->> 'scheduled_date', '')::date, scheduled_date),
            due_date          = CASE
                                  WHEN p_payload ? 'due_date' THEN NULLIF(p_payload ->> 'due_date', '')::date
                                  ELSE due_date
                                END,
            assignment_status = COALESCE(NULLIF(p_payload ->> 'assignment_status', ''), assignment_status),
            version           = version + 1,
            updated_at        = clock_timestamp()
        WHERE workspace_id = p_workspace_id
          AND id = p_entity_id
        RETURNING * INTO v_assign_row;
      END IF;

      v_response := jsonb_build_object(
        'status', 'committed',
        'entity_type', p_entity_type,
        'entity_id', v_assign_row.id,
        'version', v_assign_row.version,
        'record', to_jsonb(v_assign_row)
      );
    END IF;

  -- ==========================================================================
  -- ENTITY C: staff_profiles (can_manage_staff + strict anti-escalation checks)
  -- ==========================================================================
  ELSIF p_entity_type = 'staff_profiles' THEN
    IF NOT v_is_staff_mgr THEN
      RAISE EXCEPTION 'staff_management_forbidden' USING ERRCODE = '42501';
    END IF;

    IF p_operation_type = 'create' THEN
      -- Authenticated callers (including supervisors and workspace admins) must NEVER
      -- choose or bind a profile_id on creation. Unlinked staff_profiles rows are created
      -- with profile_id = NULL and bound strictly via trusted server-side onboarding (Phase 2).
      IF p_payload ? 'profile_id' AND NULLIF(p_payload ->> 'profile_id', '') IS NOT NULL THEN
        RAISE EXCEPTION 'staff_profile_identity_binding_forbidden' USING ERRCODE = '42501';
      END IF;

      v_target_role_id := NULLIF(p_payload ->> 'role_definition_id', '')::uuid;

      IF NOT app_core.can_manage_existing_staff_role(p_workspace_id, v_target_role_id) THEN
        RAISE EXCEPTION 'role_privilege_escalation_forbidden' USING ERRCODE = '42501';
      END IF;

      IF NOT app_core.can_assign_role_definition(p_workspace_id, v_target_role_id) THEN
        RAISE EXCEPTION 'archived_role_definition_not_assignable' USING ERRCODE = '42501';
      END IF;

      INSERT INTO app_core.staff_profiles (
        id, workspace_id, department_id, role_definition_id,
        employee_code, display_name, employment_status
      ) VALUES (
        COALESCE(p_entity_id, gen_random_uuid()),
        p_workspace_id,
        (p_payload ->> 'department_id')::uuid,
        v_target_role_id,
        p_payload ->> 'employee_code',
        p_payload ->> 'display_name',
        COALESCE(NULLIF(p_payload ->> 'employment_status', ''), 'active')
      )
      RETURNING * INTO v_staff_row;
    ELSE
      IF p_base_version IS NULL THEN
        RAISE EXCEPTION 'base_version_required' USING ERRCODE = '22023';
      END IF;

      -- Normal SELECT (no FOR UPDATE) so restrictive staff_profiles_update RLS USING
      -- does not mask self-modification or higher-privileged targets as not_found.
      SELECT * INTO v_staff_row
      FROM app_core.staff_profiles sp
      WHERE sp.workspace_id = p_workspace_id AND sp.id = p_entity_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'staff_profile_not_found' USING ERRCODE = 'P0002';
      END IF;

      IF NOT v_is_ws_admin
         AND (v_staff_row.profile_id = v_actor_uid OR v_staff_row.id = v_caller_staff_id) THEN
        RAISE EXCEPTION 'self_role_escalation_forbidden' USING ERRCODE = '42501';
      END IF;

      IF NOT app_core.can_manage_existing_staff_role(p_workspace_id, v_staff_row.role_definition_id) THEN
        RAISE EXCEPTION 'role_privilege_escalation_forbidden' USING ERRCODE = '42501';
      END IF;

      IF p_operation_type = 'update' THEN
        IF p_payload ? 'profile_id'
           AND NULLIF(p_payload ->> 'profile_id', '')::uuid IS DISTINCT FROM v_staff_row.profile_id THEN
          RAISE EXCEPTION 'staff_profile_identity_immutable' USING ERRCODE = '42501';
        END IF;

        v_target_role_id := COALESCE(
          NULLIF(p_payload ->> 'role_definition_id', '')::uuid,
          v_staff_row.role_definition_id
        );
        IF NOT app_core.can_manage_existing_staff_role(p_workspace_id, v_target_role_id) THEN
          RAISE EXCEPTION 'role_privilege_escalation_forbidden' USING ERRCODE = '42501';
        END IF;

        IF NOT app_core.can_assign_role_definition(p_workspace_id, v_target_role_id) THEN
          RAISE EXCEPTION 'archived_role_definition_not_assignable' USING ERRCODE = '42501';
        END IF;
      END IF;

      IF v_staff_row.version <> p_base_version THEN
        RETURN jsonb_build_object(
          'status', 'conflict',
          'entity_type', p_entity_type,
          'entity_id', v_staff_row.id,
          'expected_version', p_base_version,
          'server_version', v_staff_row.version,
          'server_snapshot', to_jsonb(v_staff_row)
        );
      END IF;

      IF p_operation_type = 'soft_delete' THEN
        UPDATE app_core.staff_profiles
        SET deleted_at        = COALESCE(deleted_at, v_server_now),
            employment_status = 'inactive',
            version           = version + 1,
            updated_at        = v_server_now
        WHERE workspace_id = p_workspace_id
          AND id = p_entity_id
          AND version = p_base_version
        RETURNING * INTO v_staff_row;
      ELSE
        UPDATE app_core.staff_profiles
        SET department_id      = COALESCE(NULLIF(p_payload ->> 'department_id', '')::uuid, department_id),
            role_definition_id = v_target_role_id,
            employee_code      = COALESCE(NULLIF(p_payload ->> 'employee_code', ''), employee_code),
            display_name       = COALESCE(NULLIF(p_payload ->> 'display_name', ''), display_name),
            employment_status  = COALESCE(NULLIF(p_payload ->> 'employment_status', ''), employment_status),
            version            = version + 1,
            updated_at         = v_server_now
        WHERE workspace_id = p_workspace_id
          AND id = p_entity_id
          AND version = p_base_version
        RETURNING * INTO v_staff_row;
      END IF;

      IF NOT FOUND THEN
        SELECT * INTO v_staff_row
        FROM app_core.staff_profiles sp
        WHERE sp.workspace_id = p_workspace_id AND sp.id = p_entity_id;

        IF FOUND AND v_staff_row.version <> p_base_version THEN
          RETURN jsonb_build_object(
            'status', 'conflict',
            'entity_type', p_entity_type,
            'entity_id', v_staff_row.id,
            'expected_version', p_base_version,
            'server_version', v_staff_row.version,
            'server_snapshot', to_jsonb(v_staff_row)
          );
        END IF;

        RAISE EXCEPTION 'staff_profile_not_found' USING ERRCODE = 'P0002';
      END IF;
    END IF;

    v_response := jsonb_build_object(
      'status', 'committed',
      'entity_type', p_entity_type,
      'entity_id', v_staff_row.id,
      'version', v_staff_row.version,
      'record', to_jsonb(v_staff_row)
    );

  -- ==========================================================================
  -- ENTITY D: departments (can_configure_workspace)
  -- ==========================================================================
  ELSIF p_entity_type = 'departments' THEN
    IF NOT v_is_ws_admin THEN
      RAISE EXCEPTION 'workspace_configuration_forbidden' USING ERRCODE = '42501';
    END IF;

    IF p_operation_type = 'create' THEN
      INSERT INTO app_core.departments (id, workspace_id, name, code, is_active)
      VALUES (
        COALESCE(p_entity_id, gen_random_uuid()),
        p_workspace_id,
        p_payload ->> 'name',
        NULLIF(p_payload ->> 'code', ''),
        COALESCE((p_payload ->> 'is_active')::boolean, true)
      )
      RETURNING * INTO v_dept_row;
    ELSE
      IF p_base_version IS NULL THEN
        RAISE EXCEPTION 'base_version_required' USING ERRCODE = '22023';
      END IF;

      SELECT * INTO v_dept_row
      FROM app_core.departments d
      WHERE d.workspace_id = p_workspace_id AND d.id = p_entity_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'department_not_found' USING ERRCODE = 'P0002';
      END IF;

      IF v_dept_row.version <> p_base_version THEN
        RETURN jsonb_build_object(
          'status', 'conflict',
          'entity_type', p_entity_type,
          'entity_id', v_dept_row.id,
          'expected_version', p_base_version,
          'server_version', v_dept_row.version,
          'server_snapshot', to_jsonb(v_dept_row)
        );
      END IF;

      IF p_operation_type = 'soft_delete' THEN
        UPDATE app_core.departments
        SET deleted_at = COALESCE(deleted_at, v_server_now),
            is_active  = false,
            version    = version + 1,
            updated_at = v_server_now
        WHERE workspace_id = p_workspace_id AND id = p_entity_id
        RETURNING * INTO v_dept_row;
      ELSE
        UPDATE app_core.departments
        SET name       = COALESCE(NULLIF(p_payload ->> 'name', ''), name),
            code       = CASE WHEN p_payload ? 'code' THEN NULLIF(p_payload ->> 'code', '') ELSE code END,
            is_active  = COALESCE((p_payload ->> 'is_active')::boolean, is_active),
            version    = version + 1,
            updated_at = v_server_now
        WHERE workspace_id = p_workspace_id AND id = p_entity_id
        RETURNING * INTO v_dept_row;
      END IF;
    END IF;

    v_response := jsonb_build_object(
      'status', 'committed',
      'entity_type', p_entity_type,
      'entity_id', v_dept_row.id,
      'version', v_dept_row.version,
      'record', to_jsonb(v_dept_row)
    );

  -- ==========================================================================
  -- ENTITY E: operation_categories (can_configure_workspace)
  -- ==========================================================================
  ELSIF p_entity_type = 'operation_categories' THEN
    IF NOT v_is_ws_admin THEN
      RAISE EXCEPTION 'workspace_configuration_forbidden' USING ERRCODE = '42501';
    END IF;

    IF p_operation_type = 'create' THEN
      INSERT INTO app_core.operation_categories (id, workspace_id, name, unit_label, is_active)
      VALUES (
        COALESCE(p_entity_id, gen_random_uuid()),
        p_workspace_id,
        p_payload ->> 'name',
        p_payload ->> 'unit_label',
        COALESCE((p_payload ->> 'is_active')::boolean, true)
      )
      RETURNING * INTO v_cat_row;
    ELSE
      IF p_base_version IS NULL THEN
        RAISE EXCEPTION 'base_version_required' USING ERRCODE = '22023';
      END IF;

      SELECT * INTO v_cat_row
      FROM app_core.operation_categories c
      WHERE c.workspace_id = p_workspace_id AND c.id = p_entity_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'operation_category_not_found' USING ERRCODE = 'P0002';
      END IF;

      IF v_cat_row.version <> p_base_version THEN
        RETURN jsonb_build_object(
          'status', 'conflict',
          'entity_type', p_entity_type,
          'entity_id', v_cat_row.id,
          'expected_version', p_base_version,
          'server_version', v_cat_row.version,
          'server_snapshot', to_jsonb(v_cat_row)
        );
      END IF;

      IF p_operation_type = 'soft_delete' THEN
        UPDATE app_core.operation_categories
        SET deleted_at = COALESCE(deleted_at, v_server_now),
            is_active  = false,
            version    = version + 1,
            updated_at = v_server_now
        WHERE workspace_id = p_workspace_id AND id = p_entity_id
        RETURNING * INTO v_cat_row;
      ELSE
        UPDATE app_core.operation_categories
        SET name       = COALESCE(NULLIF(p_payload ->> 'name', ''), name),
            unit_label = COALESCE(NULLIF(p_payload ->> 'unit_label', ''), unit_label),
            is_active  = COALESCE((p_payload ->> 'is_active')::boolean, is_active),
            version    = version + 1,
            updated_at = v_server_now
        WHERE workspace_id = p_workspace_id AND id = p_entity_id
        RETURNING * INTO v_cat_row;
      END IF;
    END IF;

    v_response := jsonb_build_object(
      'status', 'committed',
      'entity_type', p_entity_type,
      'entity_id', v_cat_row.id,
      'version', v_cat_row.version,
      'record', to_jsonb(v_cat_row)
    );

  -- ==========================================================================
  -- ENTITY F: quality_options (can_configure_workspace)
  -- ==========================================================================
  ELSIF p_entity_type = 'quality_options' THEN
    IF NOT v_is_ws_admin THEN
      RAISE EXCEPTION 'workspace_configuration_forbidden' USING ERRCODE = '42501';
    END IF;

    IF p_operation_type = 'create' THEN
      INSERT INTO app_core.quality_options (
        id, workspace_id, code, label, is_exception_flag, sort_order, is_active
      ) VALUES (
        COALESCE(p_entity_id, gen_random_uuid()),
        p_workspace_id,
        p_payload ->> 'code',
        p_payload ->> 'label',
        COALESCE((p_payload ->> 'is_exception_flag')::boolean, false),
        COALESCE((p_payload ->> 'sort_order')::integer, 0),
        COALESCE((p_payload ->> 'is_active')::boolean, true)
      )
      RETURNING * INTO v_qual_row;
    ELSE
      IF p_base_version IS NULL THEN
        RAISE EXCEPTION 'base_version_required' USING ERRCODE = '22023';
      END IF;

      SELECT * INTO v_qual_row
      FROM app_core.quality_options q
      WHERE q.workspace_id = p_workspace_id AND q.id = p_entity_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'quality_option_not_found' USING ERRCODE = 'P0002';
      END IF;

      IF v_qual_row.version <> p_base_version THEN
        RETURN jsonb_build_object(
          'status', 'conflict',
          'entity_type', p_entity_type,
          'entity_id', v_qual_row.id,
          'expected_version', p_base_version,
          'server_version', v_qual_row.version,
          'server_snapshot', to_jsonb(v_qual_row)
        );
      END IF;

      IF p_operation_type = 'soft_delete' THEN
        UPDATE app_core.quality_options
        SET deleted_at = COALESCE(deleted_at, v_server_now),
            is_active  = false,
            version    = version + 1,
            updated_at = v_server_now
        WHERE workspace_id = p_workspace_id AND id = p_entity_id
        RETURNING * INTO v_qual_row;
      ELSE
        UPDATE app_core.quality_options
        SET label             = COALESCE(NULLIF(p_payload ->> 'label', ''), label),
            is_exception_flag = COALESCE((p_payload ->> 'is_exception_flag')::boolean, is_exception_flag),
            sort_order        = COALESCE((p_payload ->> 'sort_order')::integer, sort_order),
            is_active         = COALESCE((p_payload ->> 'is_active')::boolean, is_active),
            version           = version + 1,
            updated_at        = v_server_now
        WHERE workspace_id = p_workspace_id AND id = p_entity_id
        RETURNING * INTO v_qual_row;
      END IF;
    END IF;

    v_response := jsonb_build_object(
      'status', 'committed',
      'entity_type', p_entity_type,
      'entity_id', v_qual_row.id,
      'version', v_qual_row.version,
      'record', to_jsonb(v_qual_row)
    );

  -- ==========================================================================
  -- ENTITY G: role_definitions (can_configure_workspace)
  -- ==========================================================================
  ELSIF p_entity_type = 'role_definitions' THEN
    IF NOT v_is_ws_admin THEN
      RAISE EXCEPTION 'workspace_configuration_forbidden' USING ERRCODE = '42501';
    END IF;

    IF p_operation_type = 'create' THEN
      INSERT INTO app_core.role_definitions (
        id, workspace_id, role_key, display_name, permissions, is_system_default
      ) VALUES (
        COALESCE(p_entity_id, gen_random_uuid()),
        p_workspace_id,
        p_payload ->> 'role_key',
        p_payload ->> 'display_name',
        COALESCE(p_payload -> 'permissions', '{}'::jsonb),
        false
      )
      RETURNING * INTO v_role_row;
    ELSE
      IF p_base_version IS NULL THEN
        RAISE EXCEPTION 'base_version_required' USING ERRCODE = '22023';
      END IF;

      SELECT * INTO v_role_row
      FROM app_core.role_definitions r
      WHERE r.workspace_id = p_workspace_id AND r.id = p_entity_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'role_definition_not_found' USING ERRCODE = 'P0002';
      END IF;

      IF v_role_row.version <> p_base_version THEN
        RETURN jsonb_build_object(
          'status', 'conflict',
          'entity_type', p_entity_type,
          'entity_id', v_role_row.id,
          'expected_version', p_base_version,
          'server_version', v_role_row.version,
          'server_snapshot', to_jsonb(v_role_row)
        );
      END IF;

      IF p_operation_type = 'soft_delete' THEN
        IF v_role_row.is_system_default THEN
          RAISE EXCEPTION 'system_default_role_cannot_be_deleted' USING ERRCODE = '42501';
        END IF;

        IF EXISTS (
          SELECT 1
          FROM app_core.staff_profiles sp
          WHERE sp.workspace_id = p_workspace_id
            AND sp.role_definition_id = p_entity_id
            AND sp.deleted_at IS NULL
        ) THEN
          RAISE EXCEPTION 'role_definition_in_use_by_active_staff' USING ERRCODE = 'P0001';
        END IF;

        UPDATE app_core.role_definitions
        SET deleted_at = COALESCE(deleted_at, v_server_now),
            version    = version + 1,
            updated_at = v_server_now
        WHERE workspace_id = p_workspace_id AND id = p_entity_id
        RETURNING * INTO v_role_row;
      ELSE
        UPDATE app_core.role_definitions
        SET display_name = COALESCE(NULLIF(p_payload ->> 'display_name', ''), display_name),
            permissions  = COALESCE(p_payload -> 'permissions', permissions),
            version      = version + 1,
            updated_at   = v_server_now
        WHERE workspace_id = p_workspace_id AND id = p_entity_id
        RETURNING * INTO v_role_row;
      END IF;
    END IF;

    v_response := jsonb_build_object(
      'status', 'committed',
      'entity_type', p_entity_type,
      'entity_id', v_role_row.id,
      'version', v_role_row.version,
      'record', to_jsonb(v_role_row)
    );

  -- ==========================================================================
  -- ENTITY H: workspaces (update only, can_configure_workspace)
  -- ==========================================================================
  ELSIF p_entity_type = 'workspaces' THEN
    IF NOT v_is_ws_admin THEN
      RAISE EXCEPTION 'workspace_configuration_forbidden' USING ERRCODE = '42501';
    END IF;

    IF p_operation_type <> 'update' OR p_entity_id <> p_workspace_id THEN
      RAISE EXCEPTION 'invalid_workspace_mutation' USING ERRCODE = '22023';
    END IF;

    IF p_base_version IS NULL THEN
      RAISE EXCEPTION 'base_version_required' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_ws_row
    FROM app_core.workspaces w
    WHERE w.id = p_workspace_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'workspace_not_found' USING ERRCODE = 'P0002';
    END IF;

    IF v_ws_row.version <> p_base_version THEN
      RETURN jsonb_build_object(
        'status', 'conflict',
        'entity_type', p_entity_type,
        'entity_id', v_ws_row.id,
        'expected_version', p_base_version,
        'server_version', v_ws_row.version,
        'server_snapshot', to_jsonb(v_ws_row)
      );
    END IF;

    UPDATE app_core.workspaces
    SET name       = COALESCE(NULLIF(p_payload ->> 'name', ''), name),
        timezone   = COALESCE(NULLIF(p_payload ->> 'timezone', ''), timezone),
        version    = version + 1,
        updated_at = v_server_now
    WHERE id = p_workspace_id
    RETURNING * INTO v_ws_row;

    v_response := jsonb_build_object(
      'status', 'committed',
      'entity_type', p_entity_type,
      'entity_id', v_ws_row.id,
      'version', v_ws_row.version,
      'record', to_jsonb(v_ws_row)
    );

  ELSE
    RAISE EXCEPTION 'unsupported_entity_type'
      USING ERRCODE = '22023',
            DETAIL = format('Unsupported entity_type: %s', COALESCE(p_entity_type, 'NULL'));
  END IF;

  -- 4. Persist atomic idempotency record for every committed mutation
  INSERT INTO app_core.idempotency_keys (
    workspace_id,
    actor_user_id,
    idempotency_key,
    operation_type,
    entity_type,
    entity_id,
    request_hash,
    response_snapshot
  ) VALUES (
    p_workspace_id,
    v_actor_uid,
    p_idempotency_key,
    p_operation_type,
    p_entity_type,
    (v_response ->> 'entity_id')::uuid,
    v_request_hash,
    v_response
  );

  RETURN v_response;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_outbox_mutation(uuid, uuid, text, text, uuid, integer, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_outbox_mutation(uuid, uuid, text, text, uuid, integer, jsonb) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. public.resolve_outbox_conflict (SECURITY INVOKER)
--    Resolves optimistic concurrency conflicts (`accept_server` or `keep_local`).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_outbox_conflict(
  p_workspace_id            uuid,
  p_idempotency_key         uuid,
  p_entity_type             text,
  p_entity_id               uuid,
  p_expected_server_version integer,
  p_resolution_strategy     text,
  p_payload                 jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_actor_uid     uuid := auth.uid();
  v_server_record jsonb;
BEGIN
  IF v_actor_uid IS NULL THEN
    RAISE EXCEPTION 'authentication_required' USING ERRCODE = '42501';
  END IF;

  IF NOT app_core.is_workspace_member(p_workspace_id) THEN
    RAISE EXCEPTION 'workspace_membership_required' USING ERRCODE = '42501';
  END IF;

  IF p_resolution_strategy = 'keep_local' THEN
    RETURN public.apply_outbox_mutation(
      p_workspace_id,
      p_idempotency_key,
      'update',
      p_entity_type,
      p_entity_id,
      p_expected_server_version,
      COALESCE(p_payload, '{}'::jsonb)
    );
  ELSIF p_resolution_strategy = 'accept_server' THEN
    IF p_entity_type = 'daily_performance_logs' THEN
      SELECT to_jsonb(l) INTO v_server_record
      FROM app_core.daily_performance_logs l
      WHERE l.workspace_id = p_workspace_id AND l.id = p_entity_id;
    ELSIF p_entity_type = 'work_assignments' THEN
      SELECT to_jsonb(wa) INTO v_server_record
      FROM app_core.work_assignments wa
      WHERE wa.workspace_id = p_workspace_id AND wa.id = p_entity_id;
    ELSE
      RAISE EXCEPTION 'unsupported_conflict_entity_type'
        USING ERRCODE = '22023',
              DETAIL = format('Unsupported conflict entity_type: %s', COALESCE(p_entity_type, 'NULL'));
    END IF;

    IF v_server_record IS NULL THEN
      RAISE EXCEPTION 'entity_not_found' USING ERRCODE = 'P0002';
    END IF;

    RETURN jsonb_build_object(
      'status', 'accepted_server',
      'entity_type', p_entity_type,
      'entity_id', p_entity_id,
      'server_snapshot', v_server_record
    );
  ELSE
    RAISE EXCEPTION 'invalid_resolution_strategy'
      USING ERRCODE = '22023',
            DETAIL = format('Unsupported resolution strategy: %s', COALESCE(p_resolution_strategy, 'NULL'));
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_outbox_conflict(uuid, uuid, text, uuid, integer, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_outbox_conflict(uuid, uuid, text, uuid, integer, text, jsonb) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. public.resolve_quarantined_submission (SECURITY INVOKER)
--    Cross-device audited supervisor approval / rejection of expired offline
--    submissions with single-materialization idempotency protection.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_quarantined_submission(
  p_workspace_id               uuid,
  p_quarantine_id              uuid,
  p_decision                   text,
  p_resolution_reason          text,
  p_resolution_idempotency_key uuid,
  p_expected_version           integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_actor_uid        uuid := auth.uid();
  v_server_now       timestamptz := now();
  v_trimmed_reason   text;
  v_request_hash     text;
  v_existing_idem    app_core.idempotency_keys%ROWTYPE;
  v_q_row            app_core.quarantined_log_submissions%ROWTYPE;
  v_assign_row       app_core.work_assignments%ROWTYPE;
  v_new_log_row      app_core.daily_performance_logs%ROWTYPE;
  v_canonical_target numeric;
  v_response         jsonb;
BEGIN
  IF v_actor_uid IS NULL THEN
    RAISE EXCEPTION 'authentication_required' USING ERRCODE = '42501';
  END IF;

  IF p_workspace_id IS NULL OR p_quarantine_id IS NULL OR p_resolution_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'missing_required_resolution_identifiers' USING ERRCODE = '22023';
  END IF;

  IF p_decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'invalid_quarantine_decision'
      USING ERRCODE = '22023',
            DETAIL = format('Unsupported quarantine decision: %s', COALESCE(p_decision, 'NULL'));
  END IF;

  v_trimmed_reason := NULLIF(trim(COALESCE(p_resolution_reason, '')), '');
  IF v_trimmed_reason IS NULL OR length(v_trimmed_reason) < 3 THEN
    RAISE EXCEPTION 'resolution_reason_required' USING ERRCODE = '22023';
  END IF;

  IF NOT app_core.is_workspace_member(p_workspace_id) THEN
    RAISE EXCEPTION 'workspace_membership_required' USING ERRCODE = '42501';
  END IF;

  IF NOT (
    app_core.has_workspace_permission(p_workspace_id, 'can_resolve_quarantine')
    OR app_core.has_workspace_permission(p_workspace_id, 'can_manage_workspace_logs')
  ) THEN
    RAISE EXCEPTION 'quarantine_resolution_forbidden' USING ERRCODE = '42501';
  END IF;

  -- Idempotency check
  v_request_hash := encode(
    extensions.digest(
      convert_to(
        jsonb_build_object(
          'workspace_id', p_workspace_id,
          'quarantine_id', p_quarantine_id,
          'decision', p_decision,
          'resolution_reason', v_trimmed_reason,
          'expected_version', p_expected_version
        )::text,
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  );

  -- Serialize concurrent in-flight resolution retries sharing the same idempotency key
  -- under PostgreSQL READ COMMITTED. Released automatically on COMMIT or ROLLBACK.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_workspace_id::text || ':' || v_actor_uid::text || ':' || p_resolution_idempotency_key::text,
      0
    )
  );

  SELECT *
  INTO v_existing_idem
  FROM app_core.idempotency_keys ik
  WHERE ik.workspace_id = p_workspace_id
    AND ik.actor_user_id = v_actor_uid
    AND ik.idempotency_key = p_resolution_idempotency_key;

  IF FOUND THEN
    IF v_existing_idem.request_hash <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency_payload_mismatch' USING ERRCODE = '22023';
    END IF;

    RETURN jsonb_build_object(
      'status', 'deduplicated',
      'idempotency_key', p_resolution_idempotency_key,
      'original_response', v_existing_idem.response_snapshot
    );
  END IF;

  -- IMPORTANT: Use a normal SELECT (never SELECT ... FOR UPDATE) so restrictive
  -- `quarantined_update` RLS (`status = 'pending_review'`) does not mask already-
  -- resolved rows as `not_found`. Atomicity is enforced below via conditional
  -- `UPDATE ... WHERE status = 'pending_review' AND version = p_expected_version RETURNING *`.
  SELECT *
  INTO v_q_row
  FROM app_core.quarantined_log_submissions q
  WHERE q.workspace_id = p_workspace_id
    AND q.id = p_quarantine_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quarantined_submission_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_q_row.status <> 'pending_review' THEN
    RAISE EXCEPTION 'quarantined_submission_already_resolved'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_expected_version IS NULL OR v_q_row.version <> p_expected_version THEN
    RETURN jsonb_build_object(
      'status', 'conflict',
      'quarantine_id', v_q_row.id,
      'expected_version', p_expected_version,
      'server_version', v_q_row.version,
      'server_snapshot', to_jsonb(v_q_row)
    );
  END IF;

  PERFORM set_config('app.idempotency_key', p_resolution_idempotency_key::text, true);
  PERFORM set_config('app.audit_reason', v_trimmed_reason, true);
  PERFORM set_config(
    'app.audit_metadata',
    jsonb_build_object(
      'quarantine_id', v_q_row.id,
      'decision', p_decision,
      'source_idempotency_key', v_q_row.source_idempotency_key,
      'original_server_received_at', v_q_row.server_received_at,
      'original_client_recorded_at', v_q_row.client_recorded_at
    )::text,
    true
  );

  IF p_decision = 'approve' THEN
    -- Determine canonical server target for materialized log
    IF v_q_row.work_assignment_id IS NOT NULL THEN
      SELECT *
      INTO v_assign_row
      FROM app_core.work_assignments wa
      WHERE wa.workspace_id = p_workspace_id
        AND wa.id = v_q_row.work_assignment_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'work_assignment_not_found' USING ERRCODE = '23503';
      END IF;

      -- Require mandatory target revision effective at original server_received_at;
      -- raise an integrity error if absent (never silently fall back).
      SELECT h.target_quantity
      INTO v_canonical_target
      FROM app_core.work_assignment_target_history h
      WHERE h.workspace_id = p_workspace_id
        AND h.work_assignment_id = v_q_row.work_assignment_id
        AND h.effective_from <= v_q_row.server_received_at
      ORDER BY h.effective_from DESC, h.revision_no DESC, h.history_seq DESC
      LIMIT 1;

      IF v_canonical_target IS NULL THEN
        RAISE EXCEPTION 'missing_assignment_target_history'
          USING ERRCODE = 'P0001',
                DETAIL = format(
                  'Assignment %s lacks mandatory target history on or before %s',
                  v_q_row.work_assignment_id, v_q_row.server_received_at
                );
      END IF;
    ELSE
      v_canonical_target := COALESCE(v_q_row.manual_target_quantity, 0);
    END IF;

    -- Materialize exactly ONE daily_performance_logs row (protected by uq_dpl_quarantined_submission)
    BEGIN
      INSERT INTO app_core.daily_performance_logs (
        workspace_id,
        staff_profile_id,
        work_assignment_id,
        category_id,
        quality_option_id,
        recorded_by_profile_id,
        quarantined_submission_id,
        log_date,
        assigned_target_quantity,
        client_observed_target_quantity,
        completed_quantity,
        work_duration_minutes,
        blocker_exception_notes,
        client_recorded_at,
        server_received_at
      ) VALUES (
        v_q_row.workspace_id,
        v_q_row.staff_profile_id,
        v_q_row.work_assignment_id,
        v_q_row.category_id,
        v_q_row.quality_option_id,
        v_q_row.submitted_by_profile_id,
        v_q_row.id,
        v_q_row.log_date,
        v_canonical_target,
        v_q_row.client_observed_target_quantity,
        v_q_row.completed_quantity,
        v_q_row.work_duration_minutes,
        v_q_row.blocker_exception_notes,
        v_q_row.client_recorded_at,
        v_q_row.server_received_at
      )
      RETURNING * INTO v_new_log_row;
    EXCEPTION
      WHEN unique_violation THEN
        RAISE EXCEPTION 'quarantined_submission_already_resolved'
          USING ERRCODE = 'P0001';
    END;

    -- Atomic conditional UPDATE ensures single-resolution under concurrency;
    -- if 0 rows match (e.g., concurrent reject won), raising rolls back the inserted log.
    UPDATE app_core.quarantined_log_submissions
    SET status                     = 'approved',
        resolved_by_profile_id     = v_actor_uid,
        resolved_at                = v_server_now,
        resolution_reason          = v_trimmed_reason,
        resolution_idempotency_key = p_resolution_idempotency_key,
        resulting_log_id           = v_new_log_row.id,
        version                    = version + 1,
        updated_at                 = v_server_now
    WHERE workspace_id = p_workspace_id
      AND id = p_quarantine_id
      AND status = 'pending_review'
      AND version = p_expected_version
    RETURNING * INTO v_q_row;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'quarantined_submission_already_resolved'
        USING ERRCODE = 'P0001';
    END IF;

    v_response := jsonb_build_object(
      'status', 'committed',
      'decision', 'approve',
      'quarantine_record', to_jsonb(v_q_row),
      'resulting_log', to_jsonb(v_new_log_row)
    );
  ELSE
    -- Rejected submissions remain permanently stored for audit & history
    UPDATE app_core.quarantined_log_submissions
    SET status                     = 'rejected',
        resolved_by_profile_id     = v_actor_uid,
        resolved_at                = v_server_now,
        resolution_reason          = v_trimmed_reason,
        resolution_idempotency_key = p_resolution_idempotency_key,
        resulting_log_id           = NULL,
        version                    = version + 1,
        updated_at                 = v_server_now
    WHERE workspace_id = p_workspace_id
      AND id = p_quarantine_id
      AND status = 'pending_review'
      AND version = p_expected_version
    RETURNING * INTO v_q_row;

    IF NOT FOUND THEN
      SELECT *
      INTO v_q_row
      FROM app_core.quarantined_log_submissions q
      WHERE q.workspace_id = p_workspace_id
        AND q.id = p_quarantine_id;

      IF FOUND AND v_q_row.status <> 'pending_review' THEN
        RAISE EXCEPTION 'quarantined_submission_already_resolved'
          USING ERRCODE = 'P0001';
      ELSIF FOUND AND v_q_row.version <> p_expected_version THEN
        RETURN jsonb_build_object(
          'status', 'conflict',
          'quarantine_id', v_q_row.id,
          'expected_version', p_expected_version,
          'server_version', v_q_row.version,
          'server_snapshot', to_jsonb(v_q_row)
        );
      ELSE
        RAISE EXCEPTION 'quarantined_submission_already_resolved'
          USING ERRCODE = 'P0001';
      END IF;
    END IF;

    v_response := jsonb_build_object(
      'status', 'committed',
      'decision', 'reject',
      'quarantine_record', to_jsonb(v_q_row),
      'resulting_log', NULL
    );
  END IF;

  INSERT INTO app_core.idempotency_keys (
    workspace_id,
    actor_user_id,
    idempotency_key,
    operation_type,
    entity_type,
    entity_id,
    request_hash,
    response_snapshot
  ) VALUES (
    p_workspace_id,
    v_actor_uid,
    p_resolution_idempotency_key,
    'resolve_quarantine',
    'quarantined_log_submissions',
    v_q_row.id,
    v_request_hash,
    v_response
  );

  RETURN v_response;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_quarantined_submission(uuid, uuid, text, text, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_quarantined_submission(uuid, uuid, text, text, uuid, integer) TO authenticated;

-- ----------------------------------------------------------------------------
-- 6. public.get_performance_report (SECURITY INVOKER)
--    Approved Decision #1: Scheduled + Logged Accountability
--      - Includes non-cancelled assignments scheduled in [p_start_date, p_end_date]
--        even when they have zero logs.
--      - Includes assignments with >= 1 log in [p_start_date, p_end_date] even if
--        cancelled later.
--      - Excludes cancelled assignments with zero logs.
--      - Excludes assignments created after `period_end_ts`.
--      - Deduplicates strictly by `work_assignment_id` (NEVER `SUM(DISTINCT ...)`).
--      - Raises `missing_assignment_target_history` if any qualifying assignment
--        lacks a mandatory target history revision <= `period_end_ts` (NO fallback).
--      - Returns NULL for BOTH `combined_target_total` and `completion_percentage`
--        when total target is 0.
--      - Keeps `latest_log_target_snapshot`, `period_effective_target`, and
--        `current_assignment_target` strictly distinct.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_performance_report(
  p_workspace_id     uuid,
  p_start_date       date,
  p_end_date         date,
  p_staff_profile_id uuid DEFAULT NULL,
  p_department_id    uuid DEFAULT NULL,
  p_category_id      uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_ws_tz                      text;
  v_period_end_ts              timestamptz;
  v_missing_status_assign_id   uuid;
  v_missing_assignment_id      uuid;
  v_in_period_assignments_cnt  integer := 0;
  v_logged_assignments_cnt     integer := 0;
  v_unlogged_assignments_cnt   integer := 0;
  v_assignment_target_total    numeric := 0;
  v_adhoc_target_total         numeric := 0;
  v_raw_combined_target        numeric := 0;
  v_combined_target_total      numeric := NULL;
  v_total_completed_qty        numeric := 0;
  v_total_logs_cnt             integer := 0;
  v_adhoc_logs_cnt             integer := 0;
  v_total_duration_minutes     bigint  := NULL;
  v_duration_logged_cnt        integer := 0;
  v_duration_missing_cnt       integer := 0;
  v_exception_flagged_cnt      integer := 0;
  v_completion_percentage      numeric := NULL;
  v_assignments_json           jsonb   := '[]'::jsonb;
  v_quality_breakdown_json     jsonb   := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'authentication_required' USING ERRCODE = '42501';
  END IF;

  IF p_workspace_id IS NULL OR p_start_date IS NULL OR p_end_date IS NULL THEN
    RAISE EXCEPTION 'missing_report_parameters' USING ERRCODE = '22023';
  END IF;

  IF p_start_date > p_end_date THEN
    RAISE EXCEPTION 'invalid_report_date_range' USING ERRCODE = '22023';
  END IF;

  IF NOT app_core.is_workspace_member(p_workspace_id) THEN
    RAISE EXCEPTION 'workspace_membership_required' USING ERRCODE = '42501';
  END IF;

  SELECT w.timezone
  INTO v_ws_tz
  FROM app_core.workspaces w
  WHERE w.id = p_workspace_id
    AND w.deleted_at IS NULL;

  IF v_ws_tz IS NULL THEN
    RAISE EXCEPTION 'workspace_not_found' USING ERRCODE = '23503';
  END IF;

  -- Exact workspace-local upper bound timestamp for the reporting period
  v_period_end_ts := ((p_end_date + 1)::timestamp AT TIME ZONE v_ws_tz) - interval '1 microsecond';

  -- Integrity check 1: EVERY in-scope assignment (scheduled active/unarchived as of
  -- period_end_ts, OR having >= 1 log in period even if later archived/cancelled)
  -- MUST have a mandatory status history revision <= period_end_ts.
  WITH candidate_assignments AS (
    SELECT a.id
    FROM app_core.work_assignments a
    WHERE a.workspace_id = p_workspace_id
      AND a.created_at <= v_period_end_ts
      AND (p_staff_profile_id IS NULL OR a.assigned_staff_id = p_staff_profile_id)
      AND (p_department_id IS NULL OR a.department_id = p_department_id)
      AND (p_category_id IS NULL OR a.category_id = p_category_id)
      AND (
        (
          (a.deleted_at IS NULL OR a.deleted_at > v_period_end_ts)
          AND a.scheduled_date BETWEEN p_start_date AND p_end_date
        )
        OR EXISTS (
          SELECT 1
          FROM app_core.daily_performance_logs l
          WHERE l.workspace_id = p_workspace_id
            AND l.deleted_at IS NULL
            AND l.work_assignment_id = a.id
            AND l.log_date BETWEEN p_start_date AND p_end_date
            AND (p_staff_profile_id IS NULL OR l.staff_profile_id = p_staff_profile_id)
            AND (p_category_id IS NULL OR l.category_id = p_category_id)
        )
      )
  )
  SELECT ca.id
  INTO v_missing_status_assign_id
  FROM candidate_assignments ca
  WHERE NOT EXISTS (
    SELECT 1
    FROM app_core.work_assignment_status_history sh
    WHERE sh.workspace_id = p_workspace_id
      AND sh.work_assignment_id = ca.id
      AND sh.effective_from <= v_period_end_ts
  )
  LIMIT 1;

  IF v_missing_status_assign_id IS NOT NULL THEN
    RAISE EXCEPTION 'missing_assignment_status_history'
      USING ERRCODE = 'P0001',
            DETAIL = format(
              'Assignment %s lacks mandatory status history on or before %s',
              v_missing_status_assign_id, v_period_end_ts
            );
  END IF;

  -- Integrity check 2: EVERY qualifying assignment (evaluated using historical
  -- status & soft-delete state as of period_end_ts, plus all logged assignments)
  -- MUST have a mandatory target history row <= period_end_ts (NO silent fallback).
  WITH qualifying_assignments AS (
    SELECT a.id
    FROM app_core.work_assignments a
    JOIN LATERAL (
      SELECT sh.assignment_status
      FROM app_core.work_assignment_status_history sh
      WHERE sh.workspace_id = a.workspace_id
        AND sh.work_assignment_id = a.id
        AND sh.effective_from <= v_period_end_ts
      ORDER BY sh.effective_from DESC, sh.revision_no DESC, sh.history_seq DESC
      LIMIT 1
    ) st_hist ON true
    WHERE a.workspace_id = p_workspace_id
      AND a.created_at <= v_period_end_ts
      AND (p_staff_profile_id IS NULL OR a.assigned_staff_id = p_staff_profile_id)
      AND (p_department_id IS NULL OR a.department_id = p_department_id)
      AND (p_category_id IS NULL OR a.category_id = p_category_id)
      AND (
        (
          (a.deleted_at IS NULL OR a.deleted_at > v_period_end_ts)
          AND st_hist.assignment_status <> 'cancelled'
          AND a.scheduled_date BETWEEN p_start_date AND p_end_date
        )
        OR EXISTS (
          SELECT 1
          FROM app_core.daily_performance_logs l
          WHERE l.workspace_id = p_workspace_id
            AND l.deleted_at IS NULL
            AND l.work_assignment_id = a.id
            AND l.log_date BETWEEN p_start_date AND p_end_date
            AND (p_staff_profile_id IS NULL OR l.staff_profile_id = p_staff_profile_id)
            AND (p_category_id IS NULL OR l.category_id = p_category_id)
        )
      )
  )
  SELECT qa.id
  INTO v_missing_assignment_id
  FROM qualifying_assignments qa
  WHERE NOT EXISTS (
    SELECT 1
    FROM app_core.work_assignment_target_history h
    WHERE h.workspace_id = p_workspace_id
      AND h.work_assignment_id = qa.id
      AND h.effective_from <= v_period_end_ts
  )
  LIMIT 1;

  IF v_missing_assignment_id IS NOT NULL THEN
    RAISE EXCEPTION 'missing_assignment_target_history'
      USING ERRCODE = 'P0001',
            DETAIL = format(
              'Assignment %s lacks mandatory target history on or before %s',
              v_missing_assignment_id, v_period_end_ts
            );
  END IF;

  -- Aggregate assignment accountability (deduplicated strictly by work_assignment_id,
  -- using historical status and historical soft-delete lifecycle as of period_end_ts)
  WITH period_logs AS (
    SELECT l.*
    FROM app_core.daily_performance_logs l
    JOIN app_core.staff_profiles sp
      ON sp.workspace_id = l.workspace_id
     AND sp.id = l.staff_profile_id
    LEFT JOIN app_core.work_assignments wa
      ON wa.workspace_id = l.workspace_id
     AND wa.id = l.work_assignment_id
    WHERE l.workspace_id = p_workspace_id
      AND l.deleted_at IS NULL
      AND l.log_date BETWEEN p_start_date AND p_end_date
      AND (p_staff_profile_id IS NULL OR l.staff_profile_id = p_staff_profile_id)
      AND (p_category_id IS NULL OR l.category_id = p_category_id)
      AND (
        p_department_id IS NULL
        OR COALESCE(wa.department_id, sp.department_id) = p_department_id
      )
  ),
  assignment_log_rollup AS (
    SELECT
      pl.work_assignment_id,
      COUNT(*)::integer AS period_logs_count,
      COALESCE(SUM(pl.completed_quantity), 0) AS period_completed_quantity,
      (
        SELECT pl2.assigned_target_quantity
        FROM period_logs pl2
        WHERE pl2.work_assignment_id = pl.work_assignment_id
        ORDER BY pl2.log_date DESC, pl2.entry_seq DESC
        LIMIT 1
      ) AS latest_log_target_snapshot
    FROM period_logs pl
    WHERE pl.work_assignment_id IS NOT NULL
    GROUP BY pl.work_assignment_id
  ),
  qualifying_assignments AS (
    SELECT
      a.id AS work_assignment_id,
      CASE
        WHEN a.deleted_at IS NOT NULL THEN a.title || ' (Archived)'
        ELSE a.title
      END AS title,
      (a.deleted_at IS NOT NULL) AS is_archived,
      a.assignment_status,
      st_hist.assignment_status AS period_effective_status,
      a.scheduled_date,
      a.due_date,
      a.assigned_staff_id,
      a.department_id,
      a.category_id,
      a.target_quantity AS current_assignment_target,
      hist.target_quantity AS period_effective_target,
      hist.revision_no AS period_effective_revision_no,
      COALESCE(alr.period_logs_count, 0) AS period_logs_count,
      COALESCE(alr.period_completed_quantity, 0) AS period_completed_quantity,
      alr.latest_log_target_snapshot,
      CASE
        WHEN sp.deleted_at IS NOT NULL THEN sp.display_name || ' (Archived)'
        ELSE sp.display_name
      END AS staff_display_name,
      CASE
        WHEN d.deleted_at IS NOT NULL THEN d.name || ' (Archived)'
        ELSE d.name
      END AS department_name,
      CASE
        WHEN oc.deleted_at IS NOT NULL THEN oc.name || ' (Archived)'
        ELSE oc.name
      END AS category_name,
      oc.unit_label
    FROM app_core.work_assignments a
    JOIN app_core.staff_profiles sp
      ON sp.workspace_id = a.workspace_id AND sp.id = a.assigned_staff_id
    JOIN app_core.departments d
      ON d.workspace_id = a.workspace_id AND d.id = a.department_id
    JOIN app_core.operation_categories oc
      ON oc.workspace_id = a.workspace_id AND oc.id = a.category_id
    LEFT JOIN assignment_log_rollup alr
      ON alr.work_assignment_id = a.id
    JOIN LATERAL (
      SELECT sh.assignment_status
      FROM app_core.work_assignment_status_history sh
      WHERE sh.workspace_id = a.workspace_id
        AND sh.work_assignment_id = a.id
        AND sh.effective_from <= v_period_end_ts
      ORDER BY sh.effective_from DESC, sh.revision_no DESC, sh.history_seq DESC
      LIMIT 1
    ) st_hist ON true
    JOIN LATERAL (
      SELECT h.target_quantity, h.revision_no
      FROM app_core.work_assignment_target_history h
      WHERE h.workspace_id = a.workspace_id
        AND h.work_assignment_id = a.id
        AND h.effective_from <= v_period_end_ts
      ORDER BY h.effective_from DESC, h.revision_no DESC, h.history_seq DESC
      LIMIT 1
    ) hist ON true
    WHERE a.workspace_id = p_workspace_id
      AND a.created_at <= v_period_end_ts
      AND (p_staff_profile_id IS NULL OR a.assigned_staff_id = p_staff_profile_id)
      AND (p_department_id IS NULL OR a.department_id = p_department_id)
      AND (p_category_id IS NULL OR a.category_id = p_category_id)
      AND (
        (
          (a.deleted_at IS NULL OR a.deleted_at > v_period_end_ts)
          AND st_hist.assignment_status <> 'cancelled'
          AND a.scheduled_date BETWEEN p_start_date AND p_end_date
        )
        OR COALESCE(alr.period_logs_count, 0) > 0
      )
  )
  SELECT
    COUNT(*)::integer,
    COUNT(*) FILTER (WHERE period_logs_count > 0)::integer,
    COUNT(*) FILTER (WHERE period_logs_count = 0)::integer,
    COALESCE(SUM(period_effective_target), 0),
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'work_assignment_id', work_assignment_id,
          'title', title,
          'is_archived', is_archived,
          'assignment_status', assignment_status,
          'period_effective_status', period_effective_status,
          'scheduled_date', scheduled_date,
          'due_date', due_date,
          'staff_profile_id', assigned_staff_id,
          'staff_display_name', staff_display_name,
          'department_id', department_id,
          'department_name', department_name,
          'category_id', category_id,
          'category_name', category_name,
          'unit_label', unit_label,
          'period_effective_target', period_effective_target,
          'period_effective_revision_no', period_effective_revision_no,
          'current_assignment_target', current_assignment_target,
          'latest_log_target_snapshot', latest_log_target_snapshot,
          'period_completed_quantity', period_completed_quantity,
          'period_logs_count', period_logs_count,
          'period_completion_percentage',
            CASE
              WHEN period_effective_target > 0
                THEN ROUND((period_completed_quantity / period_effective_target) * 100.0, 2)
              ELSE NULL
            END
        )
        ORDER BY scheduled_date DESC, title ASC, work_assignment_id ASC
      ),
      '[]'::jsonb
    )
  INTO
    v_in_period_assignments_cnt,
    v_logged_assignments_cnt,
    v_unlogged_assignments_cnt,
    v_assignment_target_total,
    v_assignments_json
  FROM qualifying_assignments;

  -- Aggregate period log facts (completed quantity, optional duration, ad-hoc targets, exceptions)
  WITH period_logs AS (
    SELECT l.*
    FROM app_core.daily_performance_logs l
    JOIN app_core.staff_profiles sp
      ON sp.workspace_id = l.workspace_id
     AND sp.id = l.staff_profile_id
    LEFT JOIN app_core.work_assignments wa
      ON wa.workspace_id = l.workspace_id
     AND wa.id = l.work_assignment_id
    WHERE l.workspace_id = p_workspace_id
      AND l.deleted_at IS NULL
      AND l.log_date BETWEEN p_start_date AND p_end_date
      AND (p_staff_profile_id IS NULL OR l.staff_profile_id = p_staff_profile_id)
      AND (p_category_id IS NULL OR l.category_id = p_category_id)
      AND (
        p_department_id IS NULL
        OR COALESCE(wa.department_id, sp.department_id) = p_department_id
      )
  )
  SELECT
    COUNT(*)::integer,
    COUNT(*) FILTER (WHERE pl.work_assignment_id IS NULL)::integer,
    COALESCE(SUM(pl.assigned_target_quantity) FILTER (WHERE pl.work_assignment_id IS NULL), 0),
    COALESCE(SUM(pl.completed_quantity), 0),
    SUM(pl.work_duration_minutes)::bigint,
    COUNT(*) FILTER (WHERE pl.work_duration_minutes IS NOT NULL)::integer,
    COUNT(*) FILTER (WHERE pl.work_duration_minutes IS NULL)::integer,
    COUNT(*) FILTER (WHERE qo.is_exception_flag = true)::integer
  INTO
    v_total_logs_cnt,
    v_adhoc_logs_cnt,
    v_adhoc_target_total,
    v_total_completed_qty,
    v_total_duration_minutes,
    v_duration_logged_cnt,
    v_duration_missing_cnt,
    v_exception_flagged_cnt
  FROM period_logs pl
  JOIN app_core.quality_options qo
    ON qo.workspace_id = pl.workspace_id
   AND qo.id = pl.quality_option_id;

  -- Configurable quality option breakdown (no hardcoded codes; preserves archived labels)
  WITH period_logs AS (
    SELECT l.*
    FROM app_core.daily_performance_logs l
    JOIN app_core.staff_profiles sp
      ON sp.workspace_id = l.workspace_id
     AND sp.id = l.staff_profile_id
    LEFT JOIN app_core.work_assignments wa
      ON wa.workspace_id = l.workspace_id
     AND wa.id = l.work_assignment_id
    WHERE l.workspace_id = p_workspace_id
      AND l.deleted_at IS NULL
      AND l.log_date BETWEEN p_start_date AND p_end_date
      AND (p_staff_profile_id IS NULL OR l.staff_profile_id = p_staff_profile_id)
      AND (p_category_id IS NULL OR l.category_id = p_category_id)
      AND (
        p_department_id IS NULL
        OR COALESCE(wa.department_id, sp.department_id) = p_department_id
      )
  ),
  grouped_quality AS (
    SELECT
      qo.id AS quality_option_id,
      qo.code,
      CASE
        WHEN qo.deleted_at IS NOT NULL THEN qo.label || ' (Archived)'
        ELSE qo.label
      END AS label,
      qo.is_exception_flag,
      qo.sort_order,
      COUNT(*)::integer AS log_count
    FROM period_logs pl
    JOIN app_core.quality_options qo
      ON qo.workspace_id = pl.workspace_id
     AND qo.id = pl.quality_option_id
    GROUP BY qo.id, qo.code, qo.label, qo.deleted_at, qo.is_exception_flag, qo.sort_order
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'quality_option_id', quality_option_id,
        'code', code,
        'label', label,
        'is_exception_flag', is_exception_flag,
        'log_count', log_count
      )
      ORDER BY sort_order ASC, label ASC
    ),
    '[]'::jsonb
  )
  INTO v_quality_breakdown_json
  FROM grouped_quality;

  -- Neutral completion percentage strictly NULL when combined target is 0
  v_raw_combined_target := COALESCE(v_assignment_target_total, 0) + COALESCE(v_adhoc_target_total, 0);
  IF v_raw_combined_target > 0 THEN
    v_combined_target_total := v_raw_combined_target;
    v_completion_percentage := ROUND((v_total_completed_qty / v_raw_combined_target) * 100.0, 2);
  ELSE
    v_combined_target_total := NULL;
    v_completion_percentage := NULL;
  END IF;

  RETURN jsonb_build_object(
    'workspace_id', p_workspace_id,
    'workspace_timezone', v_ws_tz,
    'start_date', p_start_date,
    'end_date', p_end_date,
    'period_end_ts', v_period_end_ts,
    'in_period_assignments_count', v_in_period_assignments_cnt,
    'logged_assignments_count', v_logged_assignments_cnt,
    'unlogged_assignments_count', v_unlogged_assignments_cnt,
    'total_logs_count', v_total_logs_cnt,
    'adhoc_logs_count', v_adhoc_logs_cnt,
    'assignment_target_total', v_assignment_target_total,
    'adhoc_target_total', v_adhoc_target_total,
    'combined_target_total', v_combined_target_total,
    'total_completed_quantity', v_total_completed_qty,
    'completion_percentage', v_completion_percentage,
    'total_duration_minutes', v_total_duration_minutes,
    'duration_logged_count', v_duration_logged_cnt,
    'duration_missing_count', v_duration_missing_cnt,
    'exception_flagged_count', v_exception_flagged_cnt,
    'quality_breakdown', v_quality_breakdown_json,
    'assignments', v_assignments_json
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_performance_report(uuid, date, date, uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_performance_report(uuid, date, date, uuid, uuid, uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. public.get_current_assignment_progress (SECURITY INVOKER)
--    Live operational progress against current assignment target (strictly
--    distinct from historical `period_effective_target`).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_current_assignment_progress(
  p_workspace_id     uuid,
  p_staff_profile_id uuid DEFAULT NULL,
  p_department_id    uuid DEFAULT NULL
)
RETURNS TABLE (
  work_assignment_id        uuid,
  title                     text,
  assignment_status         text,
  scheduled_date            date,
  due_date                  date,
  assigned_staff_id         uuid,
  staff_display_name        text,
  department_id             uuid,
  department_name           text,
  category_id               uuid,
  category_name             text,
  unit_label                text,
  current_assignment_target numeric,
  cumulative_completed_qty  numeric,
  logs_count                integer,
  target_revision_count     integer,
  completion_percentage     numeric
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public, extensions
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'authentication_required' USING ERRCODE = '42501';
  END IF;

  IF NOT app_core.is_workspace_member(p_workspace_id) THEN
    RAISE EXCEPTION 'workspace_membership_required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    wa.id AS work_assignment_id,
    wa.title,
    wa.assignment_status,
    wa.scheduled_date,
    wa.due_date,
    wa.assigned_staff_id,
    CASE
      WHEN sp.deleted_at IS NOT NULL THEN sp.display_name || ' (Archived)'
      ELSE sp.display_name
    END AS staff_display_name,
    wa.department_id,
    CASE
      WHEN d.deleted_at IS NOT NULL THEN d.name || ' (Archived)'
      ELSE d.name
    END AS department_name,
    wa.category_id,
    CASE
      WHEN oc.deleted_at IS NOT NULL THEN oc.name || ' (Archived)'
      ELSE oc.name
    END AS category_name,
    oc.unit_label,
    wa.target_quantity AS current_assignment_target,
    COALESCE(logs.cumulative_completed_qty, 0) AS cumulative_completed_qty,
    COALESCE(logs.logs_count, 0)::integer AS logs_count,
    COALESCE(rev.revision_count, 0)::integer AS target_revision_count,
    CASE
      WHEN wa.target_quantity > 0
        THEN ROUND((COALESCE(logs.cumulative_completed_qty, 0) / wa.target_quantity) * 100.0, 2)
      ELSE NULL
    END AS completion_percentage
  FROM app_core.work_assignments wa
  JOIN app_core.staff_profiles sp
    ON sp.workspace_id = wa.workspace_id AND sp.id = wa.assigned_staff_id
  JOIN app_core.departments d
    ON d.workspace_id = wa.workspace_id AND d.id = wa.department_id
  JOIN app_core.operation_categories oc
    ON oc.workspace_id = wa.workspace_id AND oc.id = wa.category_id
  LEFT JOIN LATERAL (
    SELECT
      COALESCE(SUM(l.completed_quantity), 0) AS cumulative_completed_qty,
      COUNT(*)::integer AS logs_count
    FROM app_core.daily_performance_logs l
    WHERE l.workspace_id = wa.workspace_id
      AND l.work_assignment_id = wa.id
      AND l.deleted_at IS NULL
  ) logs ON true
  LEFT JOIN LATERAL (
    SELECT COUNT(*)::integer AS revision_count
    FROM app_core.work_assignment_target_history h
    WHERE h.workspace_id = wa.workspace_id
      AND h.work_assignment_id = wa.id
  ) rev ON true
  WHERE wa.workspace_id = p_workspace_id
    AND wa.deleted_at IS NULL
    AND (p_staff_profile_id IS NULL OR wa.assigned_staff_id = p_staff_profile_id)
    AND (p_department_id IS NULL OR wa.department_id = p_department_id)
  ORDER BY wa.scheduled_date DESC, wa.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_current_assignment_progress(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_current_assignment_progress(uuid, uuid, uuid) TO authenticated;
