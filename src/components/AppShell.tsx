import { useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Building2,
  ClipboardCheck,
  ClipboardList,
  CloudOff,
  LayoutDashboard,
  LogOut,
  Menu,
  RefreshCw,
  Settings,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { useActiveMembership } from '../hooks/useActiveMembership';
import { useOnlineSync } from '../hooks/useOnlineSync';
import { useAuthStore } from '../stores/authStore';
import { useOfflineStore } from '../stores/offlineStore';
import { useToastStore } from '../stores/toastStore';
import { hasAnySupervisorCapability, hasPermission } from '../utils/permissions';
import { ConfirmDialog } from './ConfirmDialog';

interface NavItem {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  visible: boolean;
  count?: number;
}

export function AppShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const profile = useAuthStore((s) => s.profile);
  const memberships = useAuthStore((s) => s.memberships);
  const selectWorkspace = useAuthStore((s) => s.selectWorkspace);
  const signOut = useAuthStore((s) => s.signOut);

  const { membership, userId, workspaceId } = useActiveMembership();
  useOnlineSync(userId, workspaceId);

  const isOnline = useOfflineStore((s) => s.isOnline);
  const isSyncing = useOfflineStore((s) => s.isSyncing);
  const queueItems = useOfflineStore((s) => s.items);
  const totalUserUnsyncedCount = useOfflineStore((s) => s.totalUserUnsyncedCount);
  const syncNow = useOfflineStore((s) => s.syncNow);
  const addToast = useToastStore((s) => s.addToast);

  const permissions = membership?.permissions;
  const pendingCount = queueItems.filter(
    (i) => i.status === 'pending' || i.status === 'syncing'
  ).length;
  const attentionCount = queueItems.filter(
    (i) => i.status === 'conflict' || i.status === 'failed'
  ).length;

  const navItems: NavItem[] = [
    {
      to: '/dashboard',
      label: 'Staff Dashboard',
      icon: LayoutDashboard,
      visible: true,
    },
    {
      to: '/log',
      label: 'Performance Log',
      icon: ClipboardCheck,
      visible: true,
    },
    {
      to: '/supervisor',
      label: 'Supervisor Overview',
      icon: ShieldCheck,
      visible: hasAnySupervisorCapability(permissions),
    },
    {
      to: '/assignments',
      label: 'Work Assignments',
      icon: ClipboardList,
      visible:
        hasPermission(permissions, 'can_manage_assignments') ||
        hasPermission(permissions, 'can_view_workspace_logs'),
    },
    {
      to: '/staff',
      label: 'Staff Directory',
      icon: Users,
      visible:
        hasPermission(permissions, 'can_manage_staff') ||
        hasPermission(permissions, 'can_view_workspace_logs'),
    },
    {
      to: '/reports',
      label: 'Performance Reports',
      icon: BarChart3,
      visible: true,
    },
    {
      to: '/offline-queue',
      label: 'Offline Sync Queue',
      icon: CloudOff,
      visible: true,
      count: pendingCount + attentionCount,
    },
    {
      to: '/settings',
      label: 'Workspace Settings',
      icon: Settings,
      visible: hasPermission(permissions, 'can_configure_workspace'),
    },
  ].filter((item) => item.visible);

  const currentNav = navItems.find((item) => location.pathname.startsWith(item.to));

  const handleWorkspaceChange = async (nextWsId: string) => {
    try {
      await selectWorkspace(nextWsId, true);
      setMobileMenuOpen(false);
      addToast({
        variant: 'info',
        title: 'Workspace switched',
      });
    } catch {
      addToast({
        variant: 'error',
        title: 'Unable to switch workspace',
      });
    }
  };

  const handleSyncTrigger = async () => {
    if (!userId || !workspaceId) return;
    try {
      const summary = await syncNow(userId, workspaceId, { forceRetry: true });
      if (summary.processed === 0) {
        addToast({ variant: 'info', title: 'Offline queue is up to date' });
      } else {
        addToast({
          variant: summary.failed > 0 || summary.conflicts > 0 ? 'warning' : 'success',
          title: `Sync complete: ${summary.committed + summary.deduplicated} saved, ${summary.conflicts} conflict(s), ${summary.quarantined} quarantined`,
        });
      }
    } catch {
      addToast({ variant: 'error', title: 'Sync could not complete' });
    }
  };

  const handleLogoutClick = () => {
    if (totalUserUnsyncedCount > 0) {
      setLogoutConfirmOpen(true);
    } else {
      void performLogout();
    }
  };

  const performLogout = async () => {
    setSigningOut(true);
    try {
      await signOut();
      navigate('/login', { replace: true });
    } finally {
      setSigningOut(false);
      setLogoutConfirmOpen(false);
    }
  };

  const renderSidebarContent = () => (
    <div className="flex flex-col h-full bg-white border-r border-neutral-200">
      <div className="px-4 py-4 border-b border-neutral-200">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-neutral-500">
              Newsroom Floor Ops
            </p>
            <p className="text-sm font-semibold text-neutral-900 truncate mt-0.5">
              {membership?.workspace.name ?? 'No Workspace'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Close navigation menu"
            className="lg:hidden min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-md text-neutral-600 hover:bg-neutral-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {memberships.length > 1 && (
          <div className="mt-3">
            <label htmlFor="workspace-switcher" className="sr-only">
              Active Workspace
            </label>
            <div className="relative">
              <Building2 className="h-3.5 w-3.5 text-neutral-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select
                id="workspace-switcher"
                value={workspaceId ?? ''}
                onChange={(e) => void handleWorkspaceChange(e.target.value)}
                className="w-full min-h-[44px] pl-8 pr-3 text-xs font-medium text-neutral-900 bg-neutral-50 border border-neutral-300 rounded-md"
              >
                {memberships.map((m) => (
                  <option key={m.workspace.id} value={m.workspace.id}>
                    {m.workspace.name} ({m.roleDefinition.display_name})
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
      </div>

      <nav aria-label="Primary" className="flex-1 overflow-y-auto px-2.5 py-3 space-y-1">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              onClick={() => setMobileMenuOpen(false)}
              className={({ isActive }) =>
                `min-h-[44px] px-3 rounded-md flex items-center justify-between gap-2 text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-neutral-900 text-white'
                    : 'text-neutral-700 hover:bg-neutral-100 hover:text-neutral-900'
                }`
              }
            >
              <span className="flex items-center gap-2.5 truncate">
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </span>
              {item.count !== undefined && item.count > 0 && (
                <span className="font-mono text-xs tabular-nums opacity-90">
                  {item.count}
                </span>
              )}
            </NavLink>
          );
        })}
      </nav>

      <div className="px-4 py-3.5 border-t border-neutral-200 space-y-2.5">
        <div className="text-xs">
          <p className="font-semibold text-neutral-900 truncate">
            {membership?.staffProfile.display_name ?? profile?.full_name ?? 'Account'}
          </p>
          <p className="text-neutral-600 truncate">
            {membership?.roleDefinition.display_name ?? 'Member'} ·{' '}
            {membership?.workspace.timezone ?? 'UTC'}
          </p>
        </div>

        <button
          type="button"
          onClick={handleLogoutClick}
          className="w-full min-h-[44px] px-3 rounded-md border border-neutral-300 bg-white text-sm font-medium text-neutral-800 hover:bg-neutral-50 inline-flex items-center justify-center gap-2"
        >
          <LogOut className="h-4 w-4" />
          Sign Out
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-neutral-50 text-neutral-900">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:bg-neutral-900 focus:text-white focus:px-4 focus:py-2 focus:rounded-md"
      >
        Skip to main content
      </a>

      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen">
        {renderSidebarContent()}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-neutral-950/40"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-50 w-72 max-w-[85vw] h-full">
            {renderSidebarContent()}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-14 bg-white border-b border-neutral-200 px-4 lg:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden min-h-[44px] min-w-[44px] -ml-2 inline-flex items-center justify-center rounded-md text-neutral-700 hover:bg-neutral-100"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <p className="text-xs text-neutral-500 hidden sm:block truncate">
                {membership?.workspace.name} / {currentNav?.label ?? 'Workspace'}
              </p>
              <h1 className="text-sm font-semibold text-neutral-900 truncate sm:hidden">
                {currentNav?.label ?? 'Workspace'}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <div className="text-xs text-right hidden sm:block">
              <span
                className={
                  !isOnline
                    ? 'font-semibold text-amber-800'
                    : attentionCount > 0
                      ? 'font-semibold text-red-700'
                      : 'text-neutral-600'
                }
              >
                {!isOnline
                  ? 'Offline Mode'
                  : isSyncing
                    ? 'Syncing...'
                    : attentionCount > 0
                      ? `${attentionCount} Sync Issue${attentionCount === 1 ? '' : 's'}`
                      : pendingCount > 0
                        ? `${pendingCount} Queued`
                        : 'Connected'}
              </span>
            </div>

            {(pendingCount > 0 || attentionCount > 0) && (
              <button
                type="button"
                onClick={() => void handleSyncTrigger()}
                disabled={!isOnline || isSyncing}
                className="min-h-[44px] px-3 rounded-md border border-neutral-300 bg-white text-xs font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                Sync Now
              </button>
            )}
          </div>
        </header>

        <main id="main-content" className="flex-1 p-4 lg:p-6 max-w-7xl w-full mx-auto">
          <Outlet />
        </main>
      </div>

      <ConfirmDialog
        open={logoutConfirmOpen}
        onClose={() => setLogoutConfirmOpen(false)}
        onConfirm={performLogout}
        title="Unsynced offline items remain"
        description={`You have ${totalUserUnsyncedCount} unsynced offline item${
          totalUserUnsyncedCount === 1 ? '' : 's'
        } stored locally in this browser. Your data will remain safely isolated under your account and will NOT sync under another user, but will stay unsynced until you sign back in. Do you want to sign out anyway?`}
        confirmLabel="Sign Out Anyway"
        cancelLabel="Stay Signed In"
        destructive
        busy={signingOut}
      />
    </div>
  );
}
