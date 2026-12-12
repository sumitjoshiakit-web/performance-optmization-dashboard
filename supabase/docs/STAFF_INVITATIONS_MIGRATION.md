# Migration 0005 Specification: Staff Invitations & Trusted Server-Side Onboarding

## Why Migration 0005 Is Required

Phase 1 Migrations `0001`–`0004` intentionally enforce two strict security invariants:
1. Authenticated users (`floor_supervisor` and `workspace_admin`) can create `app_core.staff_profiles` records **only** with `profile_id = NULL` (`staff_profile_identity_binding_forbidden`).
2. Once `staff_profiles.profile_id` is bound (`NOT NULL`), it is unconditionally immutable (`staff_profile_identity_immutable`).

Because Phase 1 contains 14 tables and does not yet include an invitation ledger, a dedicated additive migration (`0005_staff_invitations.sql`) is required to support workspace-scoped, email-bound, expiring, single-use staff invitations without weakening any Phase 1 rule.

## Preserved Phase 1 Invariants

- Migrations `0001`–`0004` are **not modified**.
- `app_core.trg_enforce_staff_role_assignment_security` remains untouched.
- `anon` retains zero privileges on all tables, views, and functions.
- `authenticated` cannot directly `INSERT`, `UPDATE`, or `DELETE` `app_core.staff_invitations` or write `staff_profiles.profile_id`.
- Plaintext invitation tokens are **never stored** in PostgreSQL; only SHA-256 hex digests (`token_hash`) are persisted.

## New Database Objects in `0005_staff_invitations.sql`

1. **Table `app_core.staff_invitations`** (with `ENABLE` + `FORCE ROW LEVEL SECURITY` and `audit_staff_invitations` trigger):
   - Links `(workspace_id, staff_profile_id)` via composite FK to `app_core.staff_profiles`.
   - Enforces lowercase trimmed `invited_email`, 64-char SHA-256 `token_hash` uniqueness, `expires_at > created_at`, and strict status consistency across `pending`, `accepted`, `revoked`, and `expired`.
   - Enforces at most one `pending` invitation per `(workspace_id, staff_profile_id)` via partial unique index.
2. **Read-Only View `public.staff_invitations`** (`WITH (security_invoker = true)`, `SELECT` only for `authenticated`):
   - Visible only to active workspace members holding `can_manage_staff` or `can_configure_workspace`.
   - Intentionally omits `token_hash`.
3. **Service-Role-Only Atomic Server Functions** (`REVOKE ALL FROM PUBLIC, anon, authenticated; GRANT EXECUTE TO service_role`):
   - `public.server_create_staff_invitation(...)` — validates inviter permissions, role dominance, unlinked target profile, revokes superseded pending invites, and inserts the hashed invitation.
   - `public.server_revoke_staff_invitation(...)` — validates inviter permissions/dominance and atomically revokes a pending invitation with audit reason.
   - `public.server_preview_staff_invitation(...)` — verifies token hash, status, expiry, and authenticated email match before returning workspace/role preview metadata.
   - `public.server_accept_staff_invitation(...)` — atomically verifies token, expiry, single-use status, email match, upserts `app_core.profiles`, binds `staff_profiles.profile_id` (`NULL -> actor_user_id`), and marks the invitation `accepted`.
