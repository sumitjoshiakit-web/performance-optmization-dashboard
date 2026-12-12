import {
  createServiceAdminClient,
  mapRpcError,
  requireAuthenticatedUser,
  sha256Hex,
} from '../_shared/auth.ts';
import { evaluateCors, jsonResponse } from '../_shared/cors.ts';

interface AcceptInvitationBody {
  action: 'preview' | 'accept';
  token: string;
}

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

  let body: AcceptInvitationBody;
  try {
    body = (await req.json()) as AcceptInvitationBody;
  } catch {
    return jsonResponse(
      { error_code: 'invalid_request_payload', message: 'Request body must be valid JSON.' },
      400,
      cors.headers
    );
  }

  const rawToken = typeof body?.token === 'string' ? body.token.trim() : '';
  if (rawToken.length < 20 || rawToken.length > 256) {
    return jsonResponse(
      { error_code: 'invitation_not_found', message: 'Invalid or missing invitation token.' },
      404,
      cors.headers
    );
  }

  try {
    const supabaseAdmin = createServiceAdminClient();
    const caller = await requireAuthenticatedUser(req, supabaseAdmin);
    const tokenHash = await sha256Hex(rawToken);

    if (body.action === 'preview') {
      const { data, error } = await supabaseAdmin.rpc('server_preview_staff_invitation', {
        p_actor_user_id: caller.userId,
        p_actor_email: caller.email,
        p_token_hash: tokenHash,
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
        { status: 'preview', invitation: data },
        200,
        cors.headers
      );
    }

    if (body.action === 'accept') {
      const { data, error } = await supabaseAdmin.rpc('server_accept_staff_invitation', {
        p_actor_user_id: caller.userId,
        p_actor_email: caller.email,
        p_actor_full_name: caller.fullName ?? '',
        p_token_hash: tokenHash,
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
        (data as Record<string, unknown>) ?? { status: 'accepted' },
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
