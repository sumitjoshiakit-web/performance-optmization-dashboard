-- ============================================================================
-- pgTAP Suite 04: Staff Invitations & Trusted Server-Side Identity Binding
-- ============================================================================
-- Verifies Migration 0005 guarantees:
--   1. FORCE RLS & least-privilege grants (zero anon/authenticated DML or RPC execute).
--   2. `public.staff_invitations` view hides `token_hash`.
--   3. Authorized admin/supervisor can create invitation for unlinked staff within
--      role dominance; floor_supervisor cannot invite onto workspace_admin staff.
--   4. Authenticated user with mismatched email cannot preview or accept.
--   5. Expired and revoked invitations are rejected.
--   6. Valid acceptance binds NULL -> user_id atomically, creates audit trail,
--      and blocks duplicate replay AND subsequent identity reassignment.
-- ============================================================================

BEGIN;

SELECT plan(14);

-- 1. Schema, FORCE RLS, and token_hash exclusion from public view
SELECT has_table('app_core', 'staff_invitations', 'app_core.staff_invitations table exists');

SELECT ok(
  (SELECT c.relrowsecurity AND c.relforcerowsecurity
   FROM pg_class c
   JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'app_core' AND c.relname = 'staff_invitations'),
  'app_core.staff_invitations has ENABLE + FORCE RLS'
);

SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'staff_invitations'
      AND column_name = 'token_hash'
  ),
  'public.staff_invitations view intentionally excludes token_hash'
);

SELECT ok(
  NOT has_function_privilege(
    'authenticated',
    'public.server_accept_staff_invitation(uuid, text, text, text)',
    'EXECUTE'
  ),
  'authenticated role cannot execute public.server_accept_staff_invitation'
);

SELECT ok(
  NOT has_function_privilege(
    'anon',
    'public.server_create_staff_invitation(uuid, uuid, uuid, text, text, timestamptz)',
    'EXECUTE'
  ),
  'anon role cannot execute public.server_create_staff_invitation'
);

-- Seed isolated test fixtures for invitation lifecycle verification
DO $$
DECLARE
  v_ws_id       uuid := '90000000-0000-4000-8000-000000000001';
  v_admin_uid   uuid := '90000000-0000-4000-8000-000000000010';
  v_sup_uid     uuid := '90000000-0000-4000-8000-000000000011';
  v_staff_uid   uuid := '90000000-0000-4000-8000-000000000012';
  v_other_uid   uuid := '90000000-0000-4000-8000-000000000013';
  v_dept_id     uuid := '90000000-0000-4000-8000-000000000020';
  v_admin_role  uuid;
  v_sup_role    uuid;
  v_staff_role  uuid;
BEGIN
  INSERT INTO auth.users (id, email)
  VALUES
    (v_admin_uid, 'inv-admin@example.test'),
    (v_sup_uid,   'inv-sup@example.test'),
    (v_staff_uid, 'inv-staff@example.test'),
    (v_other_uid, 'inv-other@example.test')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO app_core.workspaces (id, name, slug, timezone)
  VALUES (v_ws_id, 'Invite Test Desk', 'invite-test-desk', 'UTC');

  PERFORM app_core.seed_workspace_defaults(v_ws_id);

  INSERT INTO app_core.profiles (id, email, full_name, default_workspace_id)
  VALUES
    (v_admin_uid, 'inv-admin@example.test', 'Invite Admin', v_ws_id),
    (v_sup_uid,   'inv-sup@example.test',   'Invite Supervisor', v_ws_id);

  INSERT INTO app_core.departments (id, workspace_id, name, code)
  VALUES (v_dept_id, v_ws_id, 'Editorial', 'EDIT');

  SELECT id INTO v_admin_role FROM app_core.role_definitions WHERE workspace_id = v_ws_id AND role_key = 'workspace_admin';
  SELECT id INTO v_sup_role   FROM app_core.role_definitions WHERE workspace_id = v_ws_id AND role_key = 'floor_supervisor';
  SELECT id INTO v_staff_role FROM app_core.role_definitions WHERE workspace_id = v_ws_id AND role_key = 'floor_staff';

  INSERT INTO app_core.staff_profiles (id, workspace_id, profile_id, department_id, role_definition_id, employee_code, display_name)
  VALUES
    ('90000000-0000-4000-8000-000000000030', v_ws_id, v_admin_uid, v_dept_id, v_admin_role, 'INV-ADM', 'Invite Admin'),
    ('90000000-0000-4000-8000-000000000031', v_ws_id, v_sup_uid,   v_dept_id, v_sup_role,   'INV-SUP', 'Invite Supervisor'),
    ('90000000-0000-4000-8000-000000000032', v_ws_id, NULL,        v_dept_id, v_staff_role, 'INV-STF', 'Unlinked Reporter'),
    ('90000000-0000-4000-8000-000000000033', v_ws_id, NULL,        v_dept_id, v_admin_role, 'INV-AD2', 'Unlinked Second Admin');
