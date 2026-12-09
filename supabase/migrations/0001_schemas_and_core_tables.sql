-- ============================================================================
-- Migration 0001: Private `app_core` Schema & All 14 Core Operational Tables
-- News Blog Floor Operations — Staff Performance Management System
-- ============================================================================
-- Architectural invariants enforced at the storage-engine level:
--   1. All operational tables reside in private schema `app_core` (never exposed
--      directly via PostgREST `db_schemas`).
--   2. Every workspace-scoped child relation uses composite foreign keys
--      `(workspace_id, <parent_id>) ON DELETE RESTRICT` to prevent cross-workspace
--      references physically in PostgreSQL.
--   3. Phase 1 supports individual staff assignments only (`assigned_staff_id NOT NULL`).
--   4. Assignment-linked logs enforce a 4-column `MATCH SIMPLE` composite FK
--      `(workspace_id, work_assignment_id, staff_profile_id, category_id)` with
--      `ON DELETE RESTRICT ON UPDATE RESTRICT`, guaranteeing ownership and
--      category alignment and preventing silent reassignment or recategorization
--      after progress has been logged.
--   5. Soft deletion (`deleted_at`) + partial unique indexes (`WHERE deleted_at IS NULL`)
--      preserve historical audit and reporting integrity.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE SCHEMA IF NOT EXISTS app_core;
REVOKE ALL ON SCHEMA app_core FROM PUBLIC;
REVOKE ALL ON SCHEMA app_core FROM anon;

-- ----------------------------------------------------------------------------
-- 1. workspaces
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_core.workspaces (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text        NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 120),
  slug        text        NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  timezone    text        NOT NULL DEFAULT 'UTC' CHECK (length(trim(timezone)) BETWEEN 1 AND 64),
  version     integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz NULL
);

CREATE INDEX IF NOT EXISTS idx_workspaces_active
  ON app_core.workspaces (id)
  WHERE deleted_at IS NULL;

