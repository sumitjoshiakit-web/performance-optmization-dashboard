import type {
  EmploymentStatus,
  OutboxMutationResponse,
  StaffProfileRow,
} from '../types/database';
import { getSupabaseClient } from '../lib/supabase';
import { generateUuid } from '../features/offline/syncEngine';
import { callApplyOutboxMutation } from './rpcGateway';

export async function fetchStaffDirectory(
  workspaceId: string,
  includeArchived = false
): Promise<StaffProfileRow[]> {
  const supabase = getSupabaseClient();
  let query = supabase
    .from('staff_profiles')
    .select('*')
    .eq('workspace_id', workspaceId)
    .order('display_name', { ascending: true });

  if (!includeArchived) {
    query = query.is('deleted_at', null);
  }

  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as StaffProfileRow[];
}

/**
 * Creates an unlinked staff_profiles row (profile_id is strictly omitted / NULL).
 * Account identity binding is restricted by Phase 1 DB triggers to trusted server-side onboarding.
 */
export async function createUnlinkedStaffProfile(
  workspaceId: string,
  payload: {
    department_id: string;
    role_definition_id: string;
    employee_code: string;
    display_name: string;
    employment_status: EmploymentStatus;
  }
): Promise<OutboxMutationResponse> {
  return callApplyOutboxMutation({
    p_workspace_id: workspaceId,
    p_idempotency_key: generateUuid(),
    p_operation_type: 'create',
    p_entity_type: 'staff_profiles',
    p_entity_id: generateUuid(),
    p_base_version: null,
    p_payload: {
      department_id: payload.department_id,
      role_definition_id: payload.role_definition_id,
      employee_code: payload.employee_code.trim(),
      display_name: payload.display_name.trim(),
      employment_status: payload.employment_status,
    },
  });
}

export async function updateStaffProfile(
  workspaceId: string,
  staffId: string,
  baseVersion: number,
  payload: {
    department_id?: string;
    role_definition_id?: string;
    employee_code?: string;
    display_name?: string;
    employment_status?: EmploymentStatus;
    edit_reason?: string;
  }
): Promise<OutboxMutationResponse> {
  const sanitized: Record<string, unknown> = { ...payload };
  if (typeof payload.employee_code === 'string') {
    sanitized.employee_code = payload.employee_code.trim();
  }
  if (typeof payload.display_name === 'string') {
    sanitized.display_name = payload.display_name.trim();
  }
  return callApplyOutboxMutation({
    p_workspace_id: workspaceId,
    p_idempotency_key: generateUuid(),
    p_operation_type: 'update',
    p_entity_type: 'staff_profiles',
    p_entity_id: staffId,
    p_base_version: baseVersion,
    p_payload: sanitized,
  });
}

export async function softDeleteStaffProfile(
  workspaceId: string,
  staffId: string,
  baseVersion: number,
  reason: string
): Promise<OutboxMutationResponse> {
  return callApplyOutboxMutation({
    p_workspace_id: workspaceId,
    p_idempotency_key: generateUuid(),
    p_operation_type: 'soft_delete',
    p_entity_type: 'staff_profiles',
    p_entity_id: staffId,
    p_base_version: baseVersion,
    p_payload: {
      edit_reason: reason.trim(),
    },
  });
}
