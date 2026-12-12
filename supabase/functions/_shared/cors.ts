// Strict CORS helper for authenticated Supabase Edge Functions.
// Never uses wildcard Access-Control-Allow-Origin: * on authenticated routes.

const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];

function normalizeOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function getAllowedOrigins(): Set<string> {
  const allowed = new Set<string>(DEFAULT_ALLOWED_ORIGINS);
  const envList = Deno.env.get('ALLOWED_ORIGINS') ?? '';
  for (const entry of envList.split(',')) {
    const normalized = normalizeOrigin(entry);
    if (normalized) allowed.add(normalized);
  }

  const siteUrl = Deno.env.get('APP_SITE_URL') ?? '';
  const normalizedSite = normalizeOrigin(siteUrl);
  if (normalizedSite) allowed.add(normalizedSite);

  return allowed;
}

export interface CorsEvaluation {
  allowed: boolean;
  origin: string | null;
  headers: Record<string, string>;
}

export function evaluateCors(req: Request): CorsEvaluation {
  const rawOrigin = req.headers.get('origin');
  const baseHeaders: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };

  if (!rawOrigin) {
    // Non-browser / direct server invocation without Origin header
    return { allowed: true, origin: null, headers: baseHeaders };
  }

  const normalized = normalizeOrigin(rawOrigin);
  const allowedSet = getAllowedOrigins();

  if (!normalized || !allowedSet.has(normalized)) {
    return { allowed: false, origin: null, headers: baseHeaders };
  }

  return {
    allowed: true,
    origin: normalized,
    headers: {
      ...baseHeaders,
      'Access-Control-Allow-Origin': normalized,
    },
  };
}

export function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}
