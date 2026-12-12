import type { FormEvent } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Building2,
  CheckCircle2,
  KeyRound,
  LogOut,
  ShieldCheck,
} from 'lucide-react';
import type { InvitationPreview } from '../../types/database';
import {
  acceptStaffInvitation,
  previewStaffInvitation,
} from '../../services/invitationService';
import { useAuthStore } from '../../stores/authStore';
import { useToastStore } from '../../stores/toastStore';
import { logPerformanceOptimizationInteraction } from '../../utils/analytics';
import { parseAppError } from '../../utils/errors';

export function AcceptInvitationPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialized = useAuthStore((s) => s.initialized);
  const authLoading = useAuthStore((s) => s.loading);
  const session = useAuthStore((s) => s.session);
  const refreshContext = useAuthStore((s) => s.refreshContext);
  const selectWorkspace = useAuthStore((s) => s.selectWorkspace);
  const signOut = useAuthStore((s) => s.signOut);
  const addToast = useToastStore((s) => s.addToast);

  const urlToken = (searchParams.get('token') ?? '').trim();
  const [manualToken, setManualToken] = useState(urlToken);

  const [previewLoading, setPreviewLoading] = useState(false);
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [accepting, setAccepting] = useState(false);
  const [acceptedWorkspaceName, setAcceptedWorkspaceName] = useState<string | null>(null);

  useEffect(() => {
    setManualToken(urlToken);
  }, [urlToken]);

  const loadPreview = useCallback(async (tokenValue: string) => {
    if (!tokenValue) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    setPreviewLoading(true);
    setPreviewError(null);
    setPreview(null);
    try {
      const data = await previewStaffInvitation(tokenValue);
      setPreview(data);
    } catch (err) {
      setPreviewError(parseAppError(err).message);
    } finally {
      setPreviewLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!initialized || authLoading) return;
    if (!session || !urlToken) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    void loadPreview(urlToken);
  }, [initialized, authLoading, session, urlToken, loadPreview]);

  const handleManualTokenSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = manualToken.trim();
    if (!trimmed) {
      setPreviewError('Please paste the invitation token provided by your supervisor.');
      return;
    }
    setSearchParams({ token: trimmed }, { replace: true });
  };

  const handleAccept = async () => {
    if (!urlToken || !preview) return;
    setAccepting(true);
    setPreviewError(null);
    try {
      const res = await acceptStaffInvitation(urlToken);
      setAcceptedWorkspaceName(res.workspace_name);
      await refreshContext();
      try {
        await selectWorkspace(res.workspace_id, true);
      } catch {
        // If workspace selection races, user can still select it on /select-workspace
      }
      addToast({
        variant: 'success',
        title: `Joined ${res.workspace_name}`,
        description: `Your account is now permanently bound as ${res.role_display_name}.`,
      });
      logPerformanceOptimizationInteraction();
      navigate('/dashboard', { replace: true });
    } catch (err) {
      const parsed = parseAppError(err);
      setPreviewError(parsed.message);
      addToast({
        variant: 'error',
        title: 'Invitation acceptance rejected',
        description: parsed.message,
      });
    } finally {
      setAccepting(false);
    }
  };

  const handleSwitchAccount = async () => {
    const returnTarget = `${location.pathname}${location.search}`;
    await signOut();
    navigate('/login', { state: { from: returnTarget }, replace: true });
  };

  const returnTarget = `${location.pathname}${location.search}`;
  const signedInEmail = session?.user?.email ?? '';

  return (
    <div className="min-h-screen bg-neutral-50 flex flex-col justify-center px-4 py-12">
      <div className="w-full max-w-lg mx-auto space-y-5">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-neutral-500">
            News Blog Floor Operations
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-neutral-900">
            Staff Workspace Invitation
          </h1>
          <p className="mt-1.5 text-sm text-neutral-600">
            Verify your identity and explicitly accept your workspace invitation to bind your
            account to your assigned staff profile.
          </p>
        </div>

        <div className="bg-white border border-neutral-200 rounded-md p-6 space-y-5">
          {!initialized || authLoading ? (
            <p className="text-sm text-neutral-600">Checking authentication session...</p>
          ) : !session ? (
            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <ShieldCheck className="h-5 w-5 text-neutral-800 mt-0.5 shrink-0" />
                <div className="text-sm text-neutral-700 leading-relaxed">
                  <p className="font-semibold text-neutral-900">Sign in required to verify email</p>
                  <p className="mt-1">
                    Workspace invitations are bound to a specific corporate email address. Sign in
                    with your invited email account to review and accept this invitation.
                  </p>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                <Link
                  to="/login"
                  state={{ from: returnTarget }}
                  className="min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 inline-flex items-center justify-center gap-2"
                >
                  Sign In to Continue
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Signed-in user identity banner */}
              <div className="flex items-center justify-between gap-3 rounded-md bg-neutral-50 border border-neutral-200 px-3.5 py-2.5">
                <div className="min-w-0">
                  <p className="text-xs text-neutral-500">Signed in as</p>
                  <p className="text-sm font-medium text-neutral-900 truncate">{signedInEmail}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleSwitchAccount()}
                  className="min-h-[36px] px-2.5 rounded border border-neutral-300 bg-white text-xs font-medium text-neutral-700 hover:bg-neutral-50 inline-flex items-center gap-1.5 shrink-0"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Switch Account
                </button>
              </div>

              {/* Token entry form when no token in URL */}
              {!urlToken && (
                <form onSubmit={handleManualTokenSubmit} className="space-y-3" noValidate>
                  <div>
                    <label
                      htmlFor="invitation-token-input"
                      className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
                    >
                      Invitation Token
                    </label>
                    <div className="relative">
                      <KeyRound className="h-4 w-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="invitation-token-input"
                        type="text"
                        value={manualToken}
                        onChange={(e) => setManualToken(e.target.value)}
                        placeholder="Paste the single-use token from your invitation link"
                        className="w-full min-h-[44px] pl-9 pr-3 rounded-md border border-neutral-300 text-sm font-mono text-neutral-900"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    className="w-full min-h-[44px] rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800"
                  >
                    Verify Invitation Token
                  </button>
                </form>
              )}

              {/* Loading preview */}
              {urlToken && previewLoading && (
                <div className="py-4 text-sm text-neutral-600">
                  Verifying invitation token and email binding on server...
                </div>
              )}

              {/* Error banner */}
              {previewError && (
                <div
                  role="alert"
                  className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-900 space-y-3"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="h-4 w-4 text-red-700 mt-0.5 shrink-0" />
                    <div>
                      <p className="font-semibold">Unable to verify invitation</p>
                      <p className="mt-1 text-xs leading-relaxed text-red-800">{previewError}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {urlToken && (
                      <button
                        type="button"
                        onClick={() => void loadPreview(urlToken)}
                        className="min-h-[36px] px-3 rounded border border-red-300 bg-white text-xs font-medium text-red-900 hover:bg-red-50"
                      >
                        Retry Verification
                      </button>
                    )}
                    <Link
                      to="/select-workspace"
                      className="min-h-[36px] px-3 rounded border border-neutral-300 bg-white text-xs font-medium text-neutral-800 hover:bg-neutral-50 inline-flex items-center"
                    >
                      Go to Workspace Selection
                    </Link>
                  </div>
                </div>
              )}

              {/* Verified preview card with explicit acceptance action */}
              {preview && !acceptedWorkspaceName && (
                <div className="space-y-4">
                  <div className="rounded-md border border-neutral-200 bg-neutral-50 p-4 space-y-3">
                    <div className="flex items-start gap-2.5">
                      <Building2 className="h-5 w-5 text-neutral-800 mt-0.5 shrink-0" />
                      <div>
                        <p className="text-xs uppercase tracking-wide font-semibold text-neutral-500">
                          Verified Workspace Invitation
                        </p>
                        <p className="text-base font-semibold text-neutral-900 mt-0.5">
                          {preview.workspace_name}
                        </p>
                      </div>
                    </div>

                    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2.5 text-xs pt-2 border-t border-neutral-200">
                      <div>
                        <dt className="text-neutral-500">Staff Profile</dt>
                        <dd className="font-medium text-neutral-900 mt-0.5">
                          {preview.staff_display_name}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-neutral-500">Employee Code</dt>
                        <dd className="font-mono font-medium text-neutral-900 mt-0.5">
                          {preview.employee_code}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-neutral-500">Department</dt>
                        <dd className="font-medium text-neutral-900 mt-0.5">
                          {preview.department_name}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-neutral-500">Assigned Role</dt>
                        <dd className="font-medium text-neutral-900 mt-0.5">
                          {preview.role_display_name}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-neutral-500">Invited Email</dt>
                        <dd className="font-mono text-neutral-900 mt-0.5">
                          {preview.invited_email}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-neutral-500">Expires</dt>
                        <dd className="text-neutral-900 mt-0.5">
                          {new Date(preview.expires_at).toLocaleString()}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  <p className="text-xs text-neutral-600 leading-relaxed">
                    By accepting, your authenticated account ({preview.invited_email}) will be
                    permanently bound to this staff profile. Bound identities are immutable and
                    cannot be reassigned later.
                  </p>

                  <div className="flex flex-col sm:flex-row gap-2.5">
                    <button
                      type="button"
                      disabled={accepting}
                      onClick={() => void handleAccept()}
                      className="flex-1 min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 disabled:opacity-50 inline-flex items-center justify-center gap-2"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      {accepting ? 'Binding Account...' : 'Accept Invitation & Bind Account'}
                    </button>
                    <Link
                      to="/select-workspace"
                      className="min-h-[44px] px-4 rounded-md border border-neutral-300 bg-white text-sm font-medium text-neutral-800 hover:bg-neutral-50 inline-flex items-center justify-center"
                    >
                      Cancel
                    </Link>
                  </div>
                </div>
              )}

              {acceptedWorkspaceName && (
                <div className="rounded-md border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900 flex items-start gap-2.5">
                  <CheckCircle2 className="h-4 w-4 text-emerald-700 mt-0.5 shrink-0" />
                  <span>
                    Invitation accepted for <strong>{acceptedWorkspaceName}</strong>. Redirecting to
                    your workspace dashboard...
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
