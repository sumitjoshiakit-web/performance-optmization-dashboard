import type {
  DepartmentRow,
  OperationCategoryRow,
  ProfileRow,
  QualityOptionRow,
  RoleDefinitionRow,
  RolePermissions,
  StaffProfileRow,
  WorkspaceRow,
} from './database';

export interface WorkspaceMembership {
  workspace: WorkspaceRow;
  staffProfile: StaffProfileRow;
  roleDefinition: RoleDefinitionRow;
  permissions: RolePermissions;
}

export interface AuthContextState {
  profile: ProfileRow | null;
  memberships: WorkspaceMembership[];
  activeWorkspaceId: string | null;
}

export interface WorkspaceDimensions {
  departments: DepartmentRow[];
  categories: OperationCategoryRow[];
  qualityOptions: QualityOptionRow[];
  roles: RoleDefinitionRow[];
  staff: StaffProfileRow[];
}

export interface ToastMessage {
  id: string;
  variant: 'success' | 'error' | 'info' | 'warning';
  title: string;
  description?: string;
}
