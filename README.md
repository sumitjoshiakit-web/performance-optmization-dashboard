# News Blog Floor Operations — Staff Performance Management System

A multi-workspace corporate web application for newsroom floor operations that enables Workspace Administrators, Floor Supervisors, and Floor Staff to manage departments, securely onboard staff via single-use email-bound invitations, assign measurable daily production targets with immutable revision histories, log daily output online or offline (IndexedDB FIFO outbox), review quarantined offline submissions, and generate historically accurate accountability reports.

---

## 1. Project Overview

Newsrooms and digital publishing floors operate across tight daily deadlines, multiple editorial desks, and intermittent field/floor connectivity. Standard spreadsheets fail on accountability when targets are revised mid-day, staff edit past records without an audit trail, or offline submissions overwrite concurrent supervisor updates.

This system solves those problems with a database-enforced security and integrity architecture:
- **Multi-Workspace Tenant Isolation**: Every record is scoped to a workspace with PostgreSQL `FORCE ROW LEVEL SECURITY`.
- **Immutable Accountability**: Work assignment target revisions, status changes, and all operational mutations are recorded in append-only PostgreSQL history and audit tables.
- **Secure Invitation-Only Onboarding**: Public self-registration is disabled. Supervisors and admins issue single-use, expiring, email-bound invitations via Supabase Edge Functions that verify the invitee's JWT and bind `staff_profiles.profile_id` atomically (`NULL -> auth.uid()`), preserving immutable identity binding.
- **Offline-First Resilience**: Floor staff can log and edit daily work offline in native IndexedDB with per-aggregate FIFO ordering, UUID idempotency keys, optimistic concurrency conflict resolution, and 24-hour grace-window quarantine protection.

---

## 2. Technology Stack

| Layer | Technology | Purpose |
| --- | --- | --- |
| **Frontend UI** | React 19, TypeScript, Vite 8 | Type-safe SPA with fast builds |
| **Styling** | Tailwind CSS v4 | Monochromatic corporate light UI, WCAG 2.1 AA contrast & focus, ≥44px touch targets |
| **Routing & State** | React Router v7, Zustand | Permission-gated routes, workspace context, offline queue & toast stores |
| **Offline Storage** | Native IndexedDB | User + workspace-scoped offline outbox queue and dimension read cache |
| **Backend & Database** | Supabase PostgreSQL 15, Supabase Auth | `app_core` private schema, `FORCE RLS`, triggers, `SECURITY INVOKER` RPCs |
| **Serverless Functions** | Supabase Edge Functions (Deno / TypeScript) | Server-side JWT verification, `service_role` staff invitation issuance, revocation & acceptance |
| **Automated Testing** | Vitest, React Testing Library, `fake-indexeddb`, pgTAP | Frontend unit/integration tests + PostgreSQL database security test suites |

---

## 3. Architecture Explanation

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ Browser SPA (React 19 + TypeScript + Zustand + Native IndexedDB)           │
│ - Holds ONLY VITE_SUPABASE_URL & VITE_SUPABASE_ANON_KEY                    │
│ - NEVER stores or sees SUPABASE_SERVICE_ROLE_KEY                           │
│ - Reads via public.* read-only security_invoker views                      │
│ - Operational writes via public.apply_outbox_mutation(...) RPC             │
│ - Invitation lifecycle via authenticated Supabase Edge Functions           │
└──────────────┬───────────────────────────────────────────┬─────────────────┘
               │ User JWT (anon key + Bearer)              │ User JWT (Bearer)
               ▼                                           ▼
┌─────────────────────────────────────────┐ ┌────────────────────────────────┐
│ Supabase PostgREST (`public` schema)    │ │ Supabase Edge Functions (Deno) │
│ - Read-only views (SELECT only)         │ │ - staff-invitations            │
│ - SECURITY INVOKER RPCs:                │ │ - accept-staff-invitation      │
│   * apply_outbox_mutation               │ │                                │
│   * resolve_outbox_conflict             │ │ 1. Strict Origin allowlist     │
│   * resolve_quarantined_submission      │ │ 2. auth.getUser(jwt) check     │
│   * get_performance_report              │ │ 3. 256-bit token + SHA-256     │
│   * update_own_profile                  │ │ 4. Calls service_role RPCs     │
└──────────────┬──────────────────────────┘ └──────────────┬─────────────────┘
               │                                           │ service_role
               ▼                                           ▼
