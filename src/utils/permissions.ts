import type {
  PermissionKey,
  RoleDefinitionRow,
  RolePermissions,
  StaffProfileRow,
} from '../types/database';

export const ALL_PERMISSION_KEYS: PermissionKey[] = [
  'can_view_workspace_logs',
  'can_manage_workspace_logs',
  'can_manage_assignments',
  'can_resolve_quarantine',
  'can_manage_staff',
  'can_configure_workspace',
  'can_export_reports',
];

export const EMPTY_PERMISSIONS: RolePermissions = {
  can_view_workspace_logs: false,
  can_manage_workspace_logs: false,
  can_manage_assignments: false,
  can_resolve_quarantine: false,
  can_manage_staff: false,
  can_configure_workspace: false,
  can_export_reports: false,
};

export function normalizePermissions(raw: unknown): RolePermissions {
  const result: RolePermissions = { ...EMPTY_PERMISSIONS };
  if (!raw || typeof raw !== 'object') return result;
  const record = raw as Record<string, unknown>;
  for (const key of ALL_PERMISSION_KEYS) {
    result[key] = record[key] === true;
  }
  return result;
}

export function hasPermission(
  permissions: RolePermissions | null | undefined,
  key: PermissionKey
): boolean {
  if (!permissions) return false;
  return permissions[key] === true;
}

export function hasAnySupervisorCapability(
  permissions: RolePermissions | null | undefined
): boolean {
  if (!permissions) return false;
  return (
    permissions.can_view_workspace_logs ||
    permissions.can_manage_workspace_logs ||
    permissions.can_manage_assignments ||
    permissions.can_resolve_quarantine ||
    permissions.can_manage_staff ||
    permissions.can_configure_workspace
  );
}

/**
 * UI-level mirror of `app_core.can_assign_role_definition` to filter dropdown choices.
 * Database RLS + triggers remain authoritative on every write.
 */
export function canUiAssignRole(
  callerPermissions: RolePermissions | null | undefined,
  targetRole: RoleDefinitionRow
): boolean {
  if (!callerPermissions || targetRole.deleted_at !== null) {
    return false;
  }
  if (callerPermissions.can_configure_workspace) {
    return true;
  }
  if (!callerPermissions.can_manage_staff) {
    return false;
  }
  const targetPerms = normalizePermissions(targetRole.permissions);
  for (const key of ALL_PERMISSION_KEYS) {
    if (targetPerms[key] && !callerPermissions[key]) {
      return false;
    }
  }
  return true;
}

/**
 * UI-level mirror of `app_core.can_manage_existing_staff_role` + self-modification guard.
 * Database RLS + triggers remain authoritative on every write.
 */
export function canUiManageStaffMember(
  callerPermissions: RolePermissions | null | undefined,
  callerUserId: string | null | undefined,
  targetStaff: StaffProfileRow,
  targetRole: RoleDefinitionRow | undefined
): boolean {
  if (!callerPermissions || !callerPermissions.can_manage_staff) {
    return false;
  }
  if (!callerPermissions.can_configure_workspace) {
    if (callerUserId && targetStaff.profile_id === callerUserId) {
      return false;
    }
    if (!targetRole) return false;
    const targetPerms = normalizePermissions(targetRole.permissions);
    for (const key of ALL_PERMISSION_KEYS) {
      if (targetPerms[key] && !callerPermissions[key]) {
        return false;
      }
    }
  }
  return true;
}
