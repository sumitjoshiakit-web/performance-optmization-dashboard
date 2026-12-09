import { useMemo } from 'react';
import { useAuthStore } from '../stores/authStore';
import type { WorkspaceMembership } from '../types/domain';
import { getWorkspaceDateString } from '../utils/dates';

export function useActiveMembership(): {
  membership: WorkspaceMembership | null;
  userId: string | null;
  workspaceId: string | null;
  workspaceToday: string;
} {
  const session = useAuthStore((s) => s.session);
  const memberships = useAuthStore((s) => s.memberships);
  const activeWorkspaceId = useAuthStore((s) => s.activeWorkspaceId);

  const membership = useMemo(() => {
    if (!activeWorkspaceId) return null;
    return memberships.find((m) => m.workspace.id === activeWorkspaceId) ?? null;
  }, [memberships, activeWorkspaceId]);

  const workspaceToday = useMemo(() => {
    const tz = membership?.workspace.timezone ?? 'UTC';
    return getWorkspaceDateString(tz);
  }, [membership?.workspace.timezone]);

  return {
    membership,
    userId: session?.user?.id ?? null,
    workspaceId: membership?.workspace.id ?? null,
    workspaceToday,
  };
}
