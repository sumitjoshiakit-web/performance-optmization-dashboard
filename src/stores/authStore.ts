import type { Session } from '@supabase/supabase-js';
import { create } from 'zustand';
import type { ProfileRow } from '../types/database';
import type { WorkspaceMembership } from '../types/domain';
import { getSupabaseClient, isSupabaseConfigured } from '../lib/supabase';
import {
  fetchUserContext,
  getCurrentSession,
  signInWithPassword,
  signOutSession,
  updateOwnProfile,
} from '../services/authService';
import { parseAppError } from '../utils/errors';

const ACTIVE_WS_STORAGE_PREFIX = 'nfo_active_workspace_';

function loadStoredWorkspaceId(userId: string): string | null {
  try {
    return localStorage.getItem(`${ACTIVE_WS_STORAGE_PREFIX}${userId}`);
  } catch {
    return null;
  }
}

function saveStoredWorkspaceId(userId: string, workspaceId: string | null): void {
  try {
    const key = `${ACTIVE_WS_STORAGE_PREFIX}${userId}`;
    if (workspaceId) {
      localStorage.setItem(key, workspaceId);
    } else {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage quota / private browsing errors
  }
}

function resolveInitialWorkspaceId(
  userId: string,
  profile: ProfileRow | null,
  memberships: WorkspaceMembership[]
): string | null {
  if (memberships.length === 0) return null;
  const validIds = new Set(memberships.map((m) => m.workspace.id));

  const stored = loadStoredWorkspaceId(userId);
  if (stored && validIds.has(stored)) {
    return stored;
  }

  if (profile?.default_workspace_id && validIds.has(profile.default_workspace_id)) {
    return profile.default_workspace_id;
  }

  if (memberships.length === 1) {
    return memberships[0].workspace.id;
  }

  // Multiple memberships and no default chosen yet: let user select workspace explicitly
  return null;
}

export interface AuthStoreState {
  initialized: boolean;
  loading: boolean;
  error: string | null;
  session: Session | null;
  profile: ProfileRow | null;
  memberships: WorkspaceMembership[];
  activeWorkspaceId: string | null;

  initialize: () => Promise<() => void>;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  refreshContext: () => Promise<void>;
  selectWorkspace: (workspaceId: string, persistAsDefault?: boolean) => Promise<void>;
  clearError: () => void;
}

export const useAuthStore = create<AuthStoreState>((set, get) => ({
  initialized: false,
  loading: true,
  error: null,
  session: null,
  profile: null,
  memberships: [],
  activeWorkspaceId: null,

  initialize: async () => {
    if (!isSupabaseConfigured) {
      set({ initialized: true, loading: false, session: null, profile: null, memberships: [], activeWorkspaceId: null });
      return () => {};
    }

    set({ loading: true, error: null });

    try {
      const session = await getCurrentSession();
      if (session?.user) {
        const ctx = await fetchUserContext(session.user.id);
        const activeWsId = resolveInitialWorkspaceId(
          session.user.id,
          ctx.profile,
          ctx.memberships
        );
        set({
          session,
          profile: ctx.profile,
          memberships: ctx.memberships,
          activeWorkspaceId: activeWsId,
          initialized: true,
          loading: false,
        });
      } else {
        set({
          session: null,
          profile: null,
          memberships: [],
          activeWorkspaceId: null,
          initialized: true,
          loading: false,
        });
      }
    } catch (err) {
      set({
        error: parseAppError(err).message,
        initialized: true,
        loading: false,
      });
    }

    const supabase = getSupabaseClient();
    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      const prevUserId = get().session?.user?.id ?? null;
      const nextUserId = nextSession?.user?.id ?? null;

      if (!nextSession) {
        set({
          session: null,
          profile: null,
          memberships: [],
          activeWorkspaceId: null,
          loading: false,
        });
        return;
      }

      set({ session: nextSession });
      if (prevUserId !== nextUserId) {
        void get().refreshContext();
      }
    });

    return () => {
      listener.subscription.unsubscribe();
    };
  },

  signIn: async (email: string, password: string) => {
    set({ loading: true, error: null });
    try {
      const session = await signInWithPassword(email, password);
      const ctx = await fetchUserContext(session.user.id);
      const activeWsId = resolveInitialWorkspaceId(
        session.user.id,
        ctx.profile,
        ctx.memberships
      );
      set({
        session,
        profile: ctx.profile,
        memberships: ctx.memberships,
        activeWorkspaceId: activeWsId,
        initialized: true,
        loading: false,
        error: null,
      });
    } catch (err) {
      const parsed = parseAppError(err);
      set({ loading: false, error: parsed.message });
      throw err;
    }
  },

  signOut: async () => {
    set({ loading: true, error: null });
    try {
      await signOutSession();
      set({
        session: null,
        profile: null,
        memberships: [],
        activeWorkspaceId: null,
        loading: false,
      });
    } catch (err) {
      const parsed = parseAppError(err);
      set({ loading: false, error: parsed.message });
      throw err;
    }
  },

  refreshContext: async () => {
    const session = get().session;
    if (!session?.user) return;
    set({ loading: true, error: null });
    try {
      const ctx = await fetchUserContext(session.user.id);
      const currentWsId = get().activeWorkspaceId;
      const stillValid = ctx.memberships.some((m) => m.workspace.id === currentWsId);
      const nextWsId = stillValid
        ? currentWsId
        : resolveInitialWorkspaceId(session.user.id, ctx.profile, ctx.memberships);

      set({
        profile: ctx.profile,
        memberships: ctx.memberships,
        activeWorkspaceId: nextWsId,
        loading: false,
      });
    } catch (err) {
      set({
        error: parseAppError(err).message,
        loading: false,
      });
    }
  },

  selectWorkspace: async (workspaceId: string, persistAsDefault = false) => {
    const { session, profile, memberships } = get();
    if (!session?.user) return;
    const target = memberships.find((m) => m.workspace.id === workspaceId);
    if (!target) {
      throw new Error('Selected workspace is not available for this account.');
    }

    saveStoredWorkspaceId(session.user.id, workspaceId);
    set({ activeWorkspaceId: workspaceId });

    if (persistAsDefault && profile) {
      try {
        const updatedProfile = await updateOwnProfile({
          fullName: profile.full_name,
          defaultWorkspaceId: workspaceId,
        });
        set({ profile: updatedProfile });
      } catch {
        // Non-blocking UI preference update failure; active workspace remains selected locally
      }
    }
  },

  clearError: () => set({ error: null }),
}));