-- ----------------------------------------------------------------------------
-- 2. profiles (1:1 with Supabase auth.users)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_core.profiles (
  id                   uuid        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email                text        NOT NULL UNIQUE CHECK (length(trim(email)) BETWEEN 3 AND 320),
  full_name            text        NOT NULL CHECK (length(trim(full_name)) BETWEEN 1 AND 120),
  -- Strictly a non-authoritative UI preference hint; never trusted by RLS or RPCs.
  default_workspace_id uuid        NULL REFERENCES app_core.workspaces(id) ON DELETE SET NULL,
  version              integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_profiles_email_lower
  ON app_core.profiles (lower(email));

-- ----------------------------------------------------------------------------
-- 3. role_definitions (configurable per-workspace capability flags)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_core.role_definitions (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid        NOT NULL REFERENCES app_core.workspaces(id) ON DELETE RESTRICT,
  role_key          text        NOT NULL CHECK (role_key ~ '^[a-z0-9_]{2,64}$'),
  display_name      text        NOT NULL CHECK (length(trim(display_name)) BETWEEN 2 AND 100),
  permissions       jsonb       NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(permissions) = 'object'),
  is_system_default boolean     NOT NULL DEFAULT false,
  version           integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz NULL,
  CONSTRAINT uq_role_definitions_ws_id UNIQUE (workspace_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_role_definitions_ws_key_active
  ON app_core.role_definitions (workspace_id, role_key)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_role_definitions_ws
  ON app_core.role_definitions (workspace_id, deleted_at);

-- ----------------------------------------------------------------------------
-- 4. departments (configurable per workspace)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_core.departments (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid        NOT NULL REFERENCES app_core.workspaces(id) ON DELETE RESTRICT,
  name         text        NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 120),
  code         text        NULL CHECK (code IS NULL OR length(trim(code)) BETWEEN 1 AND 32),
  is_active    boolean     NOT NULL DEFAULT true,
  version      integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz NULL,
  CONSTRAINT uq_departments_ws_id UNIQUE (workspace_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_departments_ws_name_active
  ON app_core.departments (workspace_id, lower(trim(name)))
  WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_departments_ws_code_active
  ON app_core.departments (workspace_id, upper(trim(code)))
  WHERE code IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_departments_ws_active
  ON app_core.departments (workspace_id, is_active, deleted_at);

-- ----------------------------------------------------------------------------
-- 5. operation_categories (configurable work types & measurement units)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_core.operation_categories (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid        NOT NULL REFERENCES app_core.workspaces(id) ON DELETE RESTRICT,
  name         text        NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 120),
  unit_label   text        NOT NULL CHECK (length(trim(unit_label)) BETWEEN 1 AND 40),
  is_active    boolean     NOT NULL DEFAULT true,
  version      integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz NULL,
  CONSTRAINT uq_operation_categories_ws_id UNIQUE (workspace_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_operation_categories_ws_name_active
  ON app_core.operation_categories (workspace_id, lower(trim(name)))
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_operation_categories_ws_active
  ON app_core.operation_categories (workspace_id, is_active, deleted_at);

-- ----------------------------------------------------------------------------
-- 6. quality_options (configurable labels; zero hardcoded enum business logic)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_core.quality_options (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid        NOT NULL REFERENCES app_core.workspaces(id) ON DELETE RESTRICT,
  code              text        NOT NULL CHECK (code ~ '^[a-z0-9_]{2,64}$'),
  label             text        NOT NULL CHECK (length(trim(label)) BETWEEN 2 AND 100),
  is_exception_flag boolean     NOT NULL DEFAULT false,
  sort_order        integer     NOT NULL DEFAULT 0,
  is_active         boolean     NOT NULL DEFAULT true,
  version           integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz NULL,
  CONSTRAINT uq_quality_options_ws_id UNIQUE (workspace_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_quality_options_ws_code_active
  ON app_core.quality_options (workspace_id, code)
  WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_quality_options_ws_label_active
  ON app_core.quality_options (workspace_id, lower(trim(label)))
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_quality_options_ws_active
  ON app_core.quality_options (workspace_id, is_active, sort_order, deleted_at);

-- ----------------------------------------------------------------------------
-- 7. staff_profiles (authoritative multi-workspace membership & floor staff)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_core.staff_profiles (
  id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid        NOT NULL REFERENCES app_core.workspaces(id) ON DELETE RESTRICT,
  -- Nullable until a supervisor-invited user completes account onboarding.
  profile_id         uuid        NULL REFERENCES app_core.profiles(id) ON DELETE RESTRICT,
  department_id      uuid        NOT NULL,
  role_definition_id uuid        NOT NULL,
  employee_code      text        NOT NULL CHECK (length(trim(employee_code)) BETWEEN 1 AND 64),
  display_name       text        NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 120),
  employment_status  text        NOT NULL DEFAULT 'active'
                     CHECK (employment_status IN ('active', 'on_leave', 'inactive')),
  version            integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz NULL,
  CONSTRAINT uq_staff_profiles_ws_id UNIQUE (workspace_id, id),
  CONSTRAINT fk_staff_profiles_department
    FOREIGN KEY (workspace_id, department_id)
    REFERENCES app_core.departments (workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_staff_profiles_role_definition
    FOREIGN KEY (workspace_id, role_definition_id)
    REFERENCES app_core.role_definitions (workspace_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_staff_profiles_ws_emp_code_active
  ON app_core.staff_profiles (workspace_id, upper(trim(employee_code)))
  WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_staff_profiles_ws_profile_active
  ON app_core.staff_profiles (workspace_id, profile_id)
  WHERE profile_id IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_staff_profiles_profile_lookup
  ON app_core.staff_profiles (profile_id, workspace_id, employment_status)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_staff_profiles_ws_dept
  ON app_core.staff_profiles (workspace_id, department_id, employment_status)
  WHERE deleted_at IS NULL;

-- ----------------------------------------------------------------------------
-- 8. work_assignments (Phase 1: individual staff assignments ONLY)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_core.work_assignments (
  id                     uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id           uuid        NOT NULL REFERENCES app_core.workspaces(id) ON DELETE RESTRICT,
  department_id          uuid        NOT NULL,
  assigned_staff_id      uuid        NOT NULL,
  category_id            uuid        NOT NULL,
  assigned_by_profile_id uuid        NOT NULL REFERENCES app_core.profiles(id) ON DELETE RESTRICT,
  title                  text        NOT NULL CHECK (length(trim(title)) BETWEEN 2 AND 200),
  description            text        NULL CHECK (description IS NULL OR length(description) <= 2000),
  target_quantity        numeric     NOT NULL CHECK (target_quantity >= 0),
  scheduled_date         date        NOT NULL,
  due_date               date        NULL CHECK (due_date IS NULL OR due_date >= scheduled_date),
  assignment_status      text        NOT NULL DEFAULT 'assigned'
                         CHECK (assignment_status IN ('assigned', 'in_progress', 'completed', 'cancelled')),
  version                integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  deleted_at             timestamptz NULL,
  CONSTRAINT uq_work_assignments_ws_id UNIQUE (workspace_id, id),
  -- Supports 3-column ownership and 4-column ownership+category composite FKs.
  CONSTRAINT uq_work_assignments_ws_id_staff UNIQUE (workspace_id, id, assigned_staff_id),
  CONSTRAINT uq_work_assignments_ws_id_staff_cat UNIQUE (workspace_id, id, assigned_staff_id, category_id),
  CONSTRAINT fk_work_assignments_department
    FOREIGN KEY (workspace_id, department_id)
    REFERENCES app_core.departments (workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_work_assignments_staff
    FOREIGN KEY (workspace_id, assigned_staff_id)
    REFERENCES app_core.staff_profiles (workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_work_assignments_category
    FOREIGN KEY (workspace_id, category_id)
    REFERENCES app_core.operation_categories (workspace_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_work_assignments_ws_staff_date
  ON app_core.work_assignments (workspace_id, assigned_staff_id, scheduled_date DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_work_assignments_ws_sched_status
  ON app_core.work_assignments (workspace_id, scheduled_date, assignment_status)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_work_assignments_ws_updated
  ON app_core.work_assignments (workspace_id, updated_at DESC);

-- ----------------------------------------------------------------------------
-- 9. work_assignment_target_history (immutable, trigger-maintained)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_core.work_assignment_target_history (
  id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Database-generated global monotonic tie-breaker (zero UUID ordering).
  history_seq           bigint      GENERATED ALWAYS AS IDENTITY NOT NULL UNIQUE,
  workspace_id          uuid        NOT NULL REFERENCES app_core.workspaces(id) ON DELETE RESTRICT,
  work_assignment_id    uuid        NOT NULL,
  revision_no           integer     NOT NULL CHECK (revision_no >= 1),
  target_quantity       numeric     NOT NULL CHECK (target_quantity >= 0),
  effective_from        timestamptz NOT NULL,
  changed_by_profile_id uuid        NOT NULL REFERENCES app_core.profiles(id) ON DELETE RESTRICT,
  change_reason         text        NULL CHECK (change_reason IS NULL OR length(change_reason) <= 500),
  created_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_target_history_ws_assign_rev
    UNIQUE (workspace_id, work_assignment_id, revision_no),
  CONSTRAINT fk_target_history_assignment
    FOREIGN KEY (workspace_id, work_assignment_id)
    REFERENCES app_core.work_assignments (workspace_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_target_history_lookup
  ON app_core.work_assignment_target_history (
    workspace_id, work_assignment_id, effective_from DESC, revision_no DESC, history_seq DESC
  );

-- ----------------------------------------------------------------------------
-- 9b. work_assignment_status_history (immutable, trigger-maintained)
--     Tracks assignment lifecycle transitions (including cancellation time)
--     so historical reports accurately reflect status as of period_end_ts.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_core.work_assignment_status_history (
  id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  history_seq           bigint      GENERATED ALWAYS AS IDENTITY NOT NULL UNIQUE,
  workspace_id          uuid        NOT NULL REFERENCES app_core.workspaces(id) ON DELETE RESTRICT,
  work_assignment_id    uuid        NOT NULL,
  revision_no           integer     NOT NULL CHECK (revision_no >= 1),
  assignment_status     text        NOT NULL CHECK (
    assignment_status IN ('assigned', 'in_progress', 'completed', 'cancelled')
  ),
  effective_from        timestamptz NOT NULL,
  changed_by_profile_id uuid        NOT NULL REFERENCES app_core.profiles(id) ON DELETE RESTRICT,
  change_reason         text        NULL CHECK (change_reason IS NULL OR length(change_reason) <= 500),
  created_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_status_history_ws_assign_rev
    UNIQUE (workspace_id, work_assignment_id, revision_no),
  CONSTRAINT fk_status_history_assignment
    FOREIGN KEY (workspace_id, work_assignment_id)
    REFERENCES app_core.work_assignments (workspace_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_status_history_lookup
  ON app_core.work_assignment_status_history (
    workspace_id, work_assignment_id, effective_from DESC, revision_no DESC, history_seq DESC
  );

-- ----------------------------------------------------------------------------
-- 10. daily_performance_logs (recorded operational execution facts)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_core.daily_performance_logs (
  id                              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Monotonic entry sequence so chronological tie-breaking never uses UUIDs.
  entry_seq                       bigint      GENERATED ALWAYS AS IDENTITY NOT NULL UNIQUE,
  workspace_id                    uuid        NOT NULL REFERENCES app_core.workspaces(id) ON DELETE RESTRICT,
  staff_profile_id                uuid        NOT NULL,
  work_assignment_id              uuid        NULL,
  category_id                     uuid        NOT NULL,
  quality_option_id               uuid        NOT NULL,
  recorded_by_profile_id          uuid        NOT NULL REFERENCES app_core.profiles(id) ON DELETE RESTRICT,
  quarantined_submission_id       uuid        NULL,
  log_date                        date        NOT NULL,
  -- Canonical target snapshot: for assignment-linked logs, copied server-side at
  -- server_received_at (not necessarily the offline time work was performed).
  assigned_target_quantity        numeric     NOT NULL CHECK (assigned_target_quantity >= 0),
  -- Optional untrusted client diagnostic target; never overrides server target.
  client_observed_target_quantity numeric     NULL CHECK (
    client_observed_target_quantity IS NULL OR client_observed_target_quantity >= 0
  ),
  completed_quantity              numeric     NOT NULL CHECK (completed_quantity >= 0),
  -- Optional incremental duration for this entry; NULL when omitted (never coerced to 0).
  work_duration_minutes           integer     NULL CHECK (
    work_duration_minutes IS NULL OR work_duration_minutes >= 0
  ),
  blocker_exception_notes         text        NULL CHECK (
    blocker_exception_notes IS NULL OR length(blocker_exception_notes) <= 2000
  ),
  -- Client timestamp stored separately from server-authoritative receipt timestamp.
  client_recorded_at              timestamptz NULL,
  server_received_at              timestamptz NOT NULL DEFAULT now(),
  version                         integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at                      timestamptz NOT NULL DEFAULT now(),
  updated_at                      timestamptz NOT NULL DEFAULT now(),
  deleted_at                      timestamptz NULL,
  CONSTRAINT uq_daily_performance_logs_ws_id UNIQUE (workspace_id, id),
  -- 2-column FK validates staff belongs to workspace for BOTH ad-hoc and linked logs.
  CONSTRAINT fk_dpl_staff
    FOREIGN KEY (workspace_id, staff_profile_id)
    REFERENCES app_core.staff_profiles (workspace_id, id) ON DELETE RESTRICT,
  -- 4-column MATCH SIMPLE FK enforces assignment ownership + category consistency
  -- AND blocks reassigning or re-categorizing an assignment after logs exist.
  CONSTRAINT fk_dpl_assignment_ownership
    FOREIGN KEY (workspace_id, work_assignment_id, staff_profile_id, category_id)
    REFERENCES app_core.work_assignments (workspace_id, id, assigned_staff_id, category_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_dpl_category
    FOREIGN KEY (workspace_id, category_id)
    REFERENCES app_core.operation_categories (workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_dpl_quality_option
    FOREIGN KEY (workspace_id, quality_option_id)
    REFERENCES app_core.quality_options (workspace_id, id) ON DELETE RESTRICT
);

-- Guarantees a quarantined submission can materialize at most ONE performance log.
CREATE UNIQUE INDEX IF NOT EXISTS uq_dpl_quarantined_submission
  ON app_core.daily_performance_logs (quarantined_submission_id)
  WHERE quarantined_submission_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_dpl_ws_date
  ON app_core.daily_performance_logs (workspace_id, log_date DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_dpl_ws_staff_date
  ON app_core.daily_performance_logs (workspace_id, staff_profile_id, log_date DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_dpl_assignment_active
  ON app_core.daily_performance_logs (workspace_id, work_assignment_id, log_date DESC)
  WHERE work_assignment_id IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_dpl_ws_updated
  ON app_core.daily_performance_logs (workspace_id, updated_at DESC);

-- ----------------------------------------------------------------------------
-- 11. quarantined_log_submissions (server-side expired offline submission review)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_core.quarantined_log_submissions (
  id                              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id                    uuid        NOT NULL REFERENCES app_core.workspaces(id) ON DELETE RESTRICT,
  staff_profile_id                uuid        NOT NULL,
  work_assignment_id              uuid        NULL,
  category_id                     uuid        NOT NULL,
  quality_option_id               uuid        NOT NULL,
  submitted_by_profile_id         uuid        NOT NULL REFERENCES app_core.profiles(id) ON DELETE RESTRICT,
  source_idempotency_key          uuid        NOT NULL,
  log_date                        date        NOT NULL,
  manual_target_quantity          numeric     NULL CHECK (
    manual_target_quantity IS NULL OR manual_target_quantity >= 0
  ),
  client_observed_target_quantity numeric     NULL CHECK (
    client_observed_target_quantity IS NULL OR client_observed_target_quantity >= 0
  ),
  completed_quantity              numeric     NOT NULL CHECK (completed_quantity >= 0),
  work_duration_minutes           integer     NULL CHECK (
    work_duration_minutes IS NULL OR work_duration_minutes >= 0
  ),
  blocker_exception_notes         text        NULL CHECK (
    blocker_exception_notes IS NULL OR length(blocker_exception_notes) <= 2000
  ),
  client_recorded_at              timestamptz NULL,
  server_received_at              timestamptz NOT NULL DEFAULT now(),
  client_clock_skew_flagged       boolean     NOT NULL DEFAULT false,
  quarantine_reason               text        NOT NULL DEFAULT 'grace_window_expired'
                                  CHECK (quarantine_reason IN ('grace_window_expired')),
  status                          text        NOT NULL DEFAULT 'pending_review'
                                  CHECK (status IN ('pending_review', 'approved', 'rejected')),
  resolved_by_profile_id          uuid        NULL REFERENCES app_core.profiles(id) ON DELETE RESTRICT,
  resolved_at                     timestamptz NULL,
  resolution_reason               text        NULL CHECK (
    resolution_reason IS NULL OR length(trim(resolution_reason)) BETWEEN 3 AND 1000
  ),
  resolution_idempotency_key      uuid        NULL,
  resulting_log_id                uuid        NULL,
  version                         integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at                      timestamptz NOT NULL DEFAULT now(),
  updated_at                      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_quarantined_ws_id UNIQUE (workspace_id, id),
  CONSTRAINT uq_quarantined_ws_source_idem UNIQUE (workspace_id, source_idempotency_key),
  CONSTRAINT fk_quarantined_staff
    FOREIGN KEY (workspace_id, staff_profile_id)
    REFERENCES app_core.staff_profiles (workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_quarantined_assignment_ownership
    FOREIGN KEY (workspace_id, work_assignment_id, staff_profile_id, category_id)
    REFERENCES app_core.work_assignments (workspace_id, id, assigned_staff_id, category_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_quarantined_category
    FOREIGN KEY (workspace_id, category_id)
    REFERENCES app_core.operation_categories (workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_quarantined_quality_option
    FOREIGN KEY (workspace_id, quality_option_id)
    REFERENCES app_core.quality_options (workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_quarantined_resulting_log
    FOREIGN KEY (workspace_id, resulting_log_id)
    REFERENCES app_core.daily_performance_logs (workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT chk_quarantined_resolution_consistency CHECK (
    (
      status = 'pending_review'
      AND resolved_by_profile_id IS NULL
      AND resolved_at IS NULL
      AND resolution_reason IS NULL
      AND resolution_idempotency_key IS NULL
      AND resulting_log_id IS NULL
    )
    OR (
      status = 'approved'
      AND resolved_by_profile_id IS NOT NULL
      AND resolved_at IS NOT NULL
      AND resolution_reason IS NOT NULL
      AND length(trim(resolution_reason)) >= 3
      AND resolution_idempotency_key IS NOT NULL
      AND resulting_log_id IS NOT NULL
    )
    OR (
      status = 'rejected'
      AND resolved_by_profile_id IS NOT NULL
      AND resolved_at IS NOT NULL
      AND resolution_reason IS NOT NULL
      AND length(trim(resolution_reason)) >= 3
      AND resolution_idempotency_key IS NOT NULL
      AND resulting_log_id IS NULL
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_quarantined_ws_resolution_idem
  ON app_core.quarantined_log_submissions (workspace_id, resolution_idempotency_key)
  WHERE resolution_idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_quarantined_resulting_log
  ON app_core.quarantined_log_submissions (resulting_log_id)
  WHERE resulting_log_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_quarantined_ws_status_created
  ON app_core.quarantined_log_submissions (workspace_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_quarantined_ws_staff
  ON app_core.quarantined_log_submissions (workspace_id, staff_profile_id, created_at DESC);

-- Close the back-reference FK from daily_performance_logs to quarantined_log_submissions
-- safely after both tables exist.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'fk_dpl_quarantined_submission'
      AND conrelid = 'app_core.daily_performance_logs'::regclass
  ) THEN
    ALTER TABLE app_core.daily_performance_logs
      ADD CONSTRAINT fk_dpl_quarantined_submission
      FOREIGN KEY (workspace_id, quarantined_submission_id)
      REFERENCES app_core.quarantined_log_submissions (workspace_id, id)
      ON DELETE RESTRICT;
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- 12. idempotency_keys (atomic server-side deduplication & payload hash check)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_core.idempotency_keys (
  workspace_id      uuid        NOT NULL REFERENCES app_core.workspaces(id) ON DELETE RESTRICT,
  actor_user_id     uuid        NOT NULL REFERENCES app_core.profiles(id) ON DELETE RESTRICT,
  idempotency_key   uuid        NOT NULL,
  operation_type    text        NOT NULL CHECK (
    operation_type IN ('create', 'update', 'soft_delete', 'resolve_conflict', 'resolve_quarantine')
  ),
  entity_type       text        NOT NULL CHECK (length(trim(entity_type)) BETWEEN 1 AND 80),
  entity_id         uuid        NOT NULL,
  request_hash      text        NOT NULL CHECK (length(request_hash) = 64),
  response_snapshot jsonb       NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  PRIMARY KEY (workspace_id, actor_user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_idempotency_keys_expires_at
  ON app_core.idempotency_keys (expires_at);

-- ----------------------------------------------------------------------------
-- 13. audit_events (immutable, trigger-populated audit trail)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_core.audit_events (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  event_seq       bigint      GENERATED ALWAYS AS IDENTITY NOT NULL UNIQUE,
  workspace_id    uuid        NOT NULL REFERENCES app_core.workspaces(id) ON DELETE RESTRICT,
  actor_user_id   uuid        NULL REFERENCES app_core.profiles(id) ON DELETE RESTRICT,
  entity_type     text        NOT NULL CHECK (length(trim(entity_type)) BETWEEN 1 AND 80),
  entity_id       uuid        NOT NULL,
  action          text        NOT NULL CHECK (length(trim(action)) BETWEEN 1 AND 80),
  reason          text        NULL CHECK (reason IS NULL OR length(reason) <= 1000),
  before_state    jsonb       NULL,
  after_state     jsonb       NULL,
  metadata        jsonb       NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key uuid        NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_events_ws_created
  ON app_core.audit_events (workspace_id, created_at DESC, event_seq DESC);

CREATE INDEX IF NOT EXISTS idx_audit_events_entity
  ON app_core.audit_events (workspace_id, entity_type, entity_id, event_seq DESC);
