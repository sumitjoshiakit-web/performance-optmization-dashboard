import type { FormEvent } from 'react';
import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, Lock, ShieldAlert } from 'lucide-react';
import { getSupabaseConfigStatus } from '../../lib/supabase';
import { useAuthStore } from '../../stores/authStore';

function resolveSafeRedirectTarget(rawFrom: unknown): string {
  if (typeof rawFrom !== 'string') return '/dashboard';
  const trimmed = rawFrom.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return '/dashboard';
  }
  return trimmed;
}

export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const session = useAuthStore((s) => s.session);
  const initialized = useAuthStore((s) => s.initialized);
  const loading = useAuthStore((s) => s.loading);
  const authError = useAuthStore((s) => s.error);
  const signIn = useAuthStore((s) => s.signIn);
  const clearError = useAuthStore((s) => s.clearError);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const configStatus = getSupabaseConfigStatus();

  const redirectTarget = resolveSafeRedirectTarget(
    (location.state as { from?: unknown } | null)?.from
  );

  if (initialized && session) {
    return <Navigate to={redirectTarget} replace />;
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    clearError();
    setLocalError(null);

    if (!email.trim() || !password) {
      setLocalError('Please enter both your corporate email and password.');
      return;
    }

    setSubmitting(true);
    try {
      await signIn(email.trim(), password);
      navigate(redirectTarget, { replace: true });
    } catch {
      // Error message already captured in authStore
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-neutral-50 flex flex-col justify-center px-4 py-12">
      <div className="w-full max-w-md mx-auto">
        <div className="mb-6">
          <p className="text-xs font-semibold uppercase tracking-wider text-neutral-500">
            News Blog Floor Operations
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-neutral-900">
            Staff Performance Management
          </h1>
          <p className="mt-1.5 text-sm text-neutral-600">
            Sign in with your assigned newsroom credentials. Public self-registration is disabled.
          </p>
        </div>

        {!configStatus.configured && (
          <div
            role="alert"
            className="mb-5 rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
          >
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="h-4 w-4 text-amber-800 mt-0.5 shrink-0" />
              <div>
                <p className="font-semibold">Supabase environment not configured</p>
                <p className="mt-1 text-xs leading-relaxed text-amber-900">
                  Missing frontend environment variable(s):{' '}
                  <span className="font-mono">{configStatus.missingVars.join(', ')}</span>. Copy{' '}
                  <span className="font-mono">.env.example</span> to{' '}
                  <span className="font-mono">.env.local</span> and set your public Supabase URL and
                  anon key. Never place <span className="font-mono">service_role</span> keys in
                  client files.
                </p>
              </div>
            </div>
          </div>
        )}

        <div className="bg-white border border-neutral-200 rounded-md p-6">
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
            {(localError || authError) && (
              <div
                role="alert"
                className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800 flex items-start gap-2"
              >
                <AlertCircle className="h-4 w-4 text-red-700 mt-0.5 shrink-0" />
                <span>{localError ?? authError}</span>
              </div>
            )}

            <div>
              <label
                htmlFor="login-email"
                className="block text-sm font-medium text-neutral-800 mb-1.5"
              >
                Work Email
              </label>
              <input
                id="login-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={!configStatus.configured || submitting}
                placeholder="name@newsroom.example"
                className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm text-neutral-900 placeholder:text-neutral-400 disabled:bg-neutral-100"
              />
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="block text-sm font-medium text-neutral-800 mb-1.5"
              >
                Password
              </label>
              <input
                id="login-password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={!configStatus.configured || submitting}
                placeholder="Enter your password"
                className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm text-neutral-900 placeholder:text-neutral-400 disabled:bg-neutral-100"
              />
            </div>

            <button
              type="submit"
              disabled={!configStatus.configured || submitting || loading}
              className="w-full min-h-[44px] rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              <Lock className="h-4 w-4" />
              {submitting ? 'Signing in...' : 'Sign In'}
            </button>
          </form>

          <div className="mt-5 pt-4 border-t border-neutral-200 text-xs text-neutral-600 leading-relaxed space-y-2">
            <p>
              Access is provisioned exclusively by your Workspace Administrator or authorized
              Supervisor through secure invitation onboarding.
            </p>
            <p>
              Have an invitation token?{' '}
              <Link
                to="/accept-invitation"
                className="font-medium text-neutral-900 underline underline-offset-2 hover:text-neutral-700"
              >
                Accept a workspace invitation
              </Link>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
