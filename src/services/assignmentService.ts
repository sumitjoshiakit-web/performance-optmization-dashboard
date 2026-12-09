import type {
  AssignmentProgressRow,
  AssignmentStatus,
  OutboxMutationResponse,
  WorkAssignmentRow,
  WorkAssignmentStatusHistoryRow,
  WorkAssignmentTargetHistoryRow,
} from '../types/database';
import { getSupabaseClient } from '../lib/supabase';
import { getWorkspaceCache, putWorkspaceCache } from '../features/offline/indexedDb';
import { generateUuid } from '../features/offline/syncEngine';
import { callApplyOutboxMutation } from './rpcGateway';

export async function fetchWorkAssignments(
  userId: string,
  workspaceId: string,
  options?: { staffProfileId?: string; includeArchived?: boolean }
): Promise<WorkAssignmentRow[]> {
  const cacheKey = options?.staffProfileId
    ? `assignments:${options.staffProfileId}`
    : 'assignments:all';

  try {
    const supabase = getSupabaseClient();
    let query = supabase
      .from('work_assignments')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('scheduled_date', { ascending: false })
      .order('created_at', { ascending: false });

    if (!options?.includeArchived) {
      query = query.is('deleted_at', null);
    }
    if (options?.staffProfileId) {
      query = query.eq('assigned_staff_id', options.staffProfileId);
    }

    const { data, error } = await query;
    if (error) throw error;

    const rows = (data ?? []) as WorkAssignmentRow[];
    await putWorkspaceCache(userId, workspaceId, cacheKey, rows);
    return rows;
  } catch (err) {
    const cached = await getWorkspaceCache<WorkAssignmentRow[]>(
      userId,
      workspaceId,
      cacheKey
    );
    if (cached) return cached.data;
    throw err;
  }
}

export async function fetchCurrentAssignmentProgress(
  userId: string,
  workspaceId: string,
  options?: { staffProfileId?: string | null; departmentId?: string | null }
): Promise<AssignmentProgressRow[]> {
  const cacheKey = `assignment_progress:${options?.staffProfileId ?? 'all'}:${options?.departmentId ?? 'all'}`;
  try {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase.rpc('get_current_assignment_progress', {
      p_workspace_id: workspaceId,
      p_staff_profile_id: options?.staffProfileId ?? null,
      p_department_id: options?.departmentId ?? null,
    });
    if (error) throw error;
    const rows = (data ?? []) as AssignmentProgressRow[];
    await putWorkspaceCache(userId, workspaceId, cacheKey, rows);
    return rows;
  } catch (err) {
    const cached = await getWorkspaceCache<AssignmentProgressRow[]>(
      userId,
      workspaceId,
      cacheKey
    );
    if (cached) return cached.data;
    throw err;
  }
}

export async function fetchAssignmentHistory(
  workspaceId: string,
  workAssignmentId: string
): Promise<{
  targetHistory: WorkAssignmentTargetHistoryRow[];
  statusHistory: WorkAssignmentStatusHistoryRow[];
}> {
  const supabase = getSupabaseClient();
  const [targetRes, statusRes] = await Promise.all([
    supabase
      .from('work_assignment_target_history')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('work_assignment_id', workAssignmentId)
      .order('revision_no', { ascending: false }),
    supabase
      .from('work_assignment_status_history')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('work_assignment_id', workAssignmentId)
      .order('revision_no', { ascending: false }),
  ]);

  if (targetRes.error) throw targetRes.error;
  if (statusRes.error) throw statusRes.error;

  return {
    targetHistory: (targetRes.data ?? []) as WorkAssignmentTargetHistoryRow[],
    statusHistory: (statusRes.data ?? []) as WorkAssignmentStatusHistoryRow[],
  };
}

export async function createWorkAssignment(
  workspaceId: string,
  payload: {
    department_id: string;
    assigned_staff_id: string;
    category_id: string;
    title: string;
    description: string | null;
    target_quantity: number;
    scheduled_date: string;
    due_date: string | null;
  }
): Promise<OutboxMutationResponse> {
  return callApplyOutboxMutation({
    p_workspace_id: workspaceId,
    p_idempotency_key: generateUuid(),
    p_operation_type: 'create',
    p_entity_type: 'work_assignments',
    p_entity_id: generateUuid(),
    p_base_version: null,
    p_payload: {
      ...payload,
      assignment_status: 'assigned',
    },
  });
}

export async function updateWorkAssignment(
  workspaceId: string,
  assignmentId: string,
  baseVersion: number,
  payload: {
    department_id?: string;
    assigned_staff_id?: string;
    category_id?: string;
    title?: string;
    description?: string | null;
    target_quantity?: number;
    scheduled_date?: string;
    due_date?: string | null;
    assignment_status?: AssignmentStatus;
    change_reason?: string;
  }
): Promise<OutboxMutationResponse> {
  return callApplyOutboxMutation({
    p_workspace_id: workspaceId,
    p_idempotency_key: generateUuid(),
    p_operation_type: 'update',
    p_entity_type: 'work_assignments',
    p_entity_id: assignmentId,
    p_base_version: baseVersion,
    p_payload: payload,
  });
}

export async function updateOwnAssignmentStatus(
  workspaceId: string,
  assignmentId: string,
  baseVersion: number,
  status: 'in_progress' | 'completed'
): Promise<OutboxMutationResponse> {
  return callApplyOutboxMutation({
    p_workspace_id: workspaceId,
    p_idempotency_key: generateUuid(),
    p_operation_type: 'update',
    p_entity_type: 'work_assignments',
    p_entity_id: assignmentId,
    p_base_version: baseVersion,
    p_payload: {
      assignment_status: status,
    },
  });
}

export async function softDeleteWorkAssignment(
  workspaceId: string,
  assignmentId: string,
  baseVersion: number,
  reason: string
): Promise<OutboxMutationResponse> {
  return callApplyOutboxMutation({
    p_workspace_id: workspaceId,
    p_idempotency_key: generateUuid(),
    p_operation_type: 'soft_delete',
    p_entity_type: 'work_assignments',
    p_entity_id: assignmentId,
    p_base_version: baseVersion,
    p_payload: {
      edit_reason: reason.trim(),
    },
  });
}
