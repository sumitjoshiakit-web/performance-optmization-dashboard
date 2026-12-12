const ERROR_CODE_MESSAGES: Record<string, string> = {
  authentication_required: 'Your session is missing or expired. Please sign in again.',
  workspace_membership_required: 'You do not have active membership in this workspace.',
  workspace_not_found: 'The selected workspace could not be found or is archived.',
  workspace_configuration_forbidden:
    'You do not have permission to configure workspace settings.',
  staff_management_forbidden: 'You do not have permission to manage staff profiles.',
  staff_profile_identity_binding_forbidden:
    'New staff profiles must be created unlinked. Account identity binding requires trusted server-side onboarding.',
  staff_profile_identity_immutable:
    'A bound staff identity cannot be changed or cleared.',
  staff_profile_deleted_cannot_bind_identity:
    'Cannot bind an account to an archived staff profile.',
  self_role_escalation_forbidden:
    'Non-administrators cannot modify their own staff profile or role.',
  role_privilege_escalation_forbidden:
    'You cannot assign or modify a role containing permissions you do not possess.',
  archived_role_definition_not_assignable:
    'Archived roles cannot be assigned to staff profiles.',
  role_definition_in_use_by_active_staff:
    'Cannot archive this role while active staff members are still assigned to it.',
  system_default_role_cannot_be_deleted:
    'System default roles cannot be archived.',
  assignment_management_forbidden:
    'You do not have permission to create or manage assignments.',
  assignment_modification_forbidden:
    'You may only update status on assignments assigned to you.',
  assignment_field_modification_forbidden:
    'Floor staff may only update assignment status to In Progress or Completed.',
  invalid_staff_assignment_status_transition:
    'Floor staff may only transition status to In Progress or Completed.',
  cancelled_assignment_cannot_be_updated_by_staff:
    'Cancelled assignments cannot be updated by floor staff.',
  work_assignment_not_found: 'The referenced work assignment could not be found.',
  assignment_staff_mismatch:
    'The selected assignment belongs to a different staff member.',
  assignment_category_mismatch:
    'The log category must match the linked assignment category.',
  retroactive_assignment_linkage_not_allowed:
    'You cannot link a performance log dated earlier than the assignment creation date.',
  future_log_date_not_allowed: 'Performance logs cannot be dated in the future.',
  missing_required_log_fields:
    'Log date, category, quality status, and completed quantity are required.',
  staff_impersonation_forbidden:
    'You can only submit performance logs for your own staff profile.',
  log_soft_delete_requires_supervisor:
    'Only supervisors with log management permissions can archive logs.',
  log_modification_forbidden:
    'You can only edit performance logs you recorded for yourself.',
  daily_performance_log_deleted: 'This performance log has been archived and cannot be edited.',
  daily_performance_log_not_found: 'The requested performance log could not be found.',
  self_edit_window_expired:
    'Self-editing is only allowed on the same calendar day in the workspace timezone. Contact a supervisor for historical corrections.',
  staff_cannot_change_log_date: 'Staff members cannot change the date of an existing log.',
  historical_edit_reason_required:
    'An audit reason of at least 3 characters is required for historical edits or archives.',
  resolution_reason_required:
    'A resolution reason of at least 3 characters is required.',
  quarantine_resolution_forbidden:
    'You do not have permission to approve or reject quarantined submissions.',
  quarantined_submission_not_found:
    'The quarantined submission could not be found.',
  quarantined_submission_already_resolved:
    'This quarantined submission has already been resolved.',
  idempotency_payload_mismatch:
    'Idempotency key conflict detected with a different payload. Please review and resubmit.',
  base_version_required: 'A record version number is required to save updates safely.',
  invalid_report_date_range: 'Start date must be on or before end date.',
  missing_assignment_target_history:
    'Integrity error: an assignment in this reporting period is missing target history.',
  missing_assignment_status_history:
    'Integrity error: an assignment in this reporting period is missing status history.',
  profile_not_found: 'User profile record was not found.',
  invalid_full_name: 'Display name must be between 1 and 120 characters.',
  invitation_management_forbidden:
    'You do not have permission to create or revoke invitations for this staff profile or role.',
  invitation_not_found:
    'This invitation link is invalid or could not be found. Request a fresh link from your supervisor.',
  invitation_already_accepted:
    'This invitation has already been accepted and cannot be reused.',
  invitation_revoked:
    'This invitation has been revoked by an administrator or supervisor.',
  invitation_expired:
    'This invitation has expired. Ask your Workspace Administrator or Supervisor to issue a new invitation.',
  invitation_email_mismatch:
    'Your signed-in email does not match the email address this invitation was issued for. Sign in with the invited corporate email.',
  staff_profile_already_bound:
    'This staff profile is already bound to a user account.',
  staff_profile_not_found: 'The target staff profile could not be found in this workspace.',
  email_already_member_of_workspace:
    'This email address already belongs to an active member of this workspace.',
  user_already_member_of_workspace:
    'Your account already has an active staff profile in this workspace.',
  revoke_reason_required: 'A revocation reason of at least 3 characters is required.',
  invitation_not_pending: 'Only pending invitations can be revoked.',
  invalid_invitation_email: 'Please enter a valid corporate email address.',
  invalid_invitation_expiry: 'Invitation expiry time must be in the future.',
  invalid_invitation_token_hash: 'Invitation token verification failed.',
  missing_invitation_parameters: 'Required invitation details are missing.',
  trusted_server_caller_required:
    'Invitation actions must be executed through the configured Supabase Edge Functions.',
  origin_not_allowed:
    'This application origin is not permitted by the Edge Function ALLOWED_ORIGINS configuration.',
  server_configuration_error:
    'Invitation service is not configured on the server. Verify Supabase Edge Function secrets.',
};

