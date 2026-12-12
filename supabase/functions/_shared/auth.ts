import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

export interface VerifiedCaller {
  userId: string;
  email: string;
  fullName: string | null;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export function isValidEmail(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length >= 3 && trimmed.length <= 320 && EMAIL_REGEX.test(trimmed);
}

/**
 * Creates a server-side Supabase client authenticated with `SUPABASE_SERVICE_ROLE_KEY`.
 * NEVER instantiate or ship `service_role` credentials to browser/frontend code.
 */
export function createServiceAdminClient(): SupabaseClient {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('server_configuration_error');
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

/**
 * Verifies the caller's Bearer JWT directly with Supabase Auth.
 * Never trusts client-supplied user IDs or email addresses in the request body.
 */
export async function requireAuthenticatedUser(
  req: Request,
  supabaseAdmin: SupabaseClient
): Promise<VerifiedCaller> {
  const authHeader = req.headers.get('authorization') ?? req.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    throw new Error('authentication_required');
  }

  const jwt = authHeader.slice('Bearer '.length).trim();
  if (!jwt) {
    throw new Error('authentication_required');
  }

  const { data, error } = await supabaseAdmin.auth.getUser(jwt);
  if (error || !data?.user || !data.user.email) {
    throw new Error('authentication_required');
  }

  const meta = (data.user.user_metadata ?? {}) as Record<string, unknown>;
  const rawName = typeof meta.full_name === 'string' ? meta.full_name.trim() : null;

  return {
    userId: data.user.id,
    email: data.user.email.trim().toLowerCase(),
    fullName: rawName && rawName.length > 0 ? rawName : null,
  };
}

/**
 * Generates a 256-bit cryptographically random URL-safe invitation token.
 * The plaintext token is returned once to the authorized inviter and never persisted.
 */
export function generateInvitationToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Computes lowercase 64-character SHA-256 hex digest for storage and lookup.
 */
export async function sha256Hex(rawToken: string): Promise<string> {
  const data = new TextEncoder().encode(rawToken);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Resolves the canonical frontend site URL for building invitation acceptance links.
 */
export function resolveAppSiteUrl(allowedOrigin: string | null): string {
  const configured = Deno.env.get('APP_SITE_URL')?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return configured.replace(/\/+$/, '');
      }
    } catch {
      // Fall through to validated origin
    }
  }
  if (allowedOrigin) {
    return allowedOrigin.replace(/\/+$/, '');
  }
  return 'http://localhost:3000';
}

const KNOWN_ERROR_STATUS: Record<string, number> = {
  authentication_required: 401,
  trusted_server_caller_required: 403,
  invitation_management_forbidden: 403,
  invitation_email_mismatch: 403,
  staff_profile_not_found: 404,
  invitation_not_found: 404,
  workspace_not_found: 404,
  staff_profile_already_bound: 409,
  staff_profile_deleted_cannot_bind_identity: 409,
  email_already_member_of_workspace: 409,
  user_already_member_of_workspace: 409,
  invitation_already_accepted: 409,
  invitation_revoked: 409,
  invitation_expired: 410,
  invitation_not_pending: 409,
  invalid_invitation_email: 400,
  invalid_invitation_expiry: 400,
  invalid_invitation_token_hash: 400,
  missing_invitation_parameters: 400,
  revoke_reason_required: 400,
  invalid_request_payload: 400,
  origin_not_allowed: 403,
};

export function mapRpcError(err: unknown): { status: number; code: string; message: string } {
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err
        ? String((err as { message?: unknown }).message ?? '')
        : '';

  for (const [code, status] of Object.entries(KNOWN_ERROR_STATUS)) {
    if (rawMessage.includes(code)) {
      return { status, code, message: code };
    }
  }

  return {
    status: 500,
    code: 'internal_server_error',
    message: 'Unable to process invitation request.',
  };
}
