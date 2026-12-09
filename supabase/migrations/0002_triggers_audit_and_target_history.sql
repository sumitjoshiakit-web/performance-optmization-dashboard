-- ============================================================================
-- Migration 0002: Database Invariant Triggers, History & Immutable Audit Trail
-- News Blog Floor Operations — Staff Performance Management System
-- ============================================================================
-- All trigger functions live in `app_core`, pin `search_path = pg_catalog,
-- app_core`, and revoke EXECUTE from PUBLIC, anon, and authenticated
-- so they can never be invoked directly over PostgREST or SQL RPCs.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Migration Preflight Validation
--    Because operational tables use FORCE ROW LEVEL SECURITY, the owner of
--    SECURITY DEFINER trigger functions must hold SUPERUSER or BYPASSRLS.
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
              'Role %s must hold SUPERUSER or BYPASSRLS before installing FORCE RLS-dependent SECURITY DEFINER triggers. Never grant BYPASSRLS to authenticated or anon.',
              current_user
            );
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- 1. Validate IANA workspace timezone against pg_catalog.pg_timezone_names
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_core.trg_validate_workspace_timezone()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_timezone_names
    WHERE name = NEW.timezone
  ) THEN
    RAISE EXCEPTION 'invalid_workspace_timezone'
      USING ERRCODE = '22023',
            DETAIL = format('Invalid IANA timezone: %s', NEW.timezone);
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_core.trg_validate_workspace_timezone() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS validate_workspace_timezone ON app_core.workspaces;
CREATE TRIGGER validate_workspace_timezone
  BEFORE INSERT OR UPDATE OF timezone ON app_core.workspaces
  FOR EACH ROW
  EXECUTE FUNCTION app_core.trg_validate_workspace_timezone();

-- ----------------------------------------------------------------------------
-- 1b. Validate role_definitions.permissions values are strictly JSON booleans
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_core.trg_validate_role_permissions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
DECLARE
  v_bad_key text;
BEGIN
  IF NEW.permissions IS NULL OR jsonb_typeof(NEW.permissions) <> 'object' THEN
    RAISE EXCEPTION 'invalid_role_permissions_format'
      USING ERRCODE = '22023',
            DETAIL = 'role_definitions.permissions must be a JSON object of boolean values.';
  END IF;

  SELECT kv.k
  INTO v_bad_key
  FROM jsonb_each(NEW.permissions) AS kv(k, v)
  WHERE jsonb_typeof(kv.v) <> 'boolean'
  LIMIT 1;

  IF v_bad_key IS NOT NULL THEN
    RAISE EXCEPTION 'invalid_role_permissions_format'
      USING ERRCODE = '22023',
            DETAIL = format('Permission key "%s" must have a JSON boolean value.', v_bad_key);
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_core.trg_validate_role_permissions() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS validate_role_permissions ON app_core.role_definitions;
CREATE TRIGGER validate_role_permissions
  BEFORE INSERT OR UPDATE OF permissions ON app_core.role_definitions
  FOR EACH ROW
  EXECUTE FUNCTION app_core.trg_validate_role_permissions();