┌────────────────────────────────────────────────────────────────────────────┐
│ PostgreSQL 15 (`app_core` private schema — NOT exposed over PostgREST)     │
│ - 15 tables with ENABLE + FORCE ROW LEVEL SECURITY                         │
│ - Anti-escalation triggers, immutable identity binding & immutable history │
│ - Idempotency key SHA-256 fingerprinting & optimistic version concurrency  │
└────────────────────────────────────────────────────────────────────────────┘
```

### Folder Structure
```text
src/
├── app/                # React Router routes (/login, /accept-invitation, /select-workspace, /dashboard, ...)
├── components/         # AppShell (responsive sidebar + mobile drawer), Modal, ConfirmDialog, DataStates, ToastContainer
├── features/
│   ├── auth/           # LoginPage, AcceptInvitationPage, WorkspaceSelectionPage, RouteGuards, UnauthorizedPage
│   ├── staff/          # StaffDashboardPage, StaffManagementPage (Directory + Invite/Revoke Ledger)
│   ├── supervisor/     # SupervisorDashboardPage (KPIs, Quarantine Queue, Audit Log), WorkspaceSettingsPage
│   ├── assignments/    # AssignmentsPage (+ Immutable Target & Status Revision History)
│   ├── performance/    # PerformanceLoggingPage (Same-Day Self-Edit + Supervisor Historical Audits)
│   ├── reports/        # ReportsPage (Daily/Range, Assignment/Staff/Dept/Blockers, Formula-Safe CSV)
│   └── offline/        # Native IndexedDB store, FIFO Sync Engine, OfflineQueuePage (Conflict Resolution)
├── hooks/              # useActiveMembership, useOnlineSync
├── lib/                # Browser-safe Supabase client & environment diagnostics
├── services/           # Typed view queries, RPC gateway & Edge Function invitation client
├── stores/             # authStore, offlineStore, toastStore
├── types/              # Exact PostgreSQL contracts, invitation types, offline & domain models
└── utils/              # Safe CSV builder, workspace timezone dates, role dominance, validation, error mapping
supabase/
├── config.toml         # Local Supabase CLI config (public-only PostgREST, signup disabled, verify_jwt = true)
├── migrations/
│   ├── 0001_schemas_and_core_tables.sql
│   ├── 0002_triggers_audit_and_target_history.sql
│   ├── 0003_rls_helpers_policies_and_views.sql
│   ├── 0004_security_invoker_rpcs.sql
│   └── 0005_staff_invitations.sql
├── functions/
│   ├── _shared/        # Strict CORS allowlist & server-side JWT/SHA-256 utilities
│   ├── staff-invitations/        # Authorized invitation issuance & audited revocation
│   └── accept-staff-invitation/  # Email-verified preview & atomic single-use account binding
├── templates/          # First workspace bootstrap SQL template
├── docs/               # Bootstrap guide & Migration 0005 design documentation
└── tests/              # pgTAP SQL test suites (01–04, 181 total assertions)
```

---

## 4. Database Schema Overview

All 15 base tables reside in the private `app_core` schema (with `FORCE ROW LEVEL SECURITY` enabled) and are accessed exclusively through read-only `public.*` `security_invoker = true` views and audited RPCs:

| # | Table (`app_core.*`) | Purpose & Key Integrity Rules |
| --- | --- | --- |
| 1 | `workspaces` | Tenant root (`name`, `slug`, IANA `timezone`, optimistic `version`, soft delete) |
| 2 | `profiles` | 1:1 mirror of `auth.users` (`email`, `full_name`, `default_workspace_id`) |
| 3 | `role_definitions` | Workspace-scoped roles with fine-grained JSONB permissions (`is_system_default` protected) |
| 4 | `departments` | Editorial/production desks (`name`, `code`, active status) |
| 5 | `operation_categories` | Measurable work types (`name`, `unit_label`, e.g., Articles Published / articles) |
| 6 | `quality_options` | Configurable quality flags (`code`, `label`, `is_exception_flag`, `sort_order`) |
| 7 | `staff_profiles` | Workspace roster (`employee_code` NOT NULL, `department_id` NOT NULL, `profile_id` immutable once bound) |
| 8 | `staff_invitations` | Single-use, expiring, email-bound invitations (`token_hash` SHA-256 only, excluded from `public.staff_invitations` view) |
| 9 | `work_assignments` | Individual staff deliverables (`target_quantity`, `scheduled_date`, `due_date`, `assignment_status`) |
| 10 | `work_assignment_target_history` | Append-only immutable history of every target revision (`revision_no`, `effective_from`, `change_reason`) |
| 11 | `work_assignment_status_history` | Append-only immutable history of every status transition |
| 12 | `daily_performance_logs` | Daily completed output linked to assignments or ad-hoc (`assigned_target_quantity` snapshotted server-side, optional `work_duration_minutes`) |
| 13 | `quarantined_log_submissions` | Expired offline logs (>24h workspace grace window) awaiting supervisor approval/rejection |
| 14 | `audit_events` | Append-only immutable audit log capturing `before_state`, `after_state`, `actor_user_id`, and `reason` |
| 15 | `mutation_idempotency_keys` | Deduplication store with SHA-256 request payload fingerprinting |

---

## 5. Complete Feature List

- **Authentication & Multi-Workspace Switching**: Email/password login (public signup disabled), workspace selector for multi-workspace accounts, default workspace persistence, and safe internal redirect handling.
- **Secure Staff Invitation & Onboarding**:
  - Create unlinked staff profiles (`profile_id = NULL`) with mandatory employee code, department, and role within permission dominance rules.
  - Issue single-use, email-bound, expiring invitations (24h / 48h / 72h / 7d) via Edge Function; returns one-time copyable acceptance URL and triggers Supabase Auth invite email for brand-new accounts.
  - Revoke pending invitations with mandatory audit reason (`>= 3` characters).
  - Dedicated `/accept-invitation` onboarding page that requires sign-in, previews verified workspace/role details only on email match, and requires explicit acceptance to bind the account permanently.
- **Work Assignments & Immutable History**: Create/edit/archive assignments, inspect immutable target and status revision histories, and require audit reasons on target/status revisions.
- **Daily Performance Logging**: Record output against assigned work or ad-hoc tasks, preserve blank optional duration as `NULL` (never coerced to `0`), enforce same-calendar-day self-editing in workspace timezone, and require supervisor audit reasons for historical edits or archives.
- **Offline-First Sync & Conflict Resolution**: Native IndexedDB storage isolated by `(userId, workspaceId)`, strict JWT identity verification before syncing, logout unsynced-data warning, per-aggregate FIFO execution, exponential backoff with jitter, side-by-side version conflict resolution (`Accept Server` vs `Keep Local`), and server-side quarantine preservation for expired offline submissions.
- **Supervisor Dashboard & Quarantine Queue**: Live database KPIs, pending quarantined submission approve/reject workflow, department staff coverage, active assignment progress, and workspace audit log table.
- **Scheduled + Logged Accountability Reports**: Daily/Last-7/Last-30/Custom date-range reports with Assignment-Wise, Staff-Wise, Department-Wise, and Blocker Notes tabs, neutral `N/A` completion when target is `0`, and formula-injection-sanitized CSV exports.
- **Workspace Administration**: Configure workspace name and IANA timezone, create departments, operation categories, quality options, and custom role definitions.

---

## 6. Installation & Deployment Instructions

### Prerequisites
- Node.js 20+ and npm
- Docker Desktop (required if running local Supabase CLI)
- Supabase CLI (`npm install -g supabase` or `npx supabase`)

### Step 1: Install Frontend Dependencies
```bash
npm install
```

### Step 2: Start Supabase & Apply Migrations (`0001`–`0005`)
For local development:
```bash
supabase start
supabase db reset
```
For a hosted Supabase project:
```bash
supabase link --project-ref <your-project-ref>
supabase db push
```

### Step 3: Bootstrap the First Workspace Administrator
1. Create the initial admin user in Supabase Auth (Studio Dashboard → Authentication → Users, or Admin API).
2. Execute [`supabase/templates/bootstrap_first_workspace.sql`](supabase/templates/bootstrap_first_workspace.sql) following [`supabase/docs/FIRST_WORKSPACE_BOOTSTRAP.md`](supabase/docs/FIRST_WORKSPACE_BOOTSTRAP.md) to create the first workspace, seed default roles/quality options, and bind the initial Workspace Administrator profile.

### Step 4: Configure Edge Function Secrets & Deploy Functions
For local development:
```bash
supabase functions serve --env-file supabase/.env.local
```
For a hosted Supabase project:
```bash
supabase secrets set APP_SITE_URL="https://your-production-domain.example"
supabase secrets set ALLOWED_ORIGINS="https://your-production-domain.example,http://localhost:3000"
supabase functions deploy staff-invitations
supabase functions deploy accept-staff-invitation
```
*(Note: `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected automatically by the Supabase Edge Runtime.)*

