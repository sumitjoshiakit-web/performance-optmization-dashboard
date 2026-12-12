import {
  createServiceAdminClient,
  generateInvitationToken,
  isValidEmail,
  isValidUuid,
  mapRpcError,
  requireAuthenticatedUser,
  resolveAppSiteUrl,
  sha256Hex,
} from '../_shared/auth.ts';
import { evaluateCors, jsonResponse } from '../_shared/cors.ts';

interface CreateInvitationBody {
  action: 'create';
  workspace_id: string;
  staff_profile_id: string;
  invited_email: string;
  expires_in_hours?: number;
}

interface RevokeInvitationBody {
  action: 'revoke';
  workspace_id: string;
  invitation_id: string;
  reason: string;
}

type InvitationRequestBody = CreateInvitationBody | RevokeInvitationBody;

Deno.serve(async (req: Request): Promise<Response> => {
  const cors = evaluateCors(req);

  if (req.method === 'OPTIONS') {
    if (!cors.allowed) {
      return jsonResponse(
        { error_code: 'origin_not_allowed', message: 'Request origin is not allowed.' },
        403,
        cors.headers
      );
    }
    return new Response(null, { status: 204, headers: cors.headers });
  }

  if (!cors.allowed) {
    return jsonResponse(
      { error_code: 'origin_not_allowed', message: 'Request origin is not allowed.' },
      403,
      cors.headers
    );
  }

  if (req.method !== 'POST') {
    return jsonResponse(
      { error_code: 'method_not_allowed', message: 'Only POST requests are supported.' },
      405,
      cors.headers
    );
  }

  let body: InvitationRequestBody;
  try {
    body = (await req.json()) as InvitationRequestBody;
  } catch {
    return jsonResponse(
      { error_code: 'invalid_request_payload', message: 'Request body must be valid JSON.' },
      400,
      cors.headers
    );
  }

  try {
    const supabaseAdmin = createServiceAdminClient();
    const caller = await requireAuthenticatedUser(req, supabaseAdmin);

    if (body?.action === 'create') {
      if (!isValidUuid(body.workspace_id) || !isValidUuid(body.staff_profile_id)) {
        return jsonResponse(
          {
            error_code: 'missing_invitation_parameters',
            message: 'Valid workspace_id and staff_profile_id are required.',
          },
          400,
          cors.headers
        );
      }

      if (!isValidEmail(body.invited_email)) {
        return jsonResponse(
          {
            error_code: 'invalid_invitation_email',
            message: 'Please provide a valid corporate email address.',
          },
          400,
          cors.headers
        );
      }

      const requestedHours =
        typeof body.expires_in_hours === 'number' && Number.isFinite(body.expires_in_hours)
          ? Math.floor(body.expires_in_hours)
          : 72;
      const clampedHours = Math.min(168, Math.max(1, requestedHours));
      const expiresAt = new Date(Date.now() + clampedHours * 60 * 60 * 1000).toISOString();

      const normalizedEmail = body.invited_email.trim().toLowerCase();
      const rawToken = generateInvitationToken();
      const tokenHash = await sha256Hex(rawToken);

      const { data, error } = await supabaseAdmin.rpc('server_create_staff_invitation', {
        p_actor_user_id: caller.userId,
        p_workspace_id: body.workspace_id.trim(),
        p_staff_profile_id: body.staff_profile_id.trim(),
        p_invited_email: normalizedEmail,
        p_token_hash: tokenHash,
        p_expires_at: expiresAt,
      });

      if (error) {
        const mapped = mapRpcError(error);
        return jsonResponse(
          { error_code: mapped.code, message: mapped.message },
          mapped.status,
          cors.headers
        );
      }

      const siteUrl = resolveAppSiteUrl(cors.origin);
      const acceptUrl = `${siteUrl}/accept-invitation?token=${encodeURIComponent(rawToken)}`;

      // Best-effort Supabase Auth onboarding email for brand-new accounts.
      // If the invitee already has a Supabase Auth account, we gracefully return the single-use link.
      let emailDelivery: 'auth_invite_sent' | 'existing_account_use_link' | 'manual_link_required' =
        'manual_link_required';

      try {
        const { error: authInviteError } = await supabaseAdmin.auth.admin.inviteUserByEmail(
          normalizedEmail,
          { redirectTo: acceptUrl }
        );
        if (!authInviteError) {
          emailDelivery = 'auth_invite_sent';
        } else if (
          authInviteError.message.toLowerCase().includes('already') ||
          authInviteError.message.toLowerCase().includes('registered')
        ) {
          emailDelivery = 'existing_account_use_link';
        }
      } catch {
        emailDelivery = 'manual_link_required';
      }

      return jsonResponse(
        {
          status: 'created',
          invitation: (data as { invitation?: unknown })?.invitation ?? null,
          accept_url: acceptUrl,
          email_delivery: emailDelivery,
        },
        201,
        cors.headers
      );
    }

    if (body?.action === 'revoke') {
      if (!isValidUuid(body.workspace_id) || !isValidUuid(body.invitation_id)) {
        return jsonResponse(
          {
            error_code: 'missing_invitation_parameters',
            message: 'Valid workspace_id and invitation_id are required.',
          },
          400,
          cors.headers
        );
      }

      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (reason.length < 3) {
        return jsonResponse(
          {
            error_code: 'revoke_reason_required',
            message: 'A revocation reason of at least 3 characters is required.',
          },
          400,
          cors.headers
        );
      }

      const { data, error } = await supabaseAdmin.rpc('server_revoke_staff_invitation', {
        p_actor_user_id: caller.userId,
        p_workspace_id: body.workspace_id.trim(),
        p_invitation_id: body.invitation_id.trim(),
        p_reason: reason,
      });

      if (error) {
        const mapped = mapRpcError(error);
        return jsonResponse(
          { error_code: mapped.code, message: mapped.message },
          mapped.status,
          cors.headers
        );
      }

      return jsonResponse(
        (data as Record<string, unknown>) ?? { status: 'revoked' },
        200,
        cors.headers
      );
    }

    return jsonResponse(
      { error_code: 'invalid_request_payload', message: 'Unsupported action.' },
      400,
      cors.headers
    );
  } catch (err) {
    const mapped = mapRpcError(err);
    return jsonResponse(
      { error_code: mapped.code, message: mapped.message },
      mapped.status,
      cors.headers
    );
  }
});