-- ----------------------------------------------------------------------------
-- 1b-ii. Prevent archiving a role_definition while active staff_profiles still
--        reference it (DEFERRABLE INITIALLY DEFERRED so an atomic same-tx
--        reassignment + archival succeeds cleanly).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_core.trg_assert_no_active_staff_on_archived_role()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
BEGIN
  IF NEW.deleted_at IS NOT NULL AND EXISTS (
    SELECT 1
    FROM app_core.staff_profiles sp
    WHERE sp.workspace_id = NEW.workspace_id
      AND sp.role_definition_id = NEW.id
      AND sp.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'role_definition_in_use_by_active_staff'
      USING ERRCODE = 'P0001',
            DETAIL = format(
              'Role definition %s cannot be archived while active staff_profiles still reference it.',
              NEW.id
            );
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION app_core.trg_assert_no_active_staff_on_archived_role() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS assert_no_active_staff_on_archived_role ON app_core.role_definitions;
CREATE CONSTRAINT TRIGGER assert_no_active_staff_on_archived_role
  AFTER UPDATE OF deleted_at ON app_core.role_definitions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION app_core.trg_assert_no_active_staff_on_archived_role();

-- ----------------------------------------------------------------------------
-- 1c. Enforce profiles.id, profiles.created_at, and profiles.email immutability
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_core.trg_enforce_profile_immutability()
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

  IF OLD.id IS DISTINCT FROM NEW.id
     OR OLD.created_at IS DISTINCT FROM NEW.created_at THEN
    RAISE EXCEPTION 'profile_identity_immutable'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.email IS DISTINCT FROM NEW.email THEN
    RAISE EXCEPTION 'profile_email_immutable'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_core.trg_enforce_profile_immutability() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_profile_immutability ON app_core.profiles;
CREATE TRIGGER enforce_profile_immutability
  BEFORE UPDATE ON app_core.profiles
  FOR EACH ROW
  EXECUTE FUNCTION app_core.trg_enforce_profile_immutability();

-- ----------------------------------------------------------------------------
-- 2. Enforce daily_performance_logs date, retroactive linkage, category
--    alignment & immutability
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_core.trg_enforce_daily_log_invariants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
DECLARE
  v_ws_tz            text;
  v_ws_today         date;
  v_assign_created   timestamptz;
  v_assign_category  uuid;
BEGIN
  SELECT w.timezone
  INTO v_ws_tz
  FROM app_core.workspaces w
  WHERE w.id = NEW.workspace_id;

  IF v_ws_tz IS NULL THEN
    RAISE EXCEPTION 'workspace_not_found' USING ERRCODE = '23503';
  END IF;

  -- Strictly evaluate "today" using server-authoritative time, never client time.
  -- On UPDATE (e.g., supervisor historical log_date correction), compare against
  -- GREATEST(server_received_at, now()) so valid corrections up to current
  -- workspace today are not blocked by an older immutable server_received_at.
  IF TG_OP = 'UPDATE' THEN
    v_ws_today := (GREATEST(COALESCE(NEW.server_received_at, now()), now()) AT TIME ZONE v_ws_tz)::date;
  ELSE
    v_ws_today := (COALESCE(NEW.server_received_at, now()) AT TIME ZONE v_ws_tz)::date;
  END IF;

  IF NEW.log_date > v_ws_today THEN
    RAISE EXCEPTION 'future_log_date_not_allowed'
      USING ERRCODE = '22023',
            DETAIL = format('log_date %s exceeds workspace date %s', NEW.log_date, v_ws_today);
  END IF;

  -- Approved Decision #2 & Category Consistency:
  -- Prevent retroactive linkage to assignments created after log_date, and
  -- enforce category_id alignment with the linked work_assignment.
  IF NEW.work_assignment_id IS NOT NULL THEN
    SELECT wa.created_at, wa.category_id
    INTO v_assign_created, v_assign_category
    FROM app_core.work_assignments wa
    WHERE wa.workspace_id = NEW.workspace_id
      AND wa.id = NEW.work_assignment_id;

    IF v_assign_created IS NULL THEN
      RAISE EXCEPTION 'work_assignment_not_found' USING ERRCODE = '23503';
    END IF;

    IF NEW.category_id IS DISTINCT FROM v_assign_category THEN
      RAISE EXCEPTION 'assignment_category_mismatch'
        USING ERRCODE = '22023',
              DETAIL = format(
                'Log category %s does not match assignment category %s',
                NEW.category_id, v_assign_category
              );
    END IF;

    IF NEW.log_date < (v_assign_created AT TIME ZONE v_ws_tz)::date THEN
      RAISE EXCEPTION 'retroactive_assignment_linkage_not_allowed'
        USING ERRCODE = '22023',
              DETAIL = format(
                'log_date %s precedes assignment creation date %s',
                NEW.log_date, (v_assign_created AT TIME ZONE v_ws_tz)::date
              );
    END IF;
  END IF;

  -- Protect provenance and canonical historical snapshot on UPDATE.
  IF TG_OP = 'UPDATE' THEN
    IF OLD.work_assignment_id IS DISTINCT FROM NEW.work_assignment_id THEN
      RAISE EXCEPTION 'log_assignment_link_immutable' USING ERRCODE = '42501';
    END IF;

    IF NEW.work_assignment_id IS NOT NULL
       AND OLD.assigned_target_quantity IS DISTINCT FROM NEW.assigned_target_quantity THEN
      RAISE EXCEPTION 'historical_target_snapshot_immutable' USING ERRCODE = '42501';
    END IF;

    IF OLD.server_received_at IS DISTINCT FROM NEW.server_received_at
       OR OLD.recorded_by_profile_id IS DISTINCT FROM NEW.recorded_by_profile_id
       OR OLD.quarantined_submission_id IS DISTINCT FROM NEW.quarantined_submission_id THEN
      RAISE EXCEPTION 'log_provenance_immutable' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_core.trg_enforce_daily_log_invariants() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_daily_log_invariants ON app_core.daily_performance_logs;
CREATE TRIGGER enforce_daily_log_invariants
  BEFORE INSERT OR UPDATE ON app_core.daily_performance_logs
  FOR EACH ROW
  EXECUTE FUNCTION app_core.trg_enforce_daily_log_invariants();

-- ----------------------------------------------------------------------------
-- 3. Enforce quarantined_log_submissions date, linkage, category & immutability
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_core.trg_enforce_quarantine_invariants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
DECLARE
  v_ws_tz           text;
  v_ws_today        date;
  v_assign_created  timestamptz;
  v_assign_category uuid;
BEGIN
  SELECT w.timezone
  INTO v_ws_tz
  FROM app_core.workspaces w
  WHERE w.id = NEW.workspace_id;

  IF v_ws_tz IS NULL THEN
    RAISE EXCEPTION 'workspace_not_found' USING ERRCODE = '23503';
  END IF;

  v_ws_today := (COALESCE(NEW.server_received_at, now()) AT TIME ZONE v_ws_tz)::date;

  IF NEW.log_date > v_ws_today THEN
    RAISE EXCEPTION 'future_log_date_not_allowed'
      USING ERRCODE = '22023',
            DETAIL = format('log_date %s exceeds workspace date %s', NEW.log_date, v_ws_today);
  END IF;

  IF NEW.work_assignment_id IS NOT NULL THEN
    SELECT wa.created_at, wa.category_id
    INTO v_assign_created, v_assign_category
    FROM app_core.work_assignments wa
    WHERE wa.workspace_id = NEW.workspace_id
      AND wa.id = NEW.work_assignment_id;

    IF v_assign_created IS NULL THEN
      RAISE EXCEPTION 'work_assignment_not_found' USING ERRCODE = '23503';
    END IF;

    IF NEW.category_id IS DISTINCT FROM v_assign_category THEN
      RAISE EXCEPTION 'assignment_category_mismatch'
        USING ERRCODE = '22023',
              DETAIL = format(
                'Quarantined log category %s does not match assignment category %s',
                NEW.category_id, v_assign_category
              );
    END IF;

    IF NEW.log_date < (v_assign_created AT TIME ZONE v_ws_tz)::date THEN
      RAISE EXCEPTION 'retroactive_assignment_linkage_not_allowed'
        USING ERRCODE = '22023',
              DETAIL = format(
                'log_date %s precedes assignment creation date %s',
                NEW.log_date, (v_assign_created AT TIME ZONE v_ws_tz)::date
              );
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status <> 'pending_review' THEN
      RAISE EXCEPTION 'quarantined_submission_already_resolved' USING ERRCODE = '42501';
    END IF;

    -- Original submitted operational facts are immutable once quarantined.
    IF OLD.workspace_id IS DISTINCT FROM NEW.workspace_id
       OR OLD.staff_profile_id IS DISTINCT FROM NEW.staff_profile_id
       OR OLD.work_assignment_id IS DISTINCT FROM NEW.work_assignment_id
       OR OLD.category_id IS DISTINCT FROM NEW.category_id
       OR OLD.quality_option_id IS DISTINCT FROM NEW.quality_option_id
       OR OLD.submitted_by_profile_id IS DISTINCT FROM NEW.submitted_by_profile_id
       OR OLD.source_idempotency_key IS DISTINCT FROM NEW.source_idempotency_key
       OR OLD.log_date IS DISTINCT FROM NEW.log_date
       OR OLD.manual_target_quantity IS DISTINCT FROM NEW.manual_target_quantity
       OR OLD.client_observed_target_quantity IS DISTINCT FROM NEW.client_observed_target_quantity
       OR OLD.completed_quantity IS DISTINCT FROM NEW.completed_quantity
       OR OLD.work_duration_minutes IS DISTINCT FROM NEW.work_duration_minutes
       OR OLD.blocker_exception_notes IS DISTINCT FROM NEW.blocker_exception_notes
       OR OLD.client_recorded_at IS DISTINCT FROM NEW.client_recorded_at
       OR OLD.server_received_at IS DISTINCT FROM NEW.server_received_at
       OR OLD.quarantine_reason IS DISTINCT FROM NEW.quarantine_reason THEN
      RAISE EXCEPTION 'quarantined_submission_payload_immutable' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_core.trg_enforce_quarantine_invariants() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_quarantine_invariants ON app_core.quarantined_log_submissions;
CREATE TRIGGER enforce_quarantine_invariants
  BEFORE INSERT OR UPDATE ON app_core.quarantined_log_submissions
  FOR EACH ROW
  EXECUTE FUNCTION app_core.trg_enforce_quarantine_invariants();

-- ----------------------------------------------------------------------------
-- 4. work_assignment_target_history lifecycle triggers (append-only, monotonic)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_core.trg_record_assignment_target_history_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
BEGIN
  INSERT INTO app_core.work_assignment_target_history (
    workspace_id,
    work_assignment_id,
    revision_no,
    target_quantity,
    effective_from,
    changed_by_profile_id,
    change_reason
  ) VALUES (
    NEW.workspace_id,
    NEW.id,
    1,
    NEW.target_quantity,
    NEW.created_at,
    NEW.assigned_by_profile_id,
    COALESCE(NULLIF(trim(current_setting('app.change_reason', true)), ''), 'initial_assignment_target')
  );

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_core.trg_record_assignment_target_history_insert() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS record_assignment_target_history_insert ON app_core.work_assignments;
CREATE TRIGGER record_assignment_target_history_insert
  AFTER INSERT ON app_core.work_assignments
  FOR EACH ROW
  EXECUTE FUNCTION app_core.trg_record_assignment_target_history_insert();

CREATE OR REPLACE FUNCTION app_core.trg_record_assignment_target_history_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
DECLARE
  v_next_rev            integer;
  v_prev_effective_from timestamptz;
  v_effective_from      timestamptz;
  v_actor               uuid;
BEGIN
  -- Serialized cleanly by PostgreSQL's exclusive row lock on the updated work_assignments row.
  -- Clamp effective_from monotonically against the previous revision so concurrent
  -- updates can never move effective_from backwards.
  SELECT COALESCE(MAX(h.revision_no), 0) + 1, MAX(h.effective_from)
  INTO v_next_rev, v_prev_effective_from
  FROM app_core.work_assignment_target_history h
  WHERE h.workspace_id = NEW.workspace_id
    AND h.work_assignment_id = NEW.id;

  v_effective_from := GREATEST(
    COALESCE(NEW.updated_at, clock_timestamp()),
    COALESCE(v_prev_effective_from, '-infinity'::timestamptz)
  );

  v_actor := COALESCE(auth.uid(), NEW.assigned_by_profile_id);

  INSERT INTO app_core.work_assignment_target_history (
    workspace_id,
    work_assignment_id,
    revision_no,
    target_quantity,
    effective_from,
    changed_by_profile_id,
    change_reason
  ) VALUES (
    NEW.workspace_id,
    NEW.id,
    v_next_rev,
    NEW.target_quantity,
    v_effective_from,
    v_actor,
    NULLIF(trim(COALESCE(current_setting('app.change_reason', true), '')), '')
  );

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_core.trg_record_assignment_target_history_update() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS record_assignment_target_history_update ON app_core.work_assignments;
CREATE TRIGGER record_assignment_target_history_update
  AFTER UPDATE ON app_core.work_assignments
  FOR EACH ROW
  WHEN (OLD.target_quantity IS DISTINCT FROM NEW.target_quantity)
  EXECUTE FUNCTION app_core.trg_record_assignment_target_history_update();

-- Commit-time mandatory check: impossible to commit a work_assignment without revision_no = 1.
CREATE OR REPLACE FUNCTION app_core.trg_assert_initial_target_history()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM app_core.work_assignment_target_history h
    WHERE h.workspace_id = NEW.workspace_id
      AND h.work_assignment_id = NEW.id
      AND h.revision_no = 1
  ) THEN
    RAISE EXCEPTION 'missing_initial_assignment_target_history'
      USING ERRCODE = 'P0001',
            DETAIL = format('Assignment %s lacks mandatory revision_no = 1 target history.', NEW.id);
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION app_core.trg_assert_initial_target_history() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS assert_initial_target_history ON app_core.work_assignments;
CREATE CONSTRAINT TRIGGER assert_initial_target_history
  AFTER INSERT ON app_core.work_assignments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION app_core.trg_assert_initial_target_history();

