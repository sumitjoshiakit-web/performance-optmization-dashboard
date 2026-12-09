import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const rawUrl = import.meta.env.VITE_SUPABASE_URL?.trim() ?? '';
const rawAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() ?? '';

export const isSupabaseConfigured = Boolean(
  rawUrl &&
    rawAnonKey &&
    !rawUrl.includes('your-project-ref') &&
    !rawAnonKey.includes('your-public-supabase-anon-key')
);

let clientInstance: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient {
  if (!isSupabaseConfigured) {
    throw new Error(
      'Supabase environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY) are not configured.'
    );
  }

  if (!clientInstance) {
    clientInstance = createClient(rawUrl, rawAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    });
  }

  return clientInstance;
}

export function getSupabaseConfigStatus(): {
  configured: boolean;
  missingVars: string[];
} {
  const missingVars: string[] = [];
  if (!rawUrl || rawUrl.includes('your-project-ref')) {
    missingVars.push('VITE_SUPABASE_URL');
  }
  if (!rawAnonKey || rawAnonKey.includes('your-public-supabase-anon-key')) {
    missingVars.push('VITE_SUPABASE_ANON_KEY');
  }
  return {
    configured: missingVars.length === 0,
    missingVars,
  };
}
