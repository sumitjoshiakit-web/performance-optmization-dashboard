# News Blog Floor Operations — Staff Performance Management System

A multi-workspace corporate web application for newsroom floor staff and floor supervisors to assign daily editorial/production targets, log completed output (including offline-first IndexedDB queuing), review quarantined expired offline submissions, and generate historically accurate accountability reports.

---

## 1. Architecture Overview

### Frontend Stack
- **React 19 + TypeScript + Vite 8**
- **Tailwind CSS v4** (monochromatic light-theme-by-default corporate UI, WCAG 2.1 AA contrast & keyboard focus, ≥44px mobile touch targets)
- **React Router v7** (`ProtectedRoute` and DB-permission-gated `PermissionRoute`)
- **Zustand** (authentication/workspace context, offline sync queue status, toast notifications)
- **Native IndexedDB** (`src/features/offline/indexedDb.ts`) for user+workspace-scoped offline storage and outbox queuing
- **Vitest + React Testing Library + fake-indexeddb** for automated verification

### Supabase PostgreSQL Backend Integration (Phase 1 — Preserved Intact)
All Phase 1 SQL migrations, FORCE RLS policies, anti-escalation triggers, `SECURITY INVOKER` RPCs, and 167 pgTAP assertions under `/supabase/` remain untouched and authoritative:
- **Zero direct table writes from the browser**: All `public.*` views are read-only (`security_invoker = true`, `SELECT`-only for `authenticated`, zero `anon` privileges).
- **Atomic Operational Mutation Gateway**: Every write flows through `public.apply_outbox_mutation(...)` with client-generated UUID idempotency keys, SHA-256 request fingerprinting, optimistic `version` concurrency, and server-side audit logging (`app_core.audit_events`).
- **Role Capabilities from Database**: UI navigation and role dropdowns mirror `public.role_definitions.permissions`, while database FORCE RLS policies and triggers (`enforce_staff_role_assignment_security`, `enforce_assignment_update_permissions`) enforce security authoritatively.
- **Unlinked Staff Creation**: Authenticated supervisors/admins create staff profiles strictly with `profile_id = NULL`. Account identity binding is enforced server-side only (see Known Limitations below).
- **Scheduled + Logged Accountability Reporting**: Reports invoke `public.get_performance_report(...)`, separating `period_effective_target` (from immutable `work_assignment_target_history`), `current_assignment_target`, and `latest_log_target_snapshot`, returning `NULL` (rendered as `N/A`) whenever target total is `0`.

### Folder Structure
```text
src/
├── app/                # React Router configuration
├── components/         # AppShell, Modal, ConfirmDialog, DataStates, ToastContainer
├── features/
│   ├── auth/           # LoginPage, WorkspaceSelectionPage, RouteGuards, UnauthorizedPage
│   ├── staff/          # StaffDashboardPage, StaffManagementPage
│   ├── supervisor/     # SupervisorDashboardPage, WorkspaceSettingsPage
│   ├── assignments/    # AssignmentsPage (+ Target & Status Revision History)
│   ├── performance/    # PerformanceLoggingPage
│   ├── reports/        # ReportsPage (Daily/Range, Staff/Dept/Assignment, Safe CSV)
│   └── offline/        # IndexedDB store, FIFO Sync Engine, OfflineQueuePage
├── hooks/              # useActiveMembership, useOnlineSync
├── lib/                # Safe browser Supabase client & env status check
├── services/           # Typed view queries & SECURITY INVOKER RPC wrappers
├── stores/             # authStore, offlineStore, toastStore
├── test/               # Vitest setup
├── types/              # Exact Phase 1 DB contracts, offline queue & domain types
└── utils/              # CSV formula neutralization, workspace dates, permissions, validation, error mapping
supabase/               # Preserved Phase 1 migrations, bootstrap templates, docs & pgTAP tests
```

---

## 2. Local Setup Instructions

### Prerequisites
- Node.js 20+ and npm
- Supabase CLI (for local PostgreSQL + Auth + pgTAP) or a hosted Supabase project

### Step 1: Install Dependencies
```bash
npm install
```

### Step 2: Configure Environment Variables
Copy `.env.example` to `.env.local` and supply your **public** Supabase project credentials:
```bash
cp .env.example .env.local
```

Required variables in `.env.local`:
- `VITE_SUPABASE_URL` — Your Supabase project URL (e.g., `http://127.0.0.1:54321` for local CLI or `https://<project-ref>.supabase.co`)
- `VITE_SUPABASE_ANON_KEY` — Your project's public `anon` key

> **Security Rule**: Never place `SUPABASE_SERVICE_ROLE_KEY`, database passwords, or private JWT secrets in `.env.local` or any frontend file.

### Step 3: Initialize Supabase Database & Bootstrap First Workspace
1. Start local Supabase or link your project and apply Phase 1 migrations (`0001` through `0004`):
   ```bash
   supabase start
   supabase db reset
   ```
2. Follow [`supabase/docs/FIRST_WORKSPACE_BOOTSTRAP.md`](supabase/docs/FIRST_WORKSPACE_BOOTSTRAP.md) and [`supabase/templates/bootstrap_first_workspace.sql`](supabase/templates/bootstrap_first_workspace.sql) to create your first `auth.users` admin account, bootstrap the initial workspace, seed default roles/quality options, and bind the initial Workspace Administrator profile.
3. Optional: Run the Phase 1 pgTAP database security suite against your local Supabase Postgres instance:
   ```bash
   supabase test db
   ```