-- ----------------------------------------------------------------------------
-- 4b. work_assignment_status_history lifecycle triggers (append-only, monotonic)
--     Preserves exact assignment cancellation/transition timestamps so
--     historical reports evaluate status as of period_end_ts.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_core.trg_record_assignment_status_history_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
BEGIN
  INSERT INTO app_core.work_assignment_status_history (
    workspace_id,
    work_assignment_id,
    revision_no,
    assignment_status,
    effective_from,
    changed_by_profile_id,
    change_reason
  ) VALUES (
    NEW.workspace_id,
    NEW.id,
    1,
    NEW.assignment_status,
    NEW.created_at,
    NEW.assigned_by_profile_id,
    COALESCE(NULLIF(trim(current_setting('app.change_reason', true)), ''), 'initial_assignment_status')
  );

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_core.trg_record_assignment_status_history_insert() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS record_assignment_status_history_insert ON app_core.work_assignments;
CREATE TRIGGER record_assignment_status_history_insert
  AFTER INSERT ON app_core.work_assignments
  FOR EACH ROW
  EXECUTE FUNCTION app_core.trg_record_assignment_status_history_insert();

CREATE OR REPLACE FUNCTION app_core.trg_record_assignment_status_history_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
DECLARE
  v_next_rev            integer;
  v_prev_effective_from timestamptz;
  v_effective_from      timestamptz;
  v_actor               uuid;