### Step 5: Configure Frontend Environment & Run Locally
```bash
cp .env.example .env.local
# Edit .env.local with VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
npm run dev
```
Open `http://localhost:3000`.

---

## 7. Environment Configuration

### Frontend Browser Environment (`.env.local` — Public Only)
| Variable | Required | Description |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | Yes | Public Supabase API URL (`http://127.0.0.1:54321` locally or `https://<ref>.supabase.co`) |
| `VITE_SUPABASE_ANON_KEY` | Yes | Public Supabase `anon` key (protected by FORCE RLS) |

> **Security Guarantee**: `SUPABASE_SERVICE_ROLE_KEY` must **NEVER** be added to `.env.local` or prefixed with `VITE_`. It exists solely in the server-side Supabase Edge Runtime environment.

### Server-Side Edge Function Environment (`supabase secrets set`)
| Secret | Required | Description |
| --- | --- | --- |
| `SUPABASE_URL` | Auto-injected | Supabase project URL inside Edge Runtime |
| `SUPABASE_SERVICE_ROLE_KEY` | Auto-injected | Privileged key used strictly inside Edge Functions after JWT verification |
| `APP_SITE_URL` | Recommended | Canonical frontend URL used to build `/accept-invitation?token=...` links |
| `ALLOWED_ORIGINS` | Recommended | Comma-separated origin allowlist for strict CORS validation (defaults to `http://localhost:3000,http://127.0.0.1:3000`) |

