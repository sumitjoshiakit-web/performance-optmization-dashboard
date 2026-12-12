# Development Prompts Log — News Blog Floor Operations (Staff Performance Management System)

> **Provenance & Transparency Note**
> This repository does not contain a local `.git` history, and earlier multi-turn chat transcripts were compacted during development. Accordingly:
> - **Section 1** records the high-level phases and verified instructions directly reflected in the project documentation, database migrations, and active session history.
> - **Section 2 (Reconstructed Prompts)** is explicitly labeled as **reconstructed** from repository artifacts (`supabase/migrations/0001`–`0005`, `supabase/docs/`, `supabase/tests/01`–`04`, `supabase/functions/`, `src/`, and `README.md`). Reconstructed entries summarize the engineering requirements and iterative refinements faithfully without presenting reconstructed wording as verbatim historical transcripts.

---

## Section 1: Verified Project Phase Sequence

The system was developed and refined across four documented milestones visible in the repository structure:

1. **Phase 1 — Database Foundation & Security Hardening (`/supabase/migrations/0001`–`0004`, `/supabase/tests/01`–`03`, `/supabase/docs/FIRST_WORKSPACE_BOOTSTRAP.md`)**
   - Multi-workspace PostgreSQL schema in private `app_core` schema with `FORCE ROW LEVEL SECURITY`, immutable target/status history, immutable audit logging, `SECURITY INVOKER` RPC gateway (`apply_outbox_mutation`, `resolve_outbox_conflict`, `resolve_quarantined_submission`, `get_performance_report`, `update_own_profile`), and 167 pgTAP assertions.
2. **Phase 1 — Strict Read-Only Security Audits & Targeted Remediations**
   - Read-only security audit of `app_core.can_assign_role_definition`, `trg_enforce_staff_role_assignment_security`, test-only history deletion guard, and initial `staff_profiles.profile_id` binding.
   - Remediations making bound `staff_profiles.profile_id` permanently immutable, preventing archived role assignment lockouts, and blocking authenticated callers from supplying arbitrary `profile_id` values on initial `INSERT`.
3. **Phase 2 — Complete Corporate Web Application (`/src/**`)**
   - Responsive monochromatic React + TypeScript + Vite + Tailwind CSS + Supabase + Zustand + native IndexedDB frontend implementing Staff, Supervisor, and Workspace Admin dashboards, work assignments, daily performance logging, offline FIFO sync with conflict resolution, and Scheduled + Logged Accountability reporting with formula-safe CSV export.
4. **Phase 3 — Secure Staff Invitation & Onboarding, Workflow Completion & Submission Readiness (`0005_staff_invitations.sql`, `/supabase/functions/**`, `/src/features/auth/AcceptInvitationPage.tsx`, `README.md`)**
   - Additive Migration `0005` (`app_core.staff_invitations`, `public.staff_invitations`, `service_role`-only RPCs, and 14 pgTAP assertions in `04_staff_invitations.sql`).
   - Authenticated Deno Supabase Edge Functions (`staff-invitations` and `accept-staff-invitation`) keeping `SUPABASE_SERVICE_ROLE_KEY` strictly server-side with strict origin allowlisting and SHA-256 token hashing.
   - Frontend invitation issuance/revocation UI, `/accept-invitation` verification & explicit binding workflow, schema parity validation (`employee_code` NOT NULL), Workspace Settings custom role management, Vitest/RTL test coverage, and college project submission documentation.
5. **Final Submission Polish (`PROMPTS.md` & Non-PII Analytics Ping)**
   - Added `PROMPTS.md` documenting the development prompt sequence transparently and implemented a reusable non-PII analytics ping (`[Analytics] User interacted with Performance Optimization`) on successful completion of primary user actions without altering business logic, UI, schema, or offline sync behavior.

---

## Section 2: Reconstructed Prompts (Reconstructed from Repository Artifacts & Context)

*Note: The prompts below are **reconstructed** to accurately document the requirements, architecture, security refinements, and testing instructions that produced this codebase.*

