import type {
  QuarantinedLogSubmissionRow,
  QuarantineResolutionResponse,
} from '../types/database';
import { getSupabaseClient } from '../lib/supabase';
import { generateUuid } from '../features/offline/syncEngine';

export async function fetchQuarantinedSubmissions(
  workspaceId: string,
  statusFilter?: 'pending_review' | 'approved' | 'rejected'
): Promise<QuarantinedLogSubmissionRow[]> {
  const supabase = getSupabaseClient();
  let query = supabase
    .from('quarantined_log_submissions')
    .select('*')
    .eq('workspace_id', workspaceId)
    .order('server_received_at', { ascending: false });

  if (statusFilter) {
    query = query.eq('status', statusFilter);
  }

  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as QuarantinedLogSubmissionRow[];
}

export async function resolveQuarantinedSubmission(params: {
  workspaceId: string;
  quarantineId: string;
  decision: 'approve' | 'reject';
  resolutionReason: string;
  expectedVersion: number;
}): Promise<QuarantineResolutionResponse> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('resolve_quarantined_submission', {
    p_workspace_id: params.workspaceId,
    p_quarantine_id: params.quarantineId,
    p_decision: params.decision,
    p_resolution_reason: params.resolutionReason.trim(),
    p_resolution_idempotency_key: generateUuid(),
    p_expected_version: params.expectedVersion,
  });
  if (error) throw error;
  return data as QuarantineResolutionResponse;
}
