export interface ValidationResult {
  valid: boolean;
  errors: Record<string, string>;
}

export interface PerformanceLogFormInput {
  log_date: string;
  workspaceToday: string;
  work_assignment_id: string | null;
  assignmentCreatedDate?: string | null;
  category_id: string;
  quality_option_id: string;
  completed_quantity: string;
  assigned_target_quantity: string;
  work_duration_minutes: string;
  blocker_exception_notes: string;
  requiresAuditReason?: boolean;
  edit_reason?: string;
}

export function validatePerformanceLogInput(
  input: PerformanceLogFormInput
): ValidationResult {
  const errors: Record<string, string> = {};

  if (!input.log_date) {
    errors.log_date = 'Log date is required.';
  } else if (input.log_date > input.workspaceToday) {
    errors.log_date = 'Log date cannot be in the future.';
  } else if (
    input.work_assignment_id &&
    input.assignmentCreatedDate &&
    input.log_date < input.assignmentCreatedDate
  ) {
    errors.log_date =
      'Log date cannot be earlier than the selected assignment creation date.';
  }

  if (!input.category_id) {
    errors.category_id = 'Operation category is required.';
  }

  if (!input.quality_option_id) {
    errors.quality_option_id = 'Quality status is required.';
  }

  const completed = Number(input.completed_quantity);
  if (input.completed_quantity.trim() === '' || Number.isNaN(completed)) {
    errors.completed_quantity = 'Completed quantity is required.';
  } else if (completed < 0) {
    errors.completed_quantity = 'Completed quantity must be 0 or greater.';
  }

  if (!input.work_assignment_id && input.assigned_target_quantity.trim() !== '') {
    const manualTarget = Number(input.assigned_target_quantity);
    if (Number.isNaN(manualTarget) || manualTarget < 0) {
      errors.assigned_target_quantity = 'Ad-hoc target must be 0 or greater.';
    }
  }

  if (input.work_duration_minutes.trim() !== '') {
    const duration = Number(input.work_duration_minutes);
    if (!Number.isInteger(duration) || duration <= 0 || duration > 1440) {
      errors.work_duration_minutes =
        'Work duration must be a whole number between 1 and 1440 minutes, or left blank.';
    }
  }

  if (input.requiresAuditReason) {
    const trimmed = (input.edit_reason ?? '').trim();
    if (trimmed.length < 3) {
      errors.edit_reason = 'Audit reason must be at least 3 characters.';
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

export interface AssignmentFormInput {
  title: string;
  department_id: string;
  assigned_staff_id: string;
  category_id: string;
  target_quantity: string;
  scheduled_date: string;
  due_date: string;
  change_reason?: string;
  requireChangeReason?: boolean;
}

export function validateAssignmentInput(input: AssignmentFormInput): ValidationResult {
  const errors: Record<string, string> = {};

  const title = input.title.trim();
  if (title.length < 2 || title.length > 200) {
    errors.title = 'Title must be between 2 and 200 characters.';
  }

  if (!input.department_id) {
    errors.department_id = 'Department is required.';
  }

  if (!input.assigned_staff_id) {
    errors.assigned_staff_id = 'Assigned staff member is required.';
  }

  if (!input.category_id) {
    errors.category_id = 'Operation category is required.';
  }

  const target = Number(input.target_quantity);
  if (input.target_quantity.trim() === '' || Number.isNaN(target) || target < 0) {
    errors.target_quantity = 'Target quantity must be 0 or greater.';
  }

  if (!input.scheduled_date) {
    errors.scheduled_date = 'Scheduled date is required.';
  }

  if (input.due_date && input.scheduled_date && input.due_date < input.scheduled_date) {
    errors.due_date = 'Due date cannot be earlier than scheduled date.';
  }

  if (input.requireChangeReason && (input.change_reason ?? '').trim().length < 3) {
    errors.change_reason = 'Please provide a change reason (at least 3 characters).';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

export interface StaffProfileFormInput {
  display_name: string;
  employee_code: string;
  department_id: string;
  role_definition_id: string;
  employment_status: string;
}

export function validateStaffProfileInput(input: StaffProfileFormInput): ValidationResult {
  const errors: Record<string, string> = {};

  const name = input.display_name.trim();
  if (name.length < 2 || name.length > 120) {
    errors.display_name = 'Display name must be between 2 and 120 characters.';
  }

  const empCode = input.employee_code.trim();
  if (empCode.length < 1 || empCode.length > 64) {
    errors.employee_code = 'Employee code is required (1 to 64 characters).';
  }

  if (!input.department_id) {
    errors.department_id = 'Department is required.';
  }

  if (!input.role_definition_id) {
    errors.role_definition_id = 'Role definition is required.';
  }

  if (!['active', 'on_leave', 'inactive'].includes(input.employment_status)) {
    errors.employment_status = 'Invalid employment status.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

const INVITATION_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateInvitationEmail(email: string): string | null {
  const normalized = email.trim().toLowerCase();
  if (normalized.length < 3 || normalized.length > 320 || !INVITATION_EMAIL_REGEX.test(normalized)) {
    return 'Please enter a valid corporate email address.';
  }
  return null;
}

export function validateReason(reason: string, minLength = 3): string | null {
  if (reason.trim().length < minLength) {
    return `Please provide a reason of at least ${minLength} characters.`;
  }
  return null;
}

export function parseOptionalDuration(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num <= 0) return null;
  return num;
}