BEGIN
  SELECT COALESCE(MAX(h.revision_no), 0) + 1, MAX(h.effective_from)
  INTO v_next_rev, v_prev_effective_from
  FROM app_core.work_assignment_status_history h
  WHERE h.workspace_id = NEW.workspace_id
    AND h.work_assignment_id = NEW.id;

  v_effective_from := GREATEST(
    COALESCE(NEW.updated_at, clock_timestamp()),
    COALESCE(v_prev_effective_from, '-infinity'::timestamptz)
  );

  v_actor := COALESCE(auth.uid(), NEW.assigned_by_profile_id);

  INSERT INTO app_core.work_assignment_status_history (
    workspace_id,
    work_assignment_id,
    revision_no,
    assignment_status,
    effective_from,
    changed_by_profile_id,
    change_reason
  ) VALUES (
    NEW.workspace_id,
    NEW.id,
    v_next_rev,
    NEW.assignment_status,
    v_effective_from,
    v_actor,
    NULLIF(trim(COALESCE(current_setting('app.change_reason', true), '')), '')
  );

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_core.trg_record_assignment_status_history_update() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS record_assignment_status_history_update ON app_core.work_assignments;
CREATE TRIGGER record_assignment_status_history_update
  AFTER UPDATE ON app_core.work_assignments
  FOR EACH ROW
  WHEN (OLD.assignment_status IS DISTINCT FROM NEW.assignment_status)
  EXECUTE FUNCTION app_core.trg_record_assignment_status_history_update();

