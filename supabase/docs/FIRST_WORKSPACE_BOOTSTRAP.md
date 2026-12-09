# First Workspace & First Admin Bootstrap (CLI-Only)

This runbook explains how to initialize the first workspace and first workspace administrator after applying Phase 1 database migrations (`0001`–`0004`) to a local or hosted Supabase PostgreSQL instance.

## Security Guarantees

- **Public signup is disabled** (`enable_signup = false`, `enable_anonymous_sign_ins = false` in `supabase/config.toml`). Floor staff are onboarded strictly via supervisor invitation.
- **No hardcoded credentials, passwords, or secrets** exist anywhere in the repository or migration files.
- **`service_role` keys and direct database URLs must never be exposed in frontend code** or `VITE_*` environment variables.
- **`app_core.seed_workspace_defaults(uuid)` is revoked from `PUBLIC`, `anon`, and `authenticated`**, making it executable strictly from operator CLI/migration sessions.
- **All 14 `app_core` operational tables enforce `ENABLE` + `FORCE ROW LEVEL SECURITY`**, including append-only history tables (`work_assignment_target_history`, `work_assignment_status_history`, and `audit_events`).

## Migration Owner Requirement (`SUPERUSER` or `BYPASSRLS`)

Because every operational table in `app_core` uses `FORCE ROW LEVEL SECURITY`, PostgreSQL evaluates RLS policies even for table owners **unless** the executing role (or the owner of a `SECURITY DEFINER` function) holds `SUPERUSER` or `BYPASSRLS`.

- **Mandatory Preflight Check**: Migrations `0002`, `0003`, and `0004` each begin with a preflight validation block that inspects `pg_catalog.pg_roles` for `current_user`. If `current_user` does not hold `rolsuper OR rolbypassrls`, the migration aborts immediately with `42501 migration_owner_requires_bypassrls` before installing `FORCE RLS`-dependent `SECURITY DEFINER` triggers and membership helpers.
- **Standard Supabase Compatibility**: Standard Supabase migrations run as `postgres` (which holds `BYPASSRLS` in hosted Supabase and `SUPERUSER` in local Supabase CLI). If you deploy with a custom migration role, ensure that migration/function-owner role has `BYPASSRLS` (or `SUPERUSER`).
- **Strict Prohibition**: **NEVER** grant `BYPASSRLS` or `SUPERUSER` to `authenticated`, `anon`, or any PostgREST/application runtime role. All application RPCs in `public` run strictly as `SECURITY INVOKER` under the caller's live `authenticated` role.

## Prerequisites

1. A running local (`supabase start`) or target Supabase PostgreSQL 15+ instance.
2. A migration role holding `SUPERUSER` or `BYPASSRLS` (e.g., `postgres`).
3. Migrations `0001_schemas_and_core_tables.sql` through `0004_security_invoker_rpcs.sql` applied cleanly (`supabase db reset` locally or `supabase db push` on a target environment).
4. An initial administrator account created in `auth.users` using the Supabase Dashboard (**Authentication → Users → Add user / Invite user**) or the Supabase Auth Admin CLI/API, and that user's UUID (`auth.users.id`).

## Step 1: Run the CLI Bootstrap Template

Pass all operator-supplied values via `psql -v` variables (never commit filled-in secrets or personal emails to Git):

```bash
psql "$SUPABASE_DB_URL" \
  -v ON_ERROR_STOP=1 \
  -v workspace_name='Newsroom Floor Operations' \
  -v workspace_slug='newsroom-floor-ops' \
  -v workspace_timezone='America/New_York' \
  -v admin_auth_user_id='<REAL_AUTH_USERS_UUID>' \
  -v admin_email='<ADMIN_EMAIL>' \
  -v admin_full_name='<ADMIN_FULL_NAME>' \
  -v initial_department_name='Editorial Desk' \
  -v initial_department_code='EDIT' \
  -v admin_employee_code='ADMIN-001' \
  -f supabase/templates/bootstrap_first_workspace.sql
```

