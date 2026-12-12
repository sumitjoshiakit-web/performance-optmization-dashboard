-- ============================================================================
-- Migration 0005: Workspace-Scoped Staff Invitations & Server-Side Onboarding
-- News Blog Floor Operations — Staff Performance Management System
-- ============================================================================
-- Additive migration preserving ALL Phase 1 (0001–0004) security invariants:
--   1. `app_core.staff_invitations` resides in private schema `app_core` with
--      ENABLE + FORCE ROW LEVEL SECURITY and immutable audit trigger.
--   2. Plaintext invitation tokens are NEVER stored in PostgreSQL; only 64-char
--      SHA-256 hex digests (`token_hash`) are persisted.
--   3. `authenticated` and `anon` have ZERO INSERT/UPDATE/DELETE grants on
--      `app_core.staff_invitations` and ZERO EXECUTE grants on `public.server_*`
--      invitation functions.
--   4. Only verified `service_role` Edge Functions (or superuser CLI sessions)
--      may execute `public.server_*_staff_invitation` functions.
--   5. Binding `staff_profiles.profile_id` transitions strictly `NULL -> user_id`
--      and continues to satisfy `trg_enforce_staff_role_assignment_security`.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Migration Preflight Validation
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
              'Role %s must hold SUPERUSER or BYPASSRLS before installing FORCE RLS-dependent SECURITY DEFINER functions.',
              current_user
            );
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- 1. app_core.staff_invitations table
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_core.staff_invitations (
  id                     uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id           uuid        NOT NULL REFERENCES app_core.workspaces(id) ON DELETE RESTRICT,
  staff_profile_id       uuid        NOT NULL,
  invited_email          text        NOT NULL CHECK (
    length(trim(invited_email)) BETWEEN 3 AND 320
    AND invited_email = lower(trim(invited_email))
  ),
  -- SHA-256 hex digest of single-use high-entropy invitation token (never plaintext).
  token_hash             text        NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  status                 text        NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
  expires_at             timestamptz NOT NULL,
  invited_by_profile_id  uuid        NOT NULL REFERENCES app_core.profiles(id) ON DELETE RESTRICT,
  accepted_by_profile_id uuid        NULL REFERENCES app_core.profiles(id) ON DELETE RESTRICT,
  accepted_at            timestamptz NULL,
  revoked_by_profile_id  uuid        NULL REFERENCES app_core.profiles(id) ON DELETE RESTRICT,
  revoked_at             timestamptz NULL,
  revoke_reason          text        NULL CHECK (
    revoke_reason IS NULL OR length(trim(revoke_reason)) BETWEEN 3 AND 500
  ),
  version                integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_staff_invitations_ws_id UNIQUE (workspace_id, id),
  CONSTRAINT fk_staff_invitations_staff_profile
    FOREIGN KEY (workspace_id, staff_profile_id)
    REFERENCES app_core.staff_profiles (workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT chk_staff_invitations_expiry CHECK (expires_at > created_at),
  CONSTRAINT chk_staff_invitations_status_consistency CHECK (
    (
      status = 'pending'
      AND accepted_by_profile_id IS NULL
      AND accepted_at IS NULL
      AND revoked_by_profile_id IS NULL
      AND revoked_at IS NULL
      AND revoke_reason IS NULL
    )
    OR (
      status = 'accepted'
      AND accepted_by_profile_id IS NOT NULL
      AND accepted_at IS NOT NULL
      AND revoked_by_profile_id IS NULL
      AND revoked_at IS NULL
    )
    OR (
      status = 'revoked'
      AND revoked_by_profile_id IS NOT NULL
      AND revoked_at IS NOT NULL
      AND revoke_reason IS NOT NULL
      AND accepted_by_profile_id IS NULL
      AND accepted_at IS NULL
    )
    OR (
      status = 'expired'
      AND accepted_by_profile_id IS NULL
      AND accepted_at IS NULL
      AND revoked_by_profile_id IS NULL
      AND revoked_at IS NULL
    )
  )
);

-- At most one active pending invitation per unlinked staff profile at any time.
CREATE UNIQUE INDEX IF NOT EXISTS uq_staff_invitations_one_pending_per_staff
  ON app_core.staff_invitations (workspace_id, staff_profile_id)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_staff_invitations_ws_status
  ON app_core.staff_invitations (workspace_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_staff_invitations_email_pending
  ON app_core.staff_invitations (invited_email, status)
  WHERE status = 'pending';

-- ----------------------------------------------------------------------------
-- 2. Immutable Audit Trigger on app_core.staff_invitations
-- ----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS audit_staff_invitations ON app_core.staff_invitations;
CREATE TRIGGER audit_staff_invitations
  AFTER INSERT OR UPDATE ON app_core.staff_invitations
  FOR EACH ROW EXECUTE FUNCTION app_core.trg_record_audit_event();

-- ----------------------------------------------------------------------------
-- 3. FORCE RLS, Least-Privilege Grants & Read-Only View (token_hash excluded)
-- ----------------------------------------------------------------------------
ALTER TABLE app_core.staff_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_core.staff_invitations FORCE  ROW LEVEL SECURITY;

REVOKE ALL ON app_core.staff_invitations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON app_core.staff_invitations TO authenticated;

DROP POLICY IF EXISTS staff_invitations_select ON app_core.staff_invitations;
CREATE POLICY staff_invitations_select ON app_core.staff_invitations
  FOR SELECT TO authenticated
  USING (
    app_core.is_workspace_member(workspace_id)
    AND (
      app_core.has_workspace_permission(workspace_id, 'can_manage_staff')
      OR app_core.has_workspace_permission(workspace_id, 'can_configure_workspace')
    )
  );

-- Read-only public view intentionally EXCLUDES `token_hash`.
CREATE OR REPLACE VIEW public.staff_invitations
  WITH (security_invoker = true) AS
  SELECT
    id,
    workspace_id,
    staff_profile_id,
    invited_email,
    status,
    expires_at,
    invited_by_profile_id,
    accepted_by_profile_id,
    accepted_at,
    revoked_by_profile_id,
    revoked_at,
    revoke_reason,
    version,
    created_at,
    updated_at
  FROM app_core.staff_invitations;

REVOKE ALL ON public.staff_invitations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.staff_invitations TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. Private Helper: Verify trusted server caller + actor permission/dominance
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_core.assert_trusted_invitation_server_caller()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
DECLARE
  v_caller_role           text := COALESCE(NULLIF(pg_catalog.current_setting('role', true), ''), 'none');
  v_effective_caller_role text;
  v_jwt_role              text;
  v_jwt_claims_raw        text;
  v_is_trusted            boolean := false;
BEGIN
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

  v_is_trusted :=
    auth.uid() IS NULL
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

  IF NOT v_is_trusted THEN
    RAISE EXCEPTION 'trusted_server_caller_required'
      USING ERRCODE = '42501',
            DETAIL = 'Staff invitation server functions may only be invoked by trusted Edge Functions (service_role) or superuser CLI.';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app_core.assert_trusted_invitation_server_caller() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION app_core.actor_can_manage_invitation_for_staff(
  p_actor_user_id    uuid,
  p_workspace_id     uuid,
  p_staff_profile_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
  SELECT CASE
    WHEN p_actor_user_id IS NULL OR p_workspace_id IS NULL OR p_staff_profile_id IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM app_core.staff_profiles actor_sp
      JOIN app_core.workspaces w
        ON w.id = actor_sp.workspace_id
      JOIN app_core.role_definitions actor_rd
        ON actor_rd.workspace_id = actor_sp.workspace_id
       AND actor_rd.id = actor_sp.role_definition_id
      JOIN app_core.staff_profiles target_sp
        ON target_sp.workspace_id = actor_sp.workspace_id
       AND target_sp.id = p_staff_profile_id
      JOIN app_core.role_definitions target_rd
        ON target_rd.workspace_id = target_sp.workspace_id
       AND target_rd.id = target_sp.role_definition_id
      WHERE actor_sp.workspace_id = p_workspace_id
        AND actor_sp.profile_id = p_actor_user_id
        AND actor_sp.employment_status = 'active'
        AND actor_sp.deleted_at IS NULL
        AND w.deleted_at IS NULL
        AND actor_rd.deleted_at IS NULL
        AND target_sp.deleted_at IS NULL
        AND target_rd.deleted_at IS NULL
        AND (
          COALESCE((actor_rd.permissions -> 'can_configure_workspace') = 'true'::jsonb, false)
          OR (
            COALESCE((actor_rd.permissions -> 'can_manage_staff') = 'true'::jsonb, false)
            AND NOT EXISTS (
              SELECT 1
              FROM jsonb_each(target_rd.permissions) AS kv(perm_key, perm_val)
              WHERE kv.perm_val = 'true'::jsonb
                AND NOT COALESCE((actor_rd.permissions -> kv.perm_key) = 'true'::jsonb, false)
            )
          )
        )
    )
  END;
$$;

REVOKE ALL ON FUNCTION app_core.actor_can_manage_invitation_for_staff(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 5. Service-Role-Only RPC: public.server_create_staff_invitation
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.server_create_staff_invitation(
  p_actor_user_id    uuid,
  p_workspace_id     uuid,
  p_staff_profile_id uuid,
  p_invited_email    text,
  p_token_hash       text,
  p_expires_at       timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
DECLARE
  v_norm_email text := lower(trim(COALESCE(p_invited_email, '')));
  v_staff_row  app_core.staff_profiles%ROWTYPE;
  v_inv_row    app_core.staff_invitations%ROWTYPE;
BEGIN
  PERFORM app_core.assert_trusted_invitation_server_caller();

  IF p_actor_user_id IS NULL OR p_workspace_id IS NULL OR p_staff_profile_id IS NULL THEN
    RAISE EXCEPTION 'missing_invitation_parameters' USING ERRCODE = '22023';
  END IF;

  IF length(v_norm_email) NOT BETWEEN 3 AND 320 OR position('@' IN v_norm_email) < 2 THEN
    RAISE EXCEPTION 'invalid_invitation_email' USING ERRCODE = '22023';
  END IF;

  IF p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid_invitation_token_hash' USING ERRCODE = '22023';
  END IF;

  IF p_expires_at IS NULL OR p_expires_at <= now() THEN
    RAISE EXCEPTION 'invalid_invitation_expiry' USING ERRCODE = '22023';
  END IF;

  IF NOT app_core.actor_can_manage_invitation_for_staff(
    p_actor_user_id, p_workspace_id, p_staff_profile_id
  ) THEN
    RAISE EXCEPTION 'invitation_management_forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO v_staff_row
  FROM app_core.staff_profiles sp
  WHERE sp.workspace_id = p_workspace_id
    AND sp.id = p_staff_profile_id
    AND sp.deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'staff_profile_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_staff_row.profile_id IS NOT NULL THEN
    RAISE EXCEPTION 'staff_profile_already_bound' USING ERRCODE = 'P0001';
  END IF;

  -- Prevent inviting an email that already holds an active staff profile in this workspace.
  IF EXISTS (
    SELECT 1
    FROM app_core.staff_profiles sp
    JOIN app_core.profiles p ON p.id = sp.profile_id
    WHERE sp.workspace_id = p_workspace_id
      AND sp.deleted_at IS NULL
      AND lower(p.email) = v_norm_email
  ) THEN
    RAISE EXCEPTION 'email_already_member_of_workspace' USING ERRCODE = 'P0001';
  END IF;

  -- Supersede any existing pending invitation for the same staff profile.
  PERFORM set_config('app.audit_reason', 'superseded_by_new_invitation', true);
  PERFORM set_config(
    'app.audit_metadata',
    jsonb_build_object(
      'initiated_by_user_id', p_actor_user_id,
      'staff_profile_id', p_staff_profile_id
    )::text,
    true
  );

  UPDATE app_core.staff_invitations
  SET status                = 'revoked',
      revoked_by_profile_id = p_actor_user_id,
      revoked_at            = now(),
      revoke_reason         = 'Superseded by a new invitation',
      version               = version + 1,
      updated_at            = now()
  WHERE workspace_id = p_workspace_id
    AND staff_profile_id = p_staff_profile_id
    AND status = 'pending';

  PERFORM set_config('app.audit_reason', 'staff_invitation_created', true);
  PERFORM set_config(
    'app.audit_metadata',
    jsonb_build_object(
      'initiated_by_user_id', p_actor_user_id,
      'staff_profile_id', p_staff_profile_id,
      'invited_email', v_norm_email
    )::text,
    true
  );

  INSERT INTO app_core.staff_invitations (
    workspace_id,
    staff_profile_id,
    invited_email,
    token_hash,
    status,
    expires_at,
    invited_by_profile_id
  ) VALUES (
    p_workspace_id,
    p_staff_profile_id,
    v_norm_email,
    p_token_hash,
    'pending',
    p_expires_at,
    p_actor_user_id
  )
  RETURNING * INTO v_inv_row;

  RETURN jsonb_build_object(
    'status', 'created',
    'invitation', jsonb_build_object(
      'id', v_inv_row.id,
      'workspace_id', v_inv_row.workspace_id,
      'staff_profile_id', v_inv_row.staff_profile_id,
      'invited_email', v_inv_row.invited_email,
      'status', v_inv_row.status,
      'expires_at', v_inv_row.expires_at,
      'invited_by_profile_id', v_inv_row.invited_by_profile_id,
      'version', v_inv_row.version,
      'created_at', v_inv_row.created_at
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Service-Role-Only RPC: public.server_revoke_staff_invitation
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.server_revoke_staff_invitation(
  p_actor_user_id uuid,
  p_workspace_id  uuid,
  p_invitation_id uuid,
  p_reason        text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
DECLARE
  v_trimmed_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_inv_row        app_core.staff_invitations%ROWTYPE;
BEGIN
  PERFORM app_core.assert_trusted_invitation_server_caller();

  IF v_trimmed_reason IS NULL OR length(v_trimmed_reason) < 3 THEN
    RAISE EXCEPTION 'revoke_reason_required' USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_inv_row
  FROM app_core.staff_invitations si
  WHERE si.workspace_id = p_workspace_id
    AND si.id = p_invitation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'invitation_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT app_core.actor_can_manage_invitation_for_staff(
    p_actor_user_id, p_workspace_id, v_inv_row.staff_profile_id
  ) THEN
    RAISE EXCEPTION 'invitation_management_forbidden' USING ERRCODE = '42501';
  END IF;

  IF v_inv_row.status <> 'pending' THEN
    RAISE EXCEPTION 'invitation_not_pending' USING ERRCODE = 'P0001';
  END IF;

  PERFORM set_config('app.audit_reason', v_trimmed_reason, true);
  PERFORM set_config(
    'app.audit_metadata',
    jsonb_build_object(
      'initiated_by_user_id', p_actor_user_id,
      'invitation_id', v_inv_row.id
    )::text,
    true
  );

  UPDATE app_core.staff_invitations
  SET status                = 'revoked',
      revoked_by_profile_id = p_actor_user_id,
      revoked_at            = now(),
      revoke_reason         = v_trimmed_reason,
      version               = version + 1,
      updated_at            = now()
  WHERE id = v_inv_row.id
  RETURNING * INTO v_inv_row;

  RETURN jsonb_build_object(
    'status', 'revoked',
    'invitation_id', v_inv_row.id,
    'version', v_inv_row.version
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Service-Role-Only RPC: public.server_preview_staff_invitation
--    Returns workspace/role details ONLY when the authenticated user's email
--    matches `invited_email` and the invitation is valid and unexpired.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.server_preview_staff_invitation(
  p_actor_user_id uuid,
  p_actor_email   text,
  p_token_hash    text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
DECLARE
  v_norm_email text := lower(trim(COALESCE(p_actor_email, '')));
  v_inv_row    app_core.staff_invitations%ROWTYPE;
  v_ws_name    text;
  v_ws_tz      text;
  v_staff_name text;
  v_emp_code   text;
  v_dept_name  text;
  v_role_name  text;
BEGIN
  PERFORM app_core.assert_trusted_invitation_server_caller();

  IF p_actor_user_id IS NULL OR length(v_norm_email) < 3 THEN
    RAISE EXCEPTION 'authentication_required' USING ERRCODE = '42501';
  END IF;

  IF p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invitation_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT *
  INTO v_inv_row
  FROM app_core.staff_invitations si
  WHERE si.token_hash = p_token_hash;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'invitation_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_inv_row.status = 'accepted' THEN
    RAISE EXCEPTION 'invitation_already_accepted' USING ERRCODE = 'P0001';
  ELSIF v_inv_row.status = 'revoked' THEN
    RAISE EXCEPTION 'invitation_revoked' USING ERRCODE = 'P0001';
  ELSIF v_inv_row.status = 'expired' OR v_inv_row.expires_at <= now() THEN
    RAISE EXCEPTION 'invitation_expired' USING ERRCODE = 'P0001';
  END IF;

  IF v_inv_row.invited_email <> v_norm_email THEN
    RAISE EXCEPTION 'invitation_email_mismatch' USING ERRCODE = '42501';
  END IF;

  SELECT w.name, w.timezone, sp.display_name, sp.employee_code, d.name, rd.display_name
  INTO v_ws_name, v_ws_tz, v_staff_name, v_emp_code, v_dept_name, v_role_name
  FROM app_core.staff_profiles sp
  JOIN app_core.workspaces w
    ON w.id = sp.workspace_id AND w.deleted_at IS NULL
  JOIN app_core.departments d
    ON d.workspace_id = sp.workspace_id AND d.id = sp.department_id
  JOIN app_core.role_definitions rd
    ON rd.workspace_id = sp.workspace_id AND rd.id = sp.role_definition_id AND rd.deleted_at IS NULL
  WHERE sp.workspace_id = v_inv_row.workspace_id
    AND sp.id = v_inv_row.staff_profile_id
    AND sp.deleted_at IS NULL
    AND sp.profile_id IS NULL;

  IF v_ws_name IS NULL THEN
    RAISE EXCEPTION 'staff_profile_already_bound' USING ERRCODE = 'P0001';
  END IF;

  RETURN jsonb_build_object(
    'invitation_id', v_inv_row.id,
    'workspace_id', v_inv_row.workspace_id,
    'workspace_name', v_ws_name,
    'workspace_timezone', v_ws_tz,
    'staff_profile_id', v_inv_row.staff_profile_id,
    'staff_display_name', v_staff_name,
    'employee_code', v_emp_code,
    'department_name', v_dept_name,
    'role_display_name', v_role_name,
    'invited_email', v_inv_row.invited_email,
    'expires_at', v_inv_row.expires_at
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Service-Role-Only RPC: public.server_accept_staff_invitation
--    Atomically verifies token, single-use status, expiry, and email match,
--    upserts `app_core.profiles`, binds `staff_profiles.profile_id` (`NULL -> uid`),
--    and marks the invitation `accepted`.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.server_accept_staff_invitation(
  p_actor_user_id   uuid,
  p_actor_email     text,
  p_actor_full_name text,
  p_token_hash      text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
DECLARE
  v_norm_email text := lower(trim(COALESCE(p_actor_email, '')));
  v_inv_row    app_core.staff_invitations%ROWTYPE;
  v_staff_row  app_core.staff_profiles%ROWTYPE;
  v_ws_name    text;
  v_role_name  text;
  v_full_name  text;
BEGIN
  PERFORM app_core.assert_trusted_invitation_server_caller();

  IF p_actor_user_id IS NULL OR length(v_norm_email) < 3 THEN
    RAISE EXCEPTION 'authentication_required' USING ERRCODE = '42501';
  END IF;

  IF p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invitation_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_actor_user_id) THEN
    RAISE EXCEPTION 'auth_user_not_found' USING ERRCODE = '23503';
  END IF;

  -- Lock invitation row to prevent concurrent duplicate acceptance / replay races.
  SELECT *
  INTO v_inv_row
  FROM app_core.staff_invitations si
  WHERE si.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'invitation_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_inv_row.status = 'accepted' THEN
    RAISE EXCEPTION 'invitation_already_accepted' USING ERRCODE = 'P0001';
  ELSIF v_inv_row.status = 'revoked' THEN
    RAISE EXCEPTION 'invitation_revoked' USING ERRCODE = 'P0001';
  ELSIF v_inv_row.status = 'expired' OR v_inv_row.expires_at <= now() THEN
    RAISE EXCEPTION 'invitation_expired' USING ERRCODE = 'P0001';
  END IF;

  IF v_inv_row.invited_email <> v_norm_email THEN
    RAISE EXCEPTION 'invitation_email_mismatch' USING ERRCODE = '42501';
  END IF;

  -- Lock target staff_profiles row and verify unlinked + active workspace/role.
  SELECT *
  INTO v_staff_row
  FROM app_core.staff_profiles sp
  WHERE sp.workspace_id = v_inv_row.workspace_id
    AND sp.id = v_inv_row.staff_profile_id
  FOR UPDATE;

  IF NOT FOUND OR v_staff_row.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'staff_profile_deleted_cannot_bind_identity' USING ERRCODE = 'P0001';
  END IF;

  IF v_staff_row.profile_id IS NOT NULL THEN
    RAISE EXCEPTION 'staff_profile_already_bound' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM app_core.staff_profiles sp
    WHERE sp.workspace_id = v_inv_row.workspace_id
      AND sp.profile_id = p_actor_user_id
      AND sp.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'user_already_member_of_workspace' USING ERRCODE = 'P0001';
  END IF;

  SELECT w.name, rd.display_name
  INTO v_ws_name, v_role_name
  FROM app_core.workspaces w
  JOIN app_core.role_definitions rd
    ON rd.workspace_id = w.id
   AND rd.id = v_staff_row.role_definition_id
   AND rd.deleted_at IS NULL
  WHERE w.id = v_inv_row.workspace_id
    AND w.deleted_at IS NULL;

  IF v_ws_name IS NULL THEN
    RAISE EXCEPTION 'workspace_not_found' USING ERRCODE = '23503';
  END IF;

  v_full_name := COALESCE(
    NULLIF(trim(COALESCE(p_actor_full_name, '')), ''),
    v_staff_row.display_name
  );

  -- Ensure 1:1 app_core.profiles record exists before FK binding.
  INSERT INTO app_core.profiles (id, email, full_name, default_workspace_id)
  VALUES (p_actor_user_id, v_norm_email, v_full_name, v_inv_row.workspace_id)
  ON CONFLICT (id) DO UPDATE
    SET default_workspace_id = COALESCE(app_core.profiles.default_workspace_id, EXCLUDED.default_workspace_id),
        updated_at           = now();

  -- Bind NULL -> p_actor_user_id through trusted server path (enforces immutable trigger).
  PERFORM set_config('app.audit_reason', 'staff_invitation_accepted', true);
  PERFORM set_config(
    'app.audit_metadata',
    jsonb_build_object(
      'accepted_by_user_id', p_actor_user_id,
      'invitation_id', v_inv_row.id,
      'invited_email', v_norm_email
    )::text,
    true
  );

  UPDATE app_core.staff_profiles
  SET profile_id = p_actor_user_id,
      version    = version + 1,
      updated_at = now()
  WHERE workspace_id = v_inv_row.workspace_id
    AND id = v_staff_row.id
    AND profile_id IS NULL
    AND deleted_at IS NULL
  RETURNING * INTO v_staff_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'staff_profile_already_bound' USING ERRCODE = 'P0001';
  END IF;

  -- Mark invitation single-use consumed.
  UPDATE app_core.staff_invitations
  SET status                 = 'accepted',
      accepted_by_profile_id = p_actor_user_id,
      accepted_at            = now(),
      version                = version + 1,
      updated_at             = now()
  WHERE id = v_inv_row.id
    AND status = 'pending';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'invitation_already_accepted' USING ERRCODE = 'P0001';
  END IF;

  RETURN jsonb_build_object(
    'status', 'accepted',
    'invitation_id', v_inv_row.id,
    'workspace_id', v_inv_row.workspace_id,
    'workspace_name', v_ws_name,
    'staff_profile_id', v_staff_row.id,
    'role_display_name', v_role_name
  );
END;
$$;

-- Strictly revoke ALL public/anon/authenticated execute privileges; grant ONLY to service_role.
REVOKE ALL ON FUNCTION public.server_create_staff_invitation(uuid, uuid, uuid, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.server_revoke_staff_invitation(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.server_preview_staff_invitation(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.server_accept_staff_invitation(uuid, text, text, text) FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.server_create_staff_invitation(uuid, uuid, uuid, text, text, timestamptz) TO service_role;
    GRANT EXECUTE ON FUNCTION public.server_revoke_staff_invitation(uuid, uuid, uuid, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.server_preview_staff_invitation(uuid, text, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.server_accept_staff_invitation(uuid, text, text, text) TO service_role;
  END IF;
END
$$;