CREATE OR REPLACE FUNCTION app_core.trg_assert_initial_status_history()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM app_core.work_assignment_status_history h
    WHERE h.workspace_id = NEW.workspace_id
      AND h.work_assignment_id = NEW.id
      AND h.revision_no = 1
  ) THEN
    RAISE EXCEPTION 'missing_initial_assignment_status_history'
      USING ERRCODE = 'P0001',
            DETAIL = format('Assignment %s lacks mandatory revision_no = 1 status history.', NEW.id);
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION app_core.trg_assert_initial_status_history() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS assert_initial_status_history ON app_core.work_assignments;
CREATE CONSTRAINT TRIGGER assert_initial_status_history
  AFTER INSERT ON app_core.work_assignments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION app_core.trg_assert_initial_status_history();

-- ----------------------------------------------------------------------------
-- 4c. Database-level immutability guards on audit_events, target_history &
--     status_history (blocks UPDATE and DELETE even for privileged roles)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_core.trg_block_immutable_history_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
BEGIN
  RAISE EXCEPTION 'immutable_table_modification_forbidden'
    USING ERRCODE = '42501',
          DETAIL = format('%s is forbidden on immutable table app_core.%s', TG_OP, TG_TABLE_NAME);
END;
$$;

REVOKE ALL ON FUNCTION app_core.trg_block_immutable_history_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS block_audit_events_mutation ON app_core.audit_events;
CREATE TRIGGER block_audit_events_mutation
  BEFORE UPDATE OR DELETE ON app_core.audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app_core.trg_block_immutable_history_mutation();

