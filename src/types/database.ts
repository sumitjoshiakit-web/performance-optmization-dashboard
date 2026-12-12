export type EmploymentStatus = 'active' | 'on_leave' | 'inactive';
export type AssignmentStatus = 'assigned' | 'in_progress' | 'completed' | 'cancelled';
export type QuarantineStatus = 'pending_review' | 'approved' | 'rejected';
export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';

export type PermissionKey =
  | 'can_view_workspace_logs'
  | 'can_manage_workspace_logs'
  | 'can_manage_assignments'
  | 'can_resolve_quarantine'
  | 'can_manage_staff'
  | 'can_configure_workspace'
  | 'can_export_reports';

export type RolePermissions = Record<PermissionKey, boolean>;

export interface WorkspaceRow {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface ProfileRow {
  id: string;
  email: string;
  full_name: string;
  default_workspace_id: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface RoleDefinitionRow {
  id: string;
  workspace_id: string;
  role_key: string;
  display_name: string;
  permissions: RolePermissions;
  is_system_default: boolean;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface DepartmentRow {
  id: string;
  workspace_id: string;
  name: string;
  code: string;
  is_active: boolean;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface OperationCategoryRow {
  id: string;
  workspace_id: string;
  name: string;
  unit_label: string;
  is_active: boolean;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface QualityOptionRow {
  id: string;
  workspace_id: string;
  code: string;
  label: string;
  is_exception_flag: boolean;
  sort_order: number;
  is_active: boolean;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface StaffProfileRow {
  id: string;
  workspace_id: string;
  profile_id: string | null;
  department_id: string;
  role_definition_id: string;
  employee_code: string;
  display_name: string;
  employment_status: EmploymentStatus;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface StaffInvitationRow {
  id: string;
  workspace_id: string;
  staff_profile_id: string;
  invited_email: string;
  status: InvitationStatus;
  expires_at: string;
  invited_by_profile_id: string;
  accepted_by_profile_id: string | null;
  accepted_at: string | null;
  revoked_by_profile_id: string | null;
  revoked_at: string | null;
  revoke_reason: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface InvitationPreview {
  invitation_id: string;
  workspace_id: string;
  workspace_name: string;
  workspace_timezone: string;
  staff_profile_id: string;
  staff_display_name: string;
  employee_code: string;
  department_name: string;
  role_display_name: string;
  invited_email: string;
  expires_at: string;
}

export interface CreateInvitationResponse {
  status: 'created';
  invitation: {
    id: string;
    workspace_id: string;
    staff_profile_id: string;
    invited_email: string;
    status: InvitationStatus;
    expires_at: string;
    invited_by_profile_id: string;
    version: number;
    created_at: string;
  };
  accept_url: string;
  email_delivery: 'auth_invite_sent' | 'existing_account_use_link' | 'manual_link_required';
}

export interface RevokeInvitationResponse {
  status: 'revoked';
  invitation_id: string;
  version: number;
}

export interface AcceptInvitationResponse {
  status: 'accepted';
  invitation_id: string;
  workspace_id: string;
  workspace_name: string;
  staff_profile_id: string;
  role_display_name: string;
}

export interface WorkAssignmentRow {
  id: string;
  workspace_id: string;
  department_id: string;
  assigned_staff_id: string;
  category_id: string;
  assigned_by_profile_id: string;
  title: string;
  description: string | null;
  target_quantity: number;
  scheduled_date: string;
  due_date: string | null;
  assignment_status: AssignmentStatus;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface WorkAssignmentTargetHistoryRow {
  id: string;
  history_seq: number;
  workspace_id: string;
  work_assignment_id: string;
  revision_no: number;
  target_quantity: number;
  effective_from: string;
  changed_by_profile_id: string | null;
  change_reason: string | null;
  created_at: string;
}

export interface WorkAssignmentStatusHistoryRow {
  id: string;
  history_seq: number;
  workspace_id: string;
  work_assignment_id: string;
  revision_no: number;
  assignment_status: AssignmentStatus;
  effective_from: string;
  changed_by_profile_id: string | null;
  change_reason: string | null;
  created_at: string;
}

export interface DailyPerformanceLogRow {
  id: string;
  entry_seq: number;
  workspace_id: string;
  staff_profile_id: string;
  work_assignment_id: string | null;
  category_id: string;
  quality_option_id: string;
  recorded_by_profile_id: string;
  quarantined_submission_id: string | null;
  log_date: string;
  assigned_target_quantity: number;
  client_observed_target_quantity: number | null;
  completed_quantity: number;
  work_duration_minutes: number | null;
  blocker_exception_notes: string | null;
  client_recorded_at: string | null;
  server_received_at: string;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface QuarantinedLogSubmissionRow {
  id: string;
  workspace_id: string;
  staff_profile_id: string;
  work_assignment_id: string | null;
  category_id: string;
  quality_option_id: string;
  submitted_by_profile_id: string;
  source_idempotency_key: string;
  log_date: string;
  manual_target_quantity: number | null;
  client_observed_target_quantity: number | null;
  completed_quantity: number;
  work_duration_minutes: number | null;
  blocker_exception_notes: string | null;
  client_recorded_at: string | null;
  server_received_at: string;
  client_clock_skew_flagged: boolean;
  quarantine_reason: string;
  status: QuarantineStatus;
  resolved_by_profile_id: string | null;
  resolved_at: string | null;
  resolution_reason: string | null;
  resolution_idempotency_key: string | null;
  resulting_log_id: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface AuditEventRow {
  id: string;
  event_seq: number;
  workspace_id: string;
  actor_user_id: string | null;
  entity_type: string;
  entity_id: string;
  action: string;
  reason: string | null;
  before_state: Record<string, unknown> | null;
  after_state: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
  idempotency_key: string | null;
  created_at: string;
}

export type OutboxOperationType = 'create' | 'update' | 'soft_delete';

export type OutboxEntityType =
  | 'daily_performance_logs'
  | 'work_assignments'
  | 'staff_profiles'
  | 'departments'
  | 'operation_categories'
  | 'quality_options'
  | 'role_definitions'
  | 'workspaces';

export interface OutboxMutationCommitted {
  status: 'committed';
  entity_type: OutboxEntityType;
  entity_id: string;
  version: number;
  client_clock_skew_flagged?: boolean;
  record: Record<string, unknown>;
}

export interface OutboxMutationDeduplicated {
  status: 'deduplicated';
  idempotency_key: string;
  original_response: OutboxMutationResponse;
}

export interface OutboxMutationConflict {
  status: 'conflict';
  entity_type: OutboxEntityType;
  entity_id: string;
  expected_version: number;
  server_version: number;
  server_snapshot: Record<string, unknown>;
}

export interface OutboxMutationQuarantined {
  status: 'quarantined';
  reason: string;
  quarantine_id: string;
  client_clock_skew_flagged: boolean;
  quarantine_record: QuarantinedLogSubmissionRow;
}

export type OutboxMutationResponse =
  | OutboxMutationCommitted
  | OutboxMutationDeduplicated
  | OutboxMutationConflict
  | OutboxMutationQuarantined;

export interface ConflictResolutionAcceptedServer {
  status: 'accepted_server';
  entity_type: 'daily_performance_logs' | 'work_assignments';
  entity_id: string;
  server_snapshot: Record<string, unknown>;
}

export type ConflictResolutionResponse =
  | ConflictResolutionAcceptedServer
  | OutboxMutationResponse;

export interface QuarantineResolutionResponse {
  status: 'committed' | 'deduplicated' | 'conflict';
  decision?: 'approve' | 'reject';
  quarantine_record?: QuarantinedLogSubmissionRow;
  resulting_log?: DailyPerformanceLogRow | null;
  original_response?: QuarantineResolutionResponse;
  server_version?: number;
  server_snapshot?: QuarantinedLogSubmissionRow;
}

export interface AssignmentProgressRow {
  work_assignment_id: string;
  title: string;
  assignment_status: AssignmentStatus;
  scheduled_date: string;
  due_date: string | null;
  assigned_staff_id: string;
  staff_display_name: string;
  department_id: string;
  department_name: string;
  category_id: string;
  category_name: string;
  unit_label: string;
  current_assignment_target: number;
  cumulative_completed_qty: number;
  logs_count: number;
  target_revision_count: number;
  completion_percentage: number | null;
}

export interface ReportQualityBreakdownItem {
  quality_option_id: string;
  code: string;
  label: string;
  is_exception_flag: boolean;
  log_count: number;
}

export interface ReportAssignmentRow {
  work_assignment_id: string;
  title: string;
  is_archived: boolean;
  assignment_status: AssignmentStatus;
  period_effective_status: AssignmentStatus;
  scheduled_date: string;
  due_date: string | null;
  staff_profile_id: string;
  staff_display_name: string;
  department_id: string;
  department_name: string;
  category_id: string;
  category_name: string;
  unit_label: string;
  period_effective_target: number;
  period_effective_revision_no: number;
  current_assignment_target: number;
  latest_log_target_snapshot: number | null;
  period_completed_quantity: number;
  period_logs_count: number;
  period_completion_percentage: number | null;
}

export interface PerformanceReportResponse {
  workspace_id: string;
  workspace_timezone: string;
  start_date: string;
  end_date: string;
  period_end_ts: string;
  in_period_assignments_count: number;
  logged_assignments_count: number;
  unlogged_assignments_count: number;
  total_logs_count: number;
  adhoc_logs_count: number;
  assignment_target_total: number;
  adhoc_target_total: number;
  combined_target_total: number | null;
  total_completed_quantity: number;
  completion_percentage: number | null;
  total_duration_minutes: number | null;
  duration_logged_count: number;
  duration_missing_count: number;
  exception_flagged_count: number;
  quality_breakdown: ReportQualityBreakdownItem[];
  assignments: ReportAssignmentRow[];
}
