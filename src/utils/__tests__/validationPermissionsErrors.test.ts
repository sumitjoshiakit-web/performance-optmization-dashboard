import { describe, expect, it } from 'vitest';
import type { RoleDefinitionRow, StaffProfileRow } from '../../types/database';
import { parseAppError } from '../errors';
import {
  canUiAssignRole,
  canUiManageStaffMember,
  EMPTY_PERMISSIONS,
} from '../permissions';
import {
  parseOptionalDuration,
  validateAssignmentInput,
  validateInvitationEmail,
  validatePerformanceLogInput,
  validateStaffProfileInput,
} from '../validation';

describe('Performance log and assignment form validation', () => {
  it('keeps blank work duration as null and never coerces to 0', () => {
    expect(parseOptionalDuration('')).toBeNull();
    expect(parseOptionalDuration('   ')).toBeNull();
    expect(parseOptionalDuration('45')).toBe(45);

    const ok = validatePerformanceLogInput({
      log_date: '2026-06-10',
      workspaceToday: '2026-06-10',
      work_assignment_id: null,
      category_id: 'cat-1',
      quality_option_id: 'qual-1',
      completed_quantity: '5',
      assigned_target_quantity: '',
      work_duration_minutes: '',
      blocker_exception_notes: '',
    });
    expect(ok.valid).toBe(true);

    const invalidZeroDuration = validatePerformanceLogInput({
      log_date: '2026-06-10',
      workspaceToday: '2026-06-10',
      work_assignment_id: null,
      category_id: 'cat-1',
      quality_option_id: 'qual-1',
      completed_quantity: '5',
      assigned_target_quantity: '',
      work_duration_minutes: '0',
      blocker_exception_notes: '',
    });
    expect(invalidZeroDuration.valid).toBe(false);
    expect(invalidZeroDuration.errors.work_duration_minutes).toBeTruthy();
  });

  it('rejects future dates, retroactive assignment dates, and missing historical audit reasons', () => {
    const futureRes = validatePerformanceLogInput({
      log_date: '2026-06-11',
      workspaceToday: '2026-06-10',
      work_assignment_id: null,
      category_id: 'cat-1',
      quality_option_id: 'qual-1',
      completed_quantity: '3',
      assigned_target_quantity: '',
      work_duration_minutes: '',
      blocker_exception_notes: '',
    });
    expect(futureRes.valid).toBe(false);
    expect(futureRes.errors.log_date).toContain('future');

    const retroRes = validatePerformanceLogInput({
      log_date: '2026-06-08',
      workspaceToday: '2026-06-10',
      work_assignment_id: 'assign-1',
      assignmentCreatedDate: '2026-06-09',
      category_id: 'cat-1',
      quality_option_id: 'qual-1',
      completed_quantity: '3',
      assigned_target_quantity: '',
      work_duration_minutes: '',
      blocker_exception_notes: '',
      requiresAuditReason: true,
      edit_reason: 'ok',
    });
    expect(retroRes.valid).toBe(false);
    expect(retroRes.errors.log_date).toContain('earlier');
    expect(retroRes.errors.edit_reason).toContain('3 characters');
  });

  it('validates assignment due date and target revision change reasons', () => {
    const res = validateAssignmentInput({
      title: 'Evening News Desk',
      department_id: 'dept-1',
      assigned_staff_id: 'staff-1',
      category_id: 'cat-1',
      target_quantity: '12',
      scheduled_date: '2026-06-10',
      due_date: '2026-06-09',
      requireChangeReason: true,
      change_reason: 'no',
    });
    expect(res.valid).toBe(false);
    expect(res.errors.due_date).toBeTruthy();
    expect(res.errors.change_reason).toBeTruthy();
  });

  it('requires non-empty employee_code (1..64 chars) matching DB NOT NULL constraint and validates invitation emails', () => {
    const missingCode = validateStaffProfileInput({
      display_name: 'Nadia Patel',
      employee_code: '   ',
      department_id: 'dept-1',
      role_definition_id: 'role-staff',
      employment_status: 'active',
    });
    expect(missingCode.valid).toBe(false);
    expect(missingCode.errors.employee_code).toContain('Employee code is required');

    const validProfile = validateStaffProfileInput({
      display_name: 'Nadia Patel',
      employee_code: 'ED-204',
      department_id: 'dept-1',
      role_definition_id: 'role-staff',
      employment_status: 'active',
    });
    expect(validProfile.valid).toBe(true);

    expect(validateInvitationEmail('invalid-email')).toBeTruthy();
    expect(validateInvitationEmail('reporter@newsroom.example')).toBeNull();
  });
});

describe('Role dominance and Phase 1/3 error mapping', () => {
  const supervisorPerms = {
    ...EMPTY_PERMISSIONS,
    can_view_workspace_logs: true,
    can_manage_workspace_logs: true,
    can_manage_assignments: true,
    can_resolve_quarantine: true,
    can_manage_staff: true,
    can_export_reports: true,
    can_configure_workspace: false,
  };

  const adminRole: RoleDefinitionRow = {
    id: 'role-admin',
    workspace_id: 'ws-1',
    role_key: 'workspace_admin',
    display_name: 'Workspace Administrator',
    permissions: { ...supervisorPerms, can_configure_workspace: true },
    is_system_default: true,
    version: 1,
    created_at: '',
    updated_at: '',
    deleted_at: null,
  };

  const staffRole: RoleDefinitionRow = {
    id: 'role-staff',
    workspace_id: 'ws-1',
    role_key: 'floor_staff',
    display_name: 'Floor Staff',
    permissions: EMPTY_PERMISSIONS,
    is_system_default: true,
    version: 1,
    created_at: '',
    updated_at: '',
    deleted_at: null,
  };

  it('prevents floor supervisors from selecting higher-privileged roles or modifying themselves', () => {
    expect(canUiAssignRole(supervisorPerms, adminRole)).toBe(false);
    expect(canUiAssignRole(supervisorPerms, staffRole)).toBe(true);

    const selfProfile: StaffProfileRow = {
      id: 'sp-sup',
      workspace_id: 'ws-1',
      profile_id: 'user-sup',
      department_id: 'dept-1',
      role_definition_id: 'role-staff',
      employee_code: 'S1',
      display_name: 'Supervisor Self',
      employment_status: 'active',
      version: 1,
      created_at: '',
      updated_at: '',
      deleted_at: null,
    };

    expect(canUiManageStaffMember(supervisorPerms, 'user-sup', selfProfile, staffRole)).toBe(
      false
    );
  });

  it('maps Phase 1 and Migration 0005 PostgreSQL error codes to clear human messages', () => {
    expect(parseAppError({ message: 'self_edit_window_expired' }).message).toContain(
      'same calendar day'
    );
    expect(
      parseAppError({ message: 'staff_profile_identity_binding_forbidden' }).message
    ).toContain('server-side onboarding');
    expect(
      parseAppError({ message: 'role_privilege_escalation_forbidden' }).code
    ).toBe('role_privilege_escalation_forbidden');
    expect(parseAppError({ message: 'invitation_email_mismatch' }).message).toContain(
      'does not match'
    );
    expect(parseAppError({ message: 'invitation_already_accepted' }).message).toContain(
      'already been accepted'
    );
    expect(parseAppError({ message: 'invitation_expired' }).message).toContain('expired');
    expect(parseAppError({ message: 'invitation_revoked' }).message).toContain('revoked');
  });
});