DROP TRIGGER IF EXISTS block_target_history_mutation ON app_core.work_assignment_target_history;
CREATE TRIGGER block_target_history_mutation
  BEFORE UPDATE OR DELETE ON app_core.work_assignment_target_history
  FOR EACH ROW
  EXECUTE FUNCTION app_core.trg_block_immutable_history_mutation();

DROP TRIGGER IF EXISTS block_status_history_mutation ON app_core.work_assignment_status_history;
CREATE TRIGGER block_status_history_mutation
  BEFORE UPDATE OR DELETE ON app_core.work_assignment_status_history
  FOR EACH ROW
  EXECUTE FUNCTION app_core.trg_block_immutable_history_mutation();

-- ----------------------------------------------------------------------------
-- 5. Immutable audit_events trigger (captures all workspace operational mutations)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_core.trg_record_audit_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
DECLARE
  v_new          jsonb := to_jsonb(NEW);
  v_old          jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE NULL END;
  v_workspace_id uuid;
  v_entity_id    uuid;
  v_action       text;
  v_reason       text;
  v_idem_raw     text;
  v_idem_key     uuid;
  v_meta_raw     text;
  v_metadata     jsonb := '{}'::jsonb;
BEGIN
  v_entity_id := (v_new ->> 'id')::uuid;
  v_workspace_id := CASE
    WHEN TG_TABLE_NAME = 'workspaces' THEN v_entity_id
    ELSE (v_new ->> 'workspace_id')::uuid
  END;

  IF TG_TABLE_NAME = 'quarantined_log_submissions' THEN
    IF TG_OP = 'INSERT' THEN
      v_action := 'quarantine_created';
    ELSIF (v_new ->> 'status') = 'approved' THEN
      v_action := 'quarantine_approved';
    ELSIF (v_new ->> 'status') = 'rejected' THEN
      v_action := 'quarantine_rejected';
    ELSE
      v_action := 'update';
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    v_action := 'create';
  ELSIF (v_old ->> 'deleted_at') IS NULL AND (v_new ->> 'deleted_at') IS NOT NULL THEN
    v_action := 'soft_delete';
  ELSE
    v_action := 'update';
  END IF;

  v_reason := NULLIF(trim(COALESCE(current_setting('app.audit_reason', true), '')), '');
  IF v_reason IS NULL AND TG_TABLE_NAME = 'quarantined_log_submissions' THEN
    v_reason := NULLIF(trim(COALESCE(v_new ->> 'resolution_reason', '')), '');
  END IF;

  v_idem_raw := NULLIF(trim(COALESCE(current_setting('app.idempotency_key', true), '')), '');
  IF v_idem_raw IS NOT NULL THEN
    v_idem_key := v_idem_raw::uuid;
  END IF;

  v_meta_raw := NULLIF(trim(COALESCE(current_setting('app.audit_metadata', true), '')), '');
  IF v_meta_raw IS NOT NULL THEN
    v_metadata := v_meta_raw::jsonb;
  END IF;

  INSERT INTO app_core.audit_events (
    workspace_id,
    actor_user_id,
    entity_type,
    entity_id,
    action,
    reason,
    before_state,
    after_state,
    metadata,
    idempotency_key
  ) VALUES (
    v_workspace_id,
    auth.uid(),
    TG_TABLE_NAME,
    v_entity_id,
    v_action,
    v_reason,
    v_old,
    v_new,
    v_metadata,
    v_idem_key
  );

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_core.trg_record_audit_event() FROM PUBLIC, anon, authenticated;

-- Attach immutable audit trigger to every workspace-scoped mutable table.
DROP TRIGGER IF EXISTS audit_workspaces ON app_core.workspaces;
CREATE TRIGGER audit_workspaces
  AFTER INSERT OR UPDATE ON app_core.workspaces
  FOR EACH ROW EXECUTE FUNCTION app_core.trg_record_audit_event();

DROP TRIGGER IF EXISTS audit_role_definitions ON app_core.role_definitions;
CREATE TRIGGER audit_role_definitions
  AFTER INSERT OR UPDATE ON app_core.role_definitions
  FOR EACH ROW EXECUTE FUNCTION app_core.trg_record_audit_event();