### 2.1 Initial Project Requirements & Architecture (Reconstructed)
> Design and build a multi-workspace **News Blog Floor Operations — Staff Performance Management System** using React, TypeScript, Vite, Tailwind CSS, and Supabase (PostgreSQL + Auth + Edge Functions).
>
> Core domain requirements:
> - Support three operational roles (Workspace Administrator, Floor Supervisor, and Floor Staff) driven by fine-grained workspace-scoped JSONB permissions in `role_definitions`.
> - Track departments, operation categories with custom unit labels, configurable quality indicators (with exception flags), individual work assignments, and daily performance logs.
> - Preserve immutable target quantity and assignment status revision histories so historical reports always evaluate output against the target effective during the reporting period.
> - Support offline-first daily performance logging and editing using native IndexedDB with per-aggregate FIFO queuing, idempotency keys, optimistic concurrency conflict resolution, and server-side quarantine for logs arriving outside the 24-hour workspace grace window.
> - Disable public self-registration; restrict onboarding strictly to supervisor/admin invitations.

### 2.2 Phase 1 — Supabase PostgreSQL Schema, RLS, Triggers & RPCs (Reconstructed)
> Implement the Phase 1 database foundation strictly under `/supabase/`:
> 1. Place all operational tables in a private `app_core` schema (`schemas = ["public"]` in `supabase/config.toml`) so clients can never directly write to base tables over PostgREST.
> 2. Enable and `FORCE ROW LEVEL SECURITY` on every `app_core` table, including append-only history and audit tables, with migration preflight checks ensuring the migration owner holds `SUPERUSER` or `BYPASSRLS`.
> 3. Expose read-only `public.*` views (`WITH (security_invoker = true)`) with `SELECT`-only grants for `authenticated` and zero privileges for `anon`.
> 4. Route all operational mutations through `public.apply_outbox_mutation(...)` (`SECURITY INVOKER`) with SHA-256 request payload fingerprinting on UUID idempotency keys, optimistic `version` checks, workspace timezone same-day self-edit enforcement, mandatory audit reasons for historical edits/archives, and automatic quarantine of expired offline submissions.
> 5. Provide `public.resolve_outbox_conflict(...)`, `public.resolve_quarantined_submission(...)`, `public.get_performance_report(...)` (Scheduled + Logged Accountability returning `NULL` completion percentage when target is `0`), and `public.update_own_profile(...)`.
> 6. Provide a CLI-only first workspace bootstrap template (`supabase/templates/bootstrap_first_workspace.sql`), runbook (`supabase/docs/FIRST_WORKSPACE_BOOTSTRAP.md`), and pgTAP verification suites (`01`–`03`).

### 2.3 Phase 1 — Security Audit & Remediation Prompts (Based on Preserved Audit Instructions)
> 1. **Strict Read-Only Security Review**: Audit `app_core.can_assign_role_definition`, `trg_enforce_staff_role_assignment_security`, the test-only history deletion guard (`app.allow_test_history_delete`), direct table grants, and RLS policies against self-promotion, upward role escalation, cross-workspace assignment, and identity tampering.
> 2. **Security Remediation Round 1**:
>    - Make bound `staff_profiles.profile_id` permanently immutable once non-NULL (`OLD.profile_id IS NOT NULL`), rejecting both reassignment to another user and clearing back to `NULL`.
>    - Fix archived role assignment lockout so archived roles cannot be newly assigned while active staff on archived roles can be safely transitioned without locking out supervisors/admins.
>    - Add exact-message pgTAP tests covering all remediation cases without weakening existing assertions.
> 3. **Security Remediation Round 2 (Initial Identity Binding)**:
>    - Audit `apply_outbox_mutation` `staff_profiles` `INSERT` branch, trigger behavior, column grants, and RLS policies to verify authenticated users with `can_manage_staff` cannot supply an arbitrary existing `auth.users` UUID when creating a staff profile.
>    - Enforce `profile_id = NULL` on all authenticated staff profile creations (`staff_profile_identity_binding_forbidden`), restricting `NULL -> user_id` binding exclusively to trusted server-side onboarding.

