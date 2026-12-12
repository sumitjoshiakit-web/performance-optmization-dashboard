import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import type { PermissionKey } from '../../types/database';
import { useActiveMembership } from '../../hooks/useActiveMembership';
import { useAuthStore } from '../../stores/authStore';
import { hasAnySupervisorCapability, hasPermission } from '../../utils/permissions';

export function ProtectedRoute({ children }: { children: ReactNode }) {
  const location = useLocation();
  const initialized = useAuthStore((s) => s.initialized);
  const loading = useAuthStore((s) => s.loading);
  const session = useAuthStore((s) => s.session);
  const activeWorkspaceId = useAuthStore((s) => s.activeWorkspaceId);

  if (!initialized || loading) {
    return (
      <div className="min-h-screen bg-neutral-50 flex items-center justify-center p-6">
        <div className="text-sm text-neutral-600">Loading workspace session...</div>
      </div>
    );
  }

  if (!session) {
    return (
      <Navigate
        to="/login"
        state={{ from: `${location.pathname}${location.search}` }}
        replace
      />
    );
  }

  if (!activeWorkspaceId && location.pathname !== '/select-workspace') {
    return <Navigate to="/select-workspace" replace />;
  }

  return <>{children}</>;
}

export function PermissionRoute({
  children,
  requiredAny,
  requireSupervisor,
}: {
  children: ReactNode;
  requiredAny?: PermissionKey[];
  requireSupervisor?: boolean;
}) {
  const { membership } = useActiveMembership();

  if (!membership) {
    return <Navigate to="/select-workspace" replace />;
  }

  if (requireSupervisor && !hasAnySupervisorCapability(membership.permissions)) {
    return <Navigate to="/unauthorized" replace />;
  }

  if (requiredAny && requiredAny.length > 0) {
    const allowed = requiredAny.some((key) => hasPermission(membership.permissions, key));
    if (!allowed) {
      return <Navigate to="/unauthorized" replace />;
    }
  }

  return <>{children}</>;
}