---

## 8. User Roles & End-to-End Workflows

### A. Workspace Administrator (`can_configure_workspace` + all operational permissions)
1. Sign in on `/login` and open `/settings` to update workspace name/IANA timezone, add departments (e.g., `Editorial`, `Copy Desk`), operation categories (e.g., `Articles Published / articles`), quality options, and optional custom roles.
2. Open `/staff` → **Add Unlinked Staff Profile** (name, required employee code, department, role).
3. Click **Invite** on the unlinked staff row, enter the invitee's corporate email and expiry window, and copy/deliver the one-time acceptance URL (or revoke pending invitations with an audit reason).
4. Open `/assignments` to create individual staff assignments with measurable targets and review target/status revision histories.

### B. Invited Staff Member (Floor Staff)
1. Open the single-use invitation link (`/accept-invitation?token=...`).
2. Sign in with the invited corporate email on `/login` (return URL with token is preserved).
3. Review the verified workspace, department, employee code, and role preview, then click **Accept Invitation & Bind Account** to permanently bind the account.
4. On `/dashboard`, view assigned work, progress bars, and update assignment status (`In Progress` / `Completed`).
5. On `/log`, record completed output (online or offline), edit eligible same-calendar-day entries, and inspect personal accountability on `/reports`.

### C. Floor Supervisor (`can_manage_staff`, `can_manage_assignments`, `can_manage_workspace_logs`, `can_resolve_quarantine`)
1. View live daily summary, department coverage, active assignment progress, and workspace audit trail on `/supervisor`.
2. Manage floor staff and issue/revoke invitations strictly within role permission dominance (cannot invite, edit, or escalate to higher-privileged roles like Workspace Administrator, and cannot self-escalate).
3. Review and edit/archive historical logs on `/log` with mandatory audit reasons (`>= 3` characters).
4. Approve or reject quarantined expired offline submissions on `/supervisor` with mandatory resolution reasons.

