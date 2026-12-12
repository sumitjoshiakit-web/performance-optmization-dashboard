import type {
  AcceptInvitationResponse,
  CreateInvitationResponse,
  InvitationPreview,
  RevokeInvitationResponse,
  StaffInvitationRow,
} from '../types/database';
import { getSupabaseClient } from '../lib/supabase';

interface EdgeFunctionErrorPayload {
  error_code?: string;
  message?: string;
}

async function normalizeFunctionError(error: unknown): Promise<Error> {
  if (error && typeof error === 'object' && 'context' in error) {
    const context = (error as { context?: Response }).context;
    if (context && typeof context.json === 'function') {
      try {
        const body = (await context.clone().json()) as EdgeFunctionErrorPayload;
        if (body?.error_code) {
          return new Error(body.error_code);
        }
        if (body?.message) {
          return new Error(body.message);
        }
      } catch {
        // Fall back to default error message
      }
    }
  }
  if (error instanceof Error) {
    return error;
  }
  return new Error('Unable to complete invitation request.');
}

/**
 * Fetches workspace-scoped staff invitations from the read-only `public.staff_invitations` view.
 * Token hashes are never exposed in the view; RLS restricts reads to staff managers & workspace admins.
 */
export async function fetchWorkspaceInvitations(
  workspaceId: string
): Promise<StaffInvitationRow[]> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('staff_invitations')
    .select('*')
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false });

  if (error) throw error;
  return (data ?? []) as StaffInvitationRow[];
}

export async function createStaffInvitation(params: {
  workspaceId: string;
  staffProfileId: string;
  invitedEmail: string;
  expiresInHours?: number;
}): Promise<CreateInvitationResponse> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.functions.invoke<CreateInvitationResponse>(
    'staff-invitations',
    {
      body: {
        action: 'create',
        workspace_id: params.workspaceId,
        staff_profile_id: params.staffProfileId,
        invited_email: params.invitedEmail.trim().toLowerCase(),
        expires_in_hours: params.expiresInHours ?? 72,
      },
    }
  );

  if (error) {
    throw await normalizeFunctionError(error);
  }
  if (!data || data.status !== 'created') {
    throw new Error('Unexpected response while creating staff invitation.');
  }
  return data;
}

export async function revokeStaffInvitation(params: {
  workspaceId: string;
  invitationId: string;
  reason: string;
}): Promise<RevokeInvitationResponse> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.functions.invoke<RevokeInvitationResponse>(
    'staff-invitations',
    {
      body: {
        action: 'revoke',
        workspace_id: params.workspaceId,
        invitation_id: params.invitationId,
        reason: params.reason.trim(),
      },
    }
  );

  if (error) {
    throw await normalizeFunctionError(error);
  }
  if (!data || data.status !== 'revoked') {
    throw new Error('Unexpected response while revoking staff invitation.');
  }
  return data;
}

export async function previewStaffInvitation(token: string): Promise<InvitationPreview> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.functions.invoke<{
    status: 'preview';
    invitation: InvitationPreview;
  }>('accept-staff-invitation', {
    body: {
      action: 'preview',
      token: token.trim(),
    },
  });

  if (error) {
    throw await normalizeFunctionError(error);
  }
  if (!data?.invitation) {
    throw new Error('invitation_not_found');
  }
  return data.invitation;
}

export async function acceptStaffInvitation(token: string): Promise<AcceptInvitationResponse> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.functions.invoke<AcceptInvitationResponse>(
    'accept-staff-invitation',
    {
      body: {
        action: 'accept',
        token: token.trim(),
      },
    }
  );

  if (error) {
    throw await normalizeFunctionError(error);
  }
  if (!data || data.status !== 'accepted') {
    throw new Error('Unexpected response while accepting staff invitation.');
  }
  return data;
}