export interface ParsedAppError {
  code: string | null;
  message: string;
  isNetworkError: boolean;
  isRetryable: boolean;
  isAuthError: boolean;
}

export function extractErrorCode(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const candidate = err as { message?: string; code?: string; details?: string };
  const msg = candidate.message ?? '';

  for (const knownCode of Object.keys(ERROR_CODE_MESSAGES)) {
    if (msg.includes(knownCode)) {
      return knownCode;
    }
  }

  if (candidate.code && typeof candidate.code === 'string') {
    return candidate.code;
  }

  return null;
}

export function isLikelyNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  if (!err) return false;
  const message =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && 'message' in err
        ? String((err as { message?: unknown }).message ?? '')
        : String(err);

  const lower = message.toLowerCase();
  return (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('load failed') ||
    lower.includes('fetch failed') ||
    lower.includes('err_internet_disconnected') ||
    lower.includes('timeout') ||
    lower.includes('aborted')
  );
}

export function parseAppError(err: unknown): ParsedAppError {
  const network = isLikelyNetworkError(err);
  if (network) {
    return {
      code: 'network_error',
      message: 'Network unavailable. Changes can be queued offline and synced automatically once connectivity returns.',
      isNetworkError: true,
      isRetryable: true,
      isAuthError: false,
    };
  }

  const code = extractErrorCode(err);
  if (code && ERROR_CODE_MESSAGES[code]) {
    const isAuth =
      code === 'authentication_required' || code === 'workspace_membership_required';
    return {
      code,
      message: ERROR_CODE_MESSAGES[code],
      isNetworkError: false,
      isRetryable: false,
      isAuthError: isAuth,
    };
  }

  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err
        ? String((err as { message?: unknown }).message ?? 'Unexpected error')
        : 'An unexpected error occurred.';

  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : NaN;

  const isAuth =
    status === 401 ||
    rawMessage.toLowerCase().includes('jwt') ||
    rawMessage.toLowerCase().includes('invalid refresh token') ||
    rawMessage.toLowerCase().includes('invalid login credentials');

  const isRetryable = status >= 500 || status === 429 || status === 408;

  if (rawMessage.toLowerCase().includes('invalid login credentials')) {
    return {
      code: 'invalid_credentials',
      message: 'Invalid email or password. Please verify your credentials and try again.',
      isNetworkError: false,
      isRetryable: false,
      isAuthError: true,
    };
  }

  return {
    code,
    message: rawMessage,
    isNetworkError: false,
    isRetryable,
    isAuthError: isAuth,
  };
}
