import type {
  ConflictResolutionResponse,
  OutboxEntityType,
  OutboxMutationResponse,
  OutboxOperationType,
} from '../types/database';
import { getSupabaseClient } from '../lib/supabase';
import type { OutboxMutationExecutor } from '../features/offline/syncEngine';

export async function callApplyOutboxMutation(params: {
  p_workspace_id: string;
  p_idempotency_key: string;
  p_operation_type: OutboxOperationType;
  p_entity_type: OutboxEntityType;
  p_entity_id: string;
  p_base_version: number | null;
  p_payload: Record<string, unknown>;
}): Promise<OutboxMutationResponse> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('apply_outbox_mutation', params);
  if (error) {
    throw error;
  }
  return data as OutboxMutationResponse;
}

export async function callResolveOutboxConflict(params: {
  p_workspace_id: string;
  p_idempotency_key: string;
  p_entity_type: 'daily_performance_logs' | 'work_assignments';
  p_entity_id: string;
  p_expected_server_version: number;
  p_resolution_strategy: 'accept_server' | 'keep_local';
  p_payload: Record<string, unknown>;
}): Promise<ConflictResolutionResponse> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('resolve_outbox_conflict', params);
  if (error) {
    throw error;
  }
  return data as ConflictResolutionResponse;
}

export function createSupabaseOutboxExecutor(): OutboxMutationExecutor {
  return {
    getAuthenticatedUserId: async () => {
      const supabase = getSupabaseClient();
      const { data, error } = await supabase.auth.getUser();
      if (error || !data.user) return null;
      return data.user.id;
    },
    applyOutboxMutation: callApplyOutboxMutation,
    resolveOutboxConflict: callResolveOutboxConflict,
  };
}
