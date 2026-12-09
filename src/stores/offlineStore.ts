import { create } from 'zustand';
import type { OutboxQueueItem, SyncRunSummary } from '../types/offline';
import {
  deleteOutboxItem,
  listAllUnsyncedItemsForUser,
  listOutboxItems,
} from '../features/offline/indexedDb';
import {
  resolveQueuedConflict,
  retryFailedOutboxItem,
  syncWorkspaceOutbox,
} from '../features/offline/syncEngine';
import { createSupabaseOutboxExecutor } from '../services/rpcGateway';

export interface OfflineStoreState {
  isOnline: boolean;
  isSyncing: boolean;
  items: OutboxQueueItem[];
  totalUserUnsyncedCount: number;
  lastSyncedAt: string | null;
  lastSummary: SyncRunSummary | null;

  setOnlineStatus: (online: boolean) => void;
  refreshQueue: (userId: string | null, workspaceId: string | null) => Promise<void>;
  syncNow: (
    userId: string,
    workspaceId: string,
    options?: { forceRetry?: boolean }
  ) => Promise<SyncRunSummary>;
  retryItem: (itemId: string, userId: string, workspaceId: string) => Promise<void>;
  resolveConflictItem: (params: {
    itemId: string;
    userId: string;
    workspaceId: string;
    strategy: 'accept_server' | 'keep_local';
    updatedPayload?: Record<string, unknown>;
  }) => Promise<void>;
  dismissQuarantinedOrFailedItem: (
    itemId: string,
    userId: string,
    workspaceId: string
  ) => Promise<void>;
}

export const useOfflineStore = create<OfflineStoreState>((set, get) => ({
  isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
  isSyncing: false,
  items: [],
  totalUserUnsyncedCount: 0,
  lastSyncedAt: null,
  lastSummary: null,

  setOnlineStatus: (online) => set({ isOnline: online }),

  refreshQueue: async (userId, workspaceId) => {
    if (!userId) {
      set({ items: [], totalUserUnsyncedCount: 0 });
      return;
    }

    const [workspaceItems, allUnsynced] = await Promise.all([
      workspaceId ? listOutboxItems(userId, workspaceId) : Promise.resolve([]),
      listAllUnsyncedItemsForUser(userId),
    ]);

    set({
      items: workspaceItems,
      totalUserUnsyncedCount: allUnsynced.length,
    });
  },

  syncNow: async (userId, workspaceId, options) => {
    if (get().isSyncing) {
      return (
        get().lastSummary ?? {
          processed: 0,
          committed: 0,
          deduplicated: 0,
          conflicts: 0,
          quarantined: 0,
          failed: 0,
          skipped: 0,
        }
      );
    }

    set({ isSyncing: true });
    try {
      const executor = createSupabaseOutboxExecutor();
      const summary = await syncWorkspaceOutbox({
        userId,
        workspaceId,
        executor,
        forceRetry: options?.forceRetry ?? false,
      });
      await get().refreshQueue(userId, workspaceId);
      set({
        isSyncing: false,
        lastSyncedAt: new Date().toISOString(),
        lastSummary: summary,
      });
      return summary;
    } catch (err) {
      set({ isSyncing: false });
      throw err;
    }
  },

  retryItem: async (itemId, userId, workspaceId) => {
    await retryFailedOutboxItem(itemId, userId);
    await get().refreshQueue(userId, workspaceId);
    if (get().isOnline) {
      await get().syncNow(userId, workspaceId, { forceRetry: true });
    }
  },

  resolveConflictItem: async ({
    itemId,
    userId,
    workspaceId,
    strategy,
    updatedPayload,
  }) => {
    const executor = createSupabaseOutboxExecutor();
    await resolveQueuedConflict({
      itemId,
      userId,
      strategy,
      updatedPayload,
      executor,
    });
    await get().refreshQueue(userId, workspaceId);
    if (get().isOnline) {
      await get().syncNow(userId, workspaceId);
    }
  },

  dismissQuarantinedOrFailedItem: async (itemId, userId, workspaceId) => {
    await deleteOutboxItem(itemId);
    await get().refreshQueue(userId, workspaceId);
  },
}));
