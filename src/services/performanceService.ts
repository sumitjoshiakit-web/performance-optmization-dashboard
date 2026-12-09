import type {
  DailyPerformanceLogRow,
  OutboxMutationResponse,
} from '../types/database';
import { getSupabaseClient } from '../lib/supabase';
import { getWorkspaceCache, putWorkspaceCache } from '../features/offline/indexedDb';
import { enqueueOutboxMutation, generateUuid } from '../features/offline/syncEngine';
import { isLikelyNetworkError } from '../utils/errors';
import { callApplyOutboxMutation } from './rpcGateway';

export interface PerformanceLogQueryFilters {
  staffProfileId?: string;
  startDate?: string;
  endDate?: string;
  limit?: number;
}

export async function fetchPerformanceLogs(
  userId: string,
  workspaceId: string,
  filters?: PerformanceLogQueryFilters
): Promise<DailyPerformanceLogRow[]> {
  const cacheKey = `logs:${filters?.staffProfileId ?? 'all'}:${filters?.startDate ?? ''}:${filters?.endDate ?? ''}`;
  try {
    const supabase = getSupabaseClient();
    let query = supabase
      .from('daily_performance_logs')
      .select('*')
      .eq('workspace_id', workspaceId)
      .is('deleted_at', null)
      .order('log_date', { ascending: false })
      .order('entry_seq', { ascending: false })
      .limit(filters?.limit ?? 100);

    if (filters?.staffProfileId) {
      query = query.eq('staff_profile_id', filters.staffProfileId);
    }
    if (filters?.startDate) {
      query = query.gte('log_date', filters.startDate);
    }
    if (filters?.endDate) {
      query = query.lte('log_date', filters.endDate);
    }

    const { data, error } = await query;
    if (error) throw error;

    const rows = (data ?? []) as DailyPerformanceLogRow[];
    await putWorkspaceCache(userId, workspaceId, cacheKey, rows);
    return rows;
  } catch (err) {
    const cached = await getWorkspaceCache<DailyPerformanceLogRow[]>(
      userId,
      workspaceId,
      cacheKey
    );
    if (cached) return cached.data;
    throw err;
  }
}

export interface SubmitPerformanceLogResult {
  mode: 'online' | 'queued_offline';
  response?: OutboxMutationResponse;
  queueItemId?: string;
}

export async function submitPerformanceLogCreate(params: {
  userId: string;
  workspaceId: string;
  summaryLabel: string;
  payload: {
    staff_profile_id?: string;
    work_assignment_id: string | null;
    category_id: string;
    quality_option_id: string;
    log_date: string;
    completed_quantity: number;
    assigned_target_quantity?: number | null;
    client_observed_target_quantity?: number | null;
    work_duration_minutes: number | null;
    blocker_exception_notes: string | null;
    client_recorded_at: string;
    edit_reason?: string;
  };
}): Promise<SubmitPerformanceLogResult> {
  const entityId = generateUuid();
  const idempotencyKey = generateUuid();

  const shouldQueueDirectly = typeof navigator !== 'undefined' && navigator.onLine === false;

  if (shouldQueueDirectly) {
    const queued = await enqueueOutboxMutation({
      userId: params.userId,
      workspaceId: params.workspaceId,
      operationType: 'create',
      entityType: 'daily_performance_logs',
      entityId,
      baseVersion: null,
      payload: params.payload,
      summaryLabel: params.summaryLabel,
      idempotencyKey,
    });
    return { mode: 'queued_offline', queueItemId: queued.id };
  }

  try {
    const response = await callApplyOutboxMutation({
      p_workspace_id: params.workspaceId,
      p_idempotency_key: idempotencyKey,
      p_operation_type: 'create',
      p_entity_type: 'daily_performance_logs',
      p_entity_id: entityId,
      p_base_version: null,
      p_payload: params.payload,
    });
    return { mode: 'online', response };
  } catch (err) {
    if (isLikelyNetworkError(err)) {
      const queued = await enqueueOutboxMutation({
        userId: params.userId,
        workspaceId: params.workspaceId,
        operationType: 'create',
        entityType: 'daily_performance_logs',
        entityId,
        baseVersion: null,
        payload: params.payload,
        summaryLabel: params.summaryLabel,
        idempotencyKey,
      });
      return { mode: 'queued_offline', queueItemId: queued.id };
    }
    throw err;
  }
}

export async function submitPerformanceLogUpdate(params: {
  userId: string;
  workspaceId: string;
  logId: string;
  baseVersion: number;
  summaryLabel: string;
  payload: {
    category_id?: string;
    quality_option_id?: string;
    log_date?: string;
    assigned_target_quantity?: number | null;
    completed_quantity?: number;
    work_duration_minutes?: number | null;
    blocker_exception_notes?: string | null;
    edit_reason?: string;
  };
}): Promise<SubmitPerformanceLogResult> {
  const idempotencyKey = generateUuid();
  const shouldQueueDirectly = typeof navigator !== 'undefined' && navigator.onLine === false;

  if (shouldQueueDirectly) {
    const queued = await enqueueOutboxMutation({
      userId: params.userId,
      workspaceId: params.workspaceId,
      operationType: 'update',
      entityType: 'daily_performance_logs',
      entityId: params.logId,
      baseVersion: params.baseVersion,
      payload: params.payload,
      summaryLabel: params.summaryLabel,
      idempotencyKey,
    });
    return { mode: 'queued_offline', queueItemId: queued.id };
  }

  try {
    const response = await callApplyOutboxMutation({
      p_workspace_id: params.workspaceId,
      p_idempotency_key: idempotencyKey,
      p_operation_type: 'update',
      p_entity_type: 'daily_performance_logs',
      p_entity_id: params.logId,
      p_base_version: params.baseVersion,
      p_payload: params.payload,
    });
    return { mode: 'online', response };
  } catch (err) {
    if (isLikelyNetworkError(err)) {
      const queued = await enqueueOutboxMutation({
        userId: params.userId,
        workspaceId: params.workspaceId,
        operationType: 'update',
        entityType: 'daily_performance_logs',
        entityId: params.logId,
        baseVersion: params.baseVersion,
        payload: params.payload,
        summaryLabel: params.summaryLabel,
        idempotencyKey,
      });
      return { mode: 'queued_offline', queueItemId: queued.id };
    }
    throw err;
  }
}

export async function softDeletePerformanceLog(params: {
  workspaceId: string;
  logId: string;
  baseVersion: number;
  reason: string;
}): Promise<OutboxMutationResponse> {
  return callApplyOutboxMutation({
    p_workspace_id: params.workspaceId,
    p_idempotency_key: generateUuid(),
    p_operation_type: 'soft_delete',
    p_entity_type: 'daily_performance_logs',
    p_entity_id: params.logId,
    p_base_version: params.baseVersion,
    p_payload: {
      edit_reason: params.reason.trim(),
    },
  });
}