DROP TRIGGER IF EXISTS audit_departments ON app_core.departments;
CREATE TRIGGER audit_departments
  AFTER INSERT OR UPDATE ON app_core.departments
  FOR EACH ROW EXECUTE FUNCTION app_core.trg_record_audit_event();

DROP TRIGGER IF EXISTS audit_operation_categories ON app_core.operation_categories;
CREATE TRIGGER audit_operation_categories
  AFTER INSERT OR UPDATE ON app_core.operation_categories
  FOR EACH ROW EXECUTE FUNCTION app_core.trg_record_audit_event();

DROP TRIGGER IF EXISTS audit_quality_options ON app_core.quality_options;
CREATE TRIGGER audit_quality_options
  AFTER INSERT OR UPDATE ON app_core.quality_options
  FOR EACH ROW EXECUTE FUNCTION app_core.trg_record_audit_event();

DROP TRIGGER IF EXISTS audit_staff_profiles ON app_core.staff_profiles;
CREATE TRIGGER audit_staff_profiles
  AFTER INSERT OR UPDATE ON app_core.staff_profiles
  FOR EACH ROW EXECUTE FUNCTION app_core.trg_record_audit_event();

DROP TRIGGER IF EXISTS audit_work_assignments ON app_core.work_assignments;
CREATE TRIGGER audit_work_assignments
  AFTER INSERT OR UPDATE ON app_core.work_assignments
  FOR EACH ROW EXECUTE FUNCTION app_core.trg_record_audit_event();

DROP TRIGGER IF EXISTS audit_daily_performance_logs ON app_core.daily_performance_logs;
CREATE TRIGGER audit_daily_performance_logs
  AFTER INSERT OR UPDATE ON app_core.daily_performance_logs
  FOR EACH ROW EXECUTE FUNCTION app_core.trg_record_audit_event();

DROP TRIGGER IF EXISTS audit_quarantined_log_submissions ON app_core.quarantined_log_submissions;
CREATE TRIGGER audit_quarantined_log_submissions
  AFTER INSERT OR UPDATE ON app_core.quarantined_log_submissions
  FOR EACH ROW EXECUTE FUNCTION app_core.trg_record_audit_event();

-- ----------------------------------------------------------------------------
-- 6. Dedicated audit event when client_observed_target_quantity != server target
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_core.trg_audit_target_snapshot_mismatch()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_core
AS $$
DECLARE
  v_idem_raw text;
  v_idem_key uuid;
BEGIN
  v_idem_raw := NULLIF(trim(COALESCE(current_setting('app.idempotency_key', true), '')), '');
  IF v_idem_raw IS NOT NULL THEN
    v_idem_key := v_idem_raw::uuid;
  END IF;

  INSERT INTO app_core.audit_events (
    workspace_id,
    actor_user_id,
    entity_type,
    entity_id,
    action,
    reason,
    before_state,
    after_state,
    metadata,
    idempotency_key
  ) VALUES (
    NEW.workspace_id,
    COALESCE(auth.uid(), NEW.recorded_by_profile_id),
    'daily_performance_logs',
    NEW.id,
    'target_snapshot_mismatch',
    'Client-observed assignment target differed from server authoritative target at server_received_at',
    NULL,
    NULL,
    jsonb_build_object(
      'work_assignment_id', NEW.work_assignment_id,
      'canonical_server_target_quantity', NEW.assigned_target_quantity,
      'client_observed_target_quantity', NEW.client_observed_target_quantity,
      'client_recorded_at', NEW.client_recorded_at,
      'server_received_at', NEW.server_received_at
    ),
    v_idem_key
  );

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_core.trg_audit_target_snapshot_mismatch() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS audit_target_snapshot_mismatch ON app_core.daily_performance_logs;
CREATE TRIGGER audit_target_snapshot_mismatch
  AFTER INSERT ON app_core.daily_performance_logs
  FOR EACH ROW
  WHEN (
    NEW.work_assignment_id IS NOT NULL
    AND NEW.client_observed_target_quantity IS NOT NULL
    AND NEW.client_observed_target_quantity IS DISTINCT FROM NEW.assigned_target_quantity
  )
  EXECUTE FUNCTION app_core.trg_audit_target_snapshot_mismatch();