---

## 9. Commands & Verification

| Command | Description |
| --- | --- |
| `npm run dev` | Start Vite development server on port `3000` |
| `npm run build` | Build production bundle into `dist/` |
| `npm run lint` | Run strict TypeScript typechecking (`tsc --noEmit`) |
| `npm test` | Run Vitest + React Testing Library automated suite |
| `supabase test db` | Execute all 4 pgTAP PostgreSQL security test suites (`01`–`04`, 181 assertions) against local Supabase |

---

## 10. Screenshots Checklist (For Project Report & Viva)

Capture the following 12 screens during demonstration for your college project report:
1. **Login Page (`/login`)** — Corporate monochromatic sign-in with invitation link option.
2. **Workspace Configuration (`/settings`)** — Timezone, Departments, Operation Categories, Quality Options, and Role Definitions.
3. **Staff Directory & Add Unlinked Profile (`/staff`)** — Unlinked profile creation modal with mandatory Employee Code.
4. **Staff Invitation Modal & One-Time Link (`/staff`)** — Issued invitation confirmation with copyable single-use URL and Workspace Staff Invitations ledger.
5. **Invitation Acceptance Preview (`/accept-invitation?token=...`)** — Verified workspace, department, employee code, and explicit acceptance button.
6. **Workspace Selection (`/select-workspace`)** — Multi-workspace switcher with default workspace toggle.
7. **Staff Dashboard (`/dashboard`)** — Assigned work, progress bars, and quick status updates.
8. **Work Assignments & Immutable Revision History (`/assignments`)** — Target and status revision history modal.
9. **Daily Performance Logging (`/log`)** — Online/offline logging form, same-day self-edit, and supervisor historical audit reason modal.
10. **Offline Sync Queue & Version Conflict Modal (`/offline-queue`)** — Side-by-side Local vs Server snapshot conflict resolution.
11. **Supervisor Operations Overview (`/supervisor`)** — Live KPI strip, Pending Quarantined Submissions review queue, and Recent Audit Activity.
12. **Performance Accountability Reports (`/reports`)** — Period summary, quality breakdown, Assignment/Staff/Department tabs, and Safe CSV export.

---

## 11. Known Limitations

- **PostgreSQL / pgTAP Verification Requires Local Supabase Runtime**: The 4 pgTAP SQL test files (`supabase/tests/01`–`04`, 181 assertions) must be executed with `supabase test db` against a live local Supabase PostgreSQL instance; Vitest verifies frontend logic, offline IndexedDB behavior, and mocked Edge Function/RPC workflows.
- **Email SMTP Configuration**: In local Supabase, `inviteUserByEmail` delivers to the built-in Mailpit/Inbucket inbox; in production, configuring a custom SMTP provider in Supabase Auth is recommended for reliable email delivery. The one-time copyable acceptance URL also serves as a direct fallback for existing accounts or manual delivery.
- **Initial Workspace Bootstrap**: Because public self-registration and client-side `profile_id` binding are intentionally blocked by security rules, the very first Workspace Administrator must be bootstrapped once via `supabase/templates/bootstrap_first_workspace.sql`.

---

## 12. Future Scope

- **Automated Scheduled Reports & Digest Notifications**: Weekly department performance digests sent via scheduled Edge Functions.
- **Multi-Shift & Editorial Beat Scheduling**: Shift templates and automated assignment generation for recurring morning/evening news desks.
- **CMS / Analytics Integration**: Optional read-only connectors to pull published article counts directly from WordPress, Ghost, or headless newsroom CMS webhooks as verification references.
- **PWA Background Sync & Push Alerts**: Service worker background sync for mobile newsroom staff and push notifications for quarantined submission reviews.