### What the Template Does Atomically

1. Validates that `admin_auth_user_id` is not the placeholder nil UUID and actually exists in `auth.users`.
2. Creates the initial row in `app_core.workspaces` (validated against `pg_catalog.pg_timezone_names`).
3. Calls `app_core.seed_workspace_defaults(workspace_id)` to idempotently seed:
   - Default `role_definitions`: `floor_staff`, `floor_supervisor`, `workspace_admin`.
   - Configurable Phase 1 `quality_options`: `standard` (`is_exception_flag = false`) and `exception_flagged` (`is_exception_flag = true`).
4. Creates the 1:1 `app_core.profiles` record linked to `auth.users(id)`.
5. Creates the initial department and links the administrator's `app_core.staff_profiles` membership with the `workspace_admin` role.

## Step 2: Verify Security Posture After Bootstrap

Run the database verification suites against your local Supabase PostgreSQL instance:

```bash
supabase test db
```

Or run the test files individually with `psql`:

```bash
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/01_schema_and_triggers.sql
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/02_rls_rest_and_rpc_security.sql
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/03_reporting_and_offline_sync.sql
```

## Ongoing Staff Onboarding (Phase 2+)

Once the first `workspace_admin` signs in, subsequent departments, operation categories, custom quality labels, and staff records are managed through authenticated `SECURITY INVOKER` RPCs—never via public self-registration.

### Identity Binding Contract (`staff_profiles.profile_id`)

- **Phase 1 Enforcement (Implemented)**:
  - Authenticated callers (`floor_supervisor` and `workspace_admin`) can only create **unlinked** staff records (`profile_id = NULL`). Supplying a non-NULL `profile_id` during `apply_outbox_mutation` creation is rejected (`42501 staff_profile_identity_binding_forbidden`), column-level `INSERT` and `UPDATE` grants on `app_core.staff_profiles` exclude `profile_id`, `staff_profiles_insert` RLS requires `profile_id IS NULL`, and `trg_enforce_staff_role_assignment_security` blocks non-trusted callers from writing `profile_id`.
  - Once bound (`OLD.profile_id IS NOT NULL`), `profile_id` is permanently immutable across all callers (`42501 staff_profile_identity_immutable`).
  - Within each workspace, `uq_staff_profiles_ws_profile_active` enforces at most one active `staff_profiles` membership per `profile_id` (`23505`), while preserving multi-workspace membership across distinct workspaces when explicitly invited.
  - Binding a `profile_id` onto an already soft-deleted `staff_profiles` row is rejected (`P0001 staff_profile_deleted_cannot_bind_identity`).
- **Phase 2 Required Implementation (Not Yet Implemented in Phase 1)**:
  - Implement a dedicated server-side Invitation & Onboarding Edge Function (executing with server-side `service_role` credentials strictly inside the Edge Function, never in client code) backed by a single-use, expiring, email-bound invitation token table.
  - Step 1 (Invite): Authenticated `floor_supervisor` / `workspace_admin` creates an unlinked `staff_profiles` row (`profile_id = NULL`) via `apply_outbox_mutation`, then invokes the server-side Invite Edge Function, which verifies workspace `can_manage_staff` + role dominance, creates an invitation token bound to `(workspace_id, staff_profile_id, invited_email)`, and dispatches the Supabase Auth invite email.
  - Step 2 (Accept / Bind): When the invited user authenticates and explicitly accepts the invitation, the server-side Accept Edge Function verifies the authenticated user's `auth.users.id` and verified email match the unexpired, unconsumed invitation token, upserts `app_core.profiles`, marks the invitation consumed, and performs the one-time `NULL -> auth.users.id` `UPDATE` on `app_core.staff_profiles` (`WHERE id = $staff_profile_id AND profile_id IS NULL AND deleted_at IS NULL`).
  - Existing users joining an additional workspace must follow the same explicit invitation-acceptance consent flow; no supervisor or admin may bind an arbitrary `auth.users` UUID without the user's verified acceptance.

