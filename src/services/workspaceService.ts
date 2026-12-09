import type {
  AuditEventRow,
  DepartmentRow,
  OperationCategoryRow,
  OutboxMutationResponse,
  QualityOptionRow,
  RoleDefinitionRow,
  RolePermissions,
  StaffProfileRow,
} from '../types/database';
import type { WorkspaceDimensions } from '../types/domain';
import { getSupabaseClient } from '../lib/supabase';
import { getWorkspaceCache, putWorkspaceCache } from '../features/offline/indexedDb';
import { generateUuid } from '../features/offline/syncEngine';
import { callApplyOutboxMutation } from './rpcGateway';

export async function fetchWorkspaceDimensions(
  userId: string,
  workspaceId: string
): Promise<WorkspaceDimensions> {
  try {
    const supabase = getSupabaseClient();
    const [deptRes, catRes, qualRes, roleRes, staffRes] = await Promise.all([
      supabase
        .from('departments')
        .select('*')
        .eq('workspace_id', workspaceId)
        .is('deleted_at', null)
        .order('name', { ascending: true }),
      supabase
        .from('operation_categories')
        .select('*')
        .eq('workspace_id', workspaceId)
        .is('deleted_at', null)
        .order('name', { ascending: true }),
      supabase
        .from('quality_options')
        .select('*')
        .eq('workspace_id', workspaceId)
        .is('deleted_at', null)
        .order('sort_order', { ascending: true })
        .order('label', { ascending: true }),
      supabase
        .from('role_definitions')
        .select('*')
        .eq('workspace_id', workspaceId)
        .order('display_name', { ascending: true }),
      supabase
        .from('staff_profiles')
        .select('*')
        .eq('workspace_id', workspaceId)
        .is('deleted_at', null)
        .order('display_name', { ascending: true }),
    ]);

    if (deptRes.error) throw deptRes.error;
    if (catRes.error) throw catRes.error;
    if (qualRes.error) throw qualRes.error;
    if (roleRes.error) throw roleRes.error;
    if (staffRes.error) throw staffRes.error;

    const dims: WorkspaceDimensions = {
      departments: (deptRes.data ?? []) as DepartmentRow[],
      categories: (catRes.data ?? []) as OperationCategoryRow[],
      qualityOptions: (qualRes.data ?? []) as QualityOptionRow[],
      roles: (roleRes.data ?? []) as RoleDefinitionRow[],
      staff: (staffRes.data ?? []) as StaffProfileRow[],
    };

    await putWorkspaceCache(userId, workspaceId, 'dimensions', dims);
    return dims;
  } catch (err) {
    const cached = await getWorkspaceCache<WorkspaceDimensions>(
      userId,
      workspaceId,
      'dimensions'
    );
    if (cached) {
      return cached.data;
    }
    throw err;
  }
}

export async function fetchRecentAuditEvents(
  workspaceId: string,
  limit = 25
): Promise<AuditEventRow[]> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('audit_events')
    .select('*')
    .eq('workspace_id', workspaceId)
    .order('event_seq', { ascending: false })
    .limit(limit);

  if (error) throw error;
  return (data ?? []) as AuditEventRow[];
}

export async function createDepartment(
  workspaceId: string,
  payload: { name: string; code: string }
): Promise<OutboxMutationResponse> {
  return callApplyOutboxMutation({
    p_workspace_id: workspaceId,
    p_idempotency_key: generateUuid(),
    p_operation_type: 'create',
    p_entity_type: 'departments',
    p_entity_id: generateUuid(),
    p_base_version: null,
    p_payload: {
      name: payload.name.trim(),
      code: payload.code.trim(),
      is_active: true,
    },
  });
}

export async function createOperationCategory(
  workspaceId: string,
  payload: { name: string; unit_label: string }
): Promise<OutboxMutationResponse> {
  return callApplyOutboxMutation({
    p_workspace_id: workspaceId,
    p_idempotency_key: generateUuid(),
    p_operation_type: 'create',
    p_entity_type: 'operation_categories',
    p_entity_id: generateUuid(),
    p_base_version: null,
    p_payload: {
      name: payload.name.trim(),
      unit_label: payload.unit_label.trim(),
      is_active: true,
    },
  });
}

export async function createQualityOption(
  workspaceId: string,
  payload: { code: string; label: string; is_exception_flag: boolean; sort_order: number }
): Promise<OutboxMutationResponse> {
  return callApplyOutboxMutation({
    p_workspace_id: workspaceId,
    p_idempotency_key: generateUuid(),
    p_operation_type: 'create',
    p_entity_type: 'quality_options',
    p_entity_id: generateUuid(),
    p_base_version: null,
    p_payload: {
      code: payload.code.trim(),
      label: payload.label.trim(),
      is_exception_flag: payload.is_exception_flag,
      sort_order: payload.sort_order,
      is_active: true,
    },
  });
}

export async function createCustomRole(
  workspaceId: string,
  payload: { role_key: string; display_name: string; permissions: RolePermissions }
): Promise<OutboxMutationResponse> {
  return callApplyOutboxMutation({
    p_workspace_id: workspaceId,
    p_idempotency_key: generateUuid(),
    p_operation_type: 'create',
    p_entity_type: 'role_definitions',
    p_entity_id: generateUuid(),
    p_base_version: null,
    p_payload: {
      role_key: payload.role_key.trim(),
      display_name: payload.display_name.trim(),
      permissions: payload.permissions,
    },
  });
}

export async function updateWorkspaceSettings(
  workspaceId: string,
  baseVersion: number,
  payload: { name: string; timezone: string; edit_reason?: string }
): Promise<OutboxMutationResponse> {
  return callApplyOutboxMutation({
    p_workspace_id: workspaceId,
    p_idempotency_key: generateUuid(),
    p_operation_type: 'update',
    p_entity_type: 'workspaces',
    p_entity_id: workspaceId,
    p_base_version: baseVersion,
    p_payload: payload,
  });
}