### Step 4: Run the Web Application
```bash
npm run dev
```
Open `http://localhost:3000` in your browser.

---

## 3. Commands Reference

| Command | Description |
| --- | --- |
| `npm run dev` | Start Vite development server on port 3000 |
| `npm run build` | Build production bundle into `dist/` |
| `npm run lint` | Run strict TypeScript typechecking (`tsc --noEmit`) |
| `npm test` | Run Vitest + React Testing Library automated suite |
| `npm run test:watch` | Run Vitest in interactive watch mode |

---

## 4. User Guides

### Floor Staff Guide
1. **Sign In**: Enter your corporate email and password on `/login`. If assigned to multiple newsroom workspaces, pick your active workspace on `/select-workspace`.
2. **Review Assigned Work (`/dashboard`)**: View active work assignments, live current target, cumulative completed output, remaining quantity, and progress bar. Transition your own assignments from `Assigned` to `In Progress` or `Completed`.
3. **Log Daily Output (`/log`)**:
   - Select an active assignment (category auto-fills to match the assignment) or choose **Ad-hoc / Unassigned work**.
   - Enter completed quantity, optional work duration in minutes (leave blank if not tracked—never coerced to `0`), configurable quality status, and optional blocker/exception notes.
   - If you lose internet connectivity, submitting queues the log safely in IndexedDB under your account and active workspace.
   - Same-calendar-day self-edits (in the workspace timezone) are permitted directly via the **Edit** button. Prior-day entries are locked and require a supervisor.
4. **Offline Sync Queue (`/offline-queue`)**: Monitor queued entries, trigger manual retries, and resolve optimistic concurrency version conflicts (`Accept Server` or `Keep Local`).

### Supervisor & Workspace Administrator Guide
1. **Supervisor Overview (`/supervisor`)**: Review live daily accountability totals, department staff coverage, active assignment progress, and recent `audit_events`.
2. **Resolve Quarantined Submissions (`/supervisor`)**: Offline logs received past the 24-hour workspace grace window are preserved in `quarantined_log_submissions`. Approve (materializes exactly one log with the historical canonical target) or Reject (retains permanently in audit history) with a mandatory ≥3-character reason.
3. **Manage Assignments (`/assignments`)**: Create individual assignments with targets and dates, revise targets/statuses with mandatory `change_reason`, and inspect immutable target and status revision histories.
4. **Manage Staff Directory (`/staff`)**: Filter staff by department/status, create unlinked staff profiles (`profile_id = NULL`), assign roles within your permission dominance boundary, and archive departed staff with an audit reason.
5. **Accountability Reports (`/reports`)**: Run Daily or Date-Range reports filtered by staff, department, or category. Switch between Assignment-Wise, Staff-Wise, Department-Wise, and Blocker Notes tabs. Export formula-injection-sanitized CSV files (`can_export_reports`).
6. **Workspace Configuration (`/settings`, Admin Only)**: Update workspace name/timezone and add departments, operation categories, and configurable quality indicators (`can_configure_workspace`).

---

## 5. Offline Sync Protocol

- **Storage Isolation**: IndexedDB (`newsroom_floor_ops_offline_v1`) stores every outbox item and read-cache entry keyed by `(userId, workspaceId)`.
- **Strict Identity Verification**: Before dispatching any queued mutation, the sync engine verifies the active Supabase Auth JWT user ID equals `item.userId`. User A's offline queue will never sync under User B's session.
- **Logout Protection**: Signing out while unsynced items remain triggers a confirmation dialog warning the user that local items remain stored under their account until they sign back in.
- **Per-Aggregate FIFO**: Items sharing the same `entityType:entityId` execute strictly in chronological order. If an earlier mutation fails or conflicts, subsequent mutations for that same record wait without blocking unrelated records.
- **Exponential Backoff with Jitter**: Transient network or 5xx errors automatically retry with bounded exponential backoff (`2s` up to `60s` + random jitter).
- **Non-Destructive Outcomes**:
  - `committed` / `deduplicated`: Cleared from local outbox.
  - `quarantined`: Preserved locally with server `quarantine_id` notice until acknowledged.
  - `conflict`: Preserved with `server_snapshot` for side-by-side resolution via `public.resolve_outbox_conflict`.
  - Terminal validation/permission failure: Preserved as `failed` with exact server reason—never silently discarded.

---

## 6. Known Limitations & Pending Server-Side Components

- **Server-Side Staff Account Onboarding / Invitation Binding**: In accordance with Phase 1 security remediation (`staff_profile_identity_binding_forbidden`), authenticated browser clients cannot assign `profile_id` when creating or editing `staff_profiles`. Creating a staff member in `/staff` creates an unlinked profile (`Pending Server-Side Onboarding`). Binding an `auth.users` account to an unlinked staff profile requires a trusted server-side Supabase Edge Function or CLI onboarding workflow using `service_role`.
- **PostgreSQL Runtime Testing**: pgTAP tests under `/supabase/tests/` require a live local Supabase PostgreSQL instance (`supabase test db`) and are not executed by Vitest.