### 2.4 Phase 2 — Complete Frontend Web Application (Reconstructed from Phase 2 Brief & Codebase)
> Build the submission-ready web application on top of the preserved Phase 1 database without weakening any SQL security rules:
> - Use React, TypeScript, Vite, Tailwind CSS (clean monochromatic light corporate theme, responsive desktop sidebar + mobile drawer, ≥44px touch targets, WCAG 2.1 AA focus states), React Router, Zustand, native IndexedDB, and Vitest + React Testing Library.
> - Implement real Supabase Auth login, workspace selection, and permission-gated routes derived from `role_definitions.permissions`.
> - Build complete screens for:
>   - Staff Operations Dashboard (`/dashboard`) with assigned work progress and `In Progress` / `Completed` status actions.
>   - Daily Performance Logging (`/log`) supporting linked assignments and ad-hoc work, nullable optional duration (never coerced to `0`), same-day self-edits, and supervisor historical edits/archives with mandatory audit reasons.
>   - Work Assignments (`/assignments`) with immutable target and status revision history inspection.
>   - Staff Directory (`/staff`) with unlinked staff creation and role dominance enforcement.
>   - Supervisor Operations Overview (`/supervisor`) with live KPIs, quarantined submission approve/reject workflow, department coverage, and recent `audit_events`.
>   - Accountability Reports (`/reports`) with daily/date-range filters, Assignment/Staff/Department/Blocker views, and formula-injection-safe CSV export.
>   - Workspace Settings (`/settings`) for workspace name/timezone, departments, operation categories, and quality options.
>   - Offline Sync Queue (`/offline-queue`) with `(userId, workspaceId)` IndexedDB isolation, JWT identity checks before sync, logout unsynced-data warning, per-aggregate FIFO ordering, exponential backoff, and side-by-side version conflict resolution.

### 2.5 Phase 3 — Staff Invitations, Workflow Completion & Submission Readiness (Based on Preserved Phase 3 Brief)
> Complete the application for college project submission while preserving all Phase 1–2 migrations, security rules, and tests:
> 1. **Secure Staff Invitation & Onboarding**:
>    - Document and implement additive Migration `0005_staff_invitations.sql` with `app_core.staff_invitations` (FORCE RLS, immutable audit trigger, SHA-256 `token_hash` only), read-only `public.staff_invitations` view (excluding `token_hash`), `service_role`-only server RPCs (`server_create_staff_invitation`, `server_revoke_staff_invitation`, `server_preview_staff_invitation`, `server_accept_staff_invitation`), and pgTAP suite `04_staff_invitations.sql`.
>    - Implement Supabase Edge Functions (`staff-invitations` and `accept-staff-invitation`) with strict CORS origin allowlisting, server-side JWT verification via `supabaseAdmin.auth.getUser`, and server-only `service_role` usage.
>    - Build the frontend Invite Staff modal (with one-time copyable link), Workspace Staff Invitations ledger with audited revocation, and `/accept-invitation` verification and explicit account-binding flow preserving post-login return URLs safely.
> 2. **Workflow & UX Parity Polish**:
>    - Enforce required `employee_code` (`1..64` chars) matching the Phase 1 `NOT NULL` database constraint.
>    - Add inline validation, busy guards, and custom role creation to Workspace Settings.
>    - Fix unnecessary page reloads when switching category/quality dropdowns on the Performance Logging page.
> 3. **Automated Testing & Submission Documentation**:
>    - Add Vitest + React Testing Library tests covering invitation acceptance, email mismatch/replay rejection, role dominance, revocation, and validation parity.
>    - Complete `README.md` with architecture, 15-table schema overview, installation and Edge Function deployment steps, role workflows, screenshots checklist, known limitations, and future scope.

### 2.6 Final Documentation & Analytics Ping Refinement (Exact Task Scope)
> Perform two strictly scoped additions without altering unrelated code, UI styling, database migrations, RLS/RPCs, Edge Functions, or offline synchronization:
> 1. Create `PROMPTS.md` in the repository root accurately documenting the prompt sequence (clearly distinguishing verified context from reconstructed prompts).
> 2. Implement a reusable non-PII analytics helper that logs `[Analytics] User interacted with Performance Optimization` once upon successful completion of primary user actions (never on action start, validation error, conflict, or failure), and verify with automated tests, typechecking, and production build.
