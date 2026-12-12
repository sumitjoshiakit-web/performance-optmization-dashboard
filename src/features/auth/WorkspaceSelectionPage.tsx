import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Building2, KeyRound, LogOut } from 'lucide-react';
import { useAuthStore } from '../../stores/authStore';

export function WorkspaceSelectionPage() {
  const navigate = useNavigate();
  const profile = useAuthStore((s) => s.profile);
  const memberships = useAuthStore((s) => s.memberships);
  const selectWorkspace = useAuthStore((s) => s.selectWorkspace);
  const signOut = useAuthStore((s) => s.signOut);

  const [rememberDefault, setRememberDefault] = useState(true);
  const [selectingId, setSelectingId] = useState<string | null>(null);

  const handleChoose = async (workspaceId: string) => {
    setSelectingId(workspaceId);
    try {
      await selectWorkspace(workspaceId, rememberDefault);
      navigate('/dashboard', { replace: true });
    } finally {
      setSelectingId(null);
    }
  };

  return (
    <div className="min-h-screen bg-neutral-50 flex flex-col justify-center px-4 py-12">
      <div className="w-full max-w-xl mx-auto">
        <div className="flex items-start justify-between gap-4 mb-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-neutral-500">
              Workspace Access
            </p>
            <h1 className="mt-1 text-2xl font-semibold text-neutral-900">
              Select a Newsroom Workspace
            </h1>
            <p className="mt-1 text-sm text-neutral-600">
              Signed in as {profile?.full_name ?? profile?.email ?? 'Authenticated User'}.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void signOut().then(() => navigate('/login', { replace: true }))}
            className="min-h-[44px] px-3.5 rounded-md border border-neutral-300 bg-white text-sm font-medium text-neutral-800 hover:bg-neutral-50 inline-flex items-center gap-2 shrink-0"
          >
            <LogOut className="h-4 w-4" />
            Sign Out
          </button>
        </div>

        {memberships.length === 0 ? (
          <div className="bg-white border border-neutral-200 rounded-md p-6 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-neutral-900">
                No active workspace membership found
              </h2>
              <p className="mt-2 text-sm text-neutral-600 leading-relaxed">
                Your account is authenticated, but you are not linked to an active staff profile in
                any workspace. If your supervisor sent you a staff invitation link or token, accept
                it below to bind your account.
              </p>
            </div>
            <Link
              to="/accept-invitation"
              className="min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 inline-flex items-center gap-2"
            >
              <KeyRound className="h-4 w-4" />
              Accept Workspace Invitation
            </Link>
          </div>
        ) : (
          <div className="bg-white border border-neutral-200 rounded-md divide-y divide-neutral-200">
            <div className="px-5 py-3.5 bg-neutral-50 flex items-center justify-between">
              <span className="text-xs font-medium text-neutral-600">
                Available Workspaces ({memberships.length})
              </span>
              <label className="inline-flex items-center gap-2 text-xs text-neutral-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rememberDefault}
                  onChange={(e) => setRememberDefault(e.target.checked)}
                  className="h-4 w-4 rounded border-neutral-300 accent-neutral-900"
                />
                Save as default workspace
              </label>
            </div>

            {memberships.map((m) => (
              <button
                key={m.workspace.id}
                type="button"
                disabled={selectingId !== null}
                onClick={() => void handleChoose(m.workspace.id)}
                className="w-full min-h-[64px] px-5 py-4 text-left hover:bg-neutral-50 flex items-center justify-between gap-4 disabled:opacity-50"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <Building2 className="h-5 w-5 text-neutral-600 mt-0.5 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-neutral-900 truncate">
                      {m.workspace.name}
                    </p>
                    <p className="text-xs text-neutral-600 mt-0.5">
                      {m.roleDefinition.display_name} · {m.staffProfile.display_name} · Timezone:{' '}
                      <span className="font-mono">{m.workspace.timezone}</span>
                    </p>
                  </div>
                </div>
                <span className="text-xs font-medium text-neutral-900 shrink-0">
                  {selectingId === m.workspace.id ? 'Opening...' : 'Open'}
                </span>
              </button>
            ))}

            <div className="px-5 py-3 bg-neutral-50 flex items-center justify-between gap-3">
              <span className="text-xs text-neutral-600">Invited to another newsroom workspace?</span>
              <Link
                to="/accept-invitation"
                className="text-xs font-medium text-neutral-900 underline underline-offset-2 hover:text-neutral-700"
              >
                Accept Invitation
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