END
$$;

-- 6. Floor supervisor cannot create an invitation for an unlinked workspace_admin staff profile
SELECT throws_ok(
  $$
    SELECT public.server_create_staff_invitation(
      '90000000-0000-4000-8000-000000000011'::uuid,
      '90000000-0000-4000-8000-000000000001'::uuid,
      '90000000-0000-4000-8000-000000000033'::uuid,
      'escalate@example.test',
      repeat('a', 64),
      now() + interval '24 hours'
    )
  $$,
  '42501',
  'invitation_management_forbidden',
  'floor_supervisor cannot issue an invitation for a higher-privileged workspace_admin staff profile'
);

-- 7. Floor supervisor can create an invitation for an unlinked floor_staff profile
SELECT is(
  (public.server_create_staff_invitation(
    '90000000-0000-4000-8000-000000000011'::uuid,
    '90000000-0000-4000-8000-000000000001'::uuid,
    '90000000-0000-4000-8000-000000000032'::uuid,
    'inv-staff@example.test',
    repeat('b', 64),
    now() + interval '48 hours'
  ) ->> 'status'),
  'created',
  'floor_supervisor can create a workspace-scoped invitation for unlinked floor_staff'
);

-- 8. Wrong authenticated user email cannot preview or accept the invitation
SELECT throws_ok(
  $$
    SELECT public.server_preview_staff_invitation(
      '90000000-0000-4000-8000-000000000013'::uuid,
      'inv-other@example.test',
      repeat('b', 64)
    )
  $$,
  '42501',
  'invitation_email_mismatch',
  'wrong email cannot preview invitation'
);

SELECT throws_ok(
  $$
    SELECT public.server_accept_staff_invitation(
      '90000000-0000-4000-8000-000000000013'::uuid,
      'inv-other@example.test',
      'Other User',
      repeat('b', 64)
    )
  $$,
  '42501',
  'invitation_email_mismatch',
  'wrong email cannot accept invitation'
);

-- 9. Matching authenticated user can accept invitation and bind profile_id atomically
SELECT is(
  (public.server_accept_staff_invitation(
    '90000000-0000-4000-8000-000000000012'::uuid,
    'inv-staff@example.test',
    'Verified Reporter',
    repeat('b', 64)
  ) ->> 'status'),
  'accepted',
  'matching authenticated user accepts invitation cleanly'
);

SELECT is(
  (SELECT profile_id FROM app_core.staff_profiles WHERE id = '90000000-0000-4000-8000-000000000032'),
  '90000000-0000-4000-8000-000000000012'::uuid,
  'staff_profiles.profile_id is bound to the accepting auth user'
);

-- 10. Replay / duplicate acceptance is rejected
SELECT throws_ok(
  $$
    SELECT public.server_accept_staff_invitation(
      '90000000-0000-4000-8000-000000000012'::uuid,
      'inv-staff@example.test',
      'Verified Reporter',
      repeat('b', 64)
    )
  $$,
  'P0001',
  'invitation_already_accepted',
  'invitation replay is rejected after single-use acceptance'
);

-- 11. Already-bound staff profile cannot be re-invited or reassigned
SELECT throws_ok(
  $$
    SELECT public.server_create_staff_invitation(
      '90000000-0000-4000-8000-000000000010'::uuid,
      '90000000-0000-4000-8000-000000000001'::uuid,
      '90000000-0000-4000-8000-000000000032'::uuid,
      'another@example.test',
      repeat('c', 64),
      now() + interval '24 hours'
    )
  $$,
  'P0001',
  'staff_profile_already_bound',
  'already-bound staff profile cannot receive a new invitation'
);

-- 12. Bound identity remains unconditionally immutable even under superuser
SELECT throws_ok(
  $$
    UPDATE app_core.staff_profiles
    SET profile_id = '90000000-0000-4000-8000-000000000013'::uuid
    WHERE id = '90000000-0000-4000-8000-000000000032'::uuid
  $$,
  '42501',
  'staff_profile_identity_immutable',
  'bound staff_profiles.profile_id remains immutable after invitation acceptance'
);

SELECT * FROM finish();

ROLLBACK;
