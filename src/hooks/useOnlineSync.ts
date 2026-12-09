import { useEffect } from 'react';
import { useOfflineStore } from '../stores/offlineStore';
import { useToastStore } from '../stores/toastStore';

/**
 * Listens for browser online/offline transitions, keeps the IndexedDB outbox queue
 * synchronized for the currently authenticated user + active workspace, and
 * periodically processes eligible retries respecting exponential backoff.
 */
export function useOnlineSync(userId: string | null, workspaceId: string | null): void {
  const setOnlineStatus = useOfflineStore((s) => s.setOnlineStatus);
  const refreshQueue = useOfflineStore((s) => s.refreshQueue);
  const syncNow = useOfflineStore((s) => s.syncNow);
  const addToast = useToastStore((s) => s.addToast);

  useEffect(() => {
    void refreshQueue(userId, workspaceId);
  }, [userId, workspaceId, refreshQueue]);

  useEffect(() => {
    const runAutoSync = async () => {
      if (!userId || !workspaceId || !navigator.onLine) return;
      try {
        const summary = await syncNow(userId, workspaceId);
        if (summary.committed > 0) {
          addToast({
            variant: 'success',
            title: `Synced ${summary.committed} offline item${summary.committed === 1 ? '' : 's'}`,
          });
        }
        if (summary.quarantined > 0) {
          addToast({
            variant: 'warning',
            title: `${summary.quarantined} submission${summary.quarantined === 1 ? '' : 's'} moved to supervisor review`,
            description: 'Past the 24-hour offline grace window; preserved safely on the server.',
          });
        }
        if (summary.conflicts > 0) {
          addToast({
            variant: 'warning',
            title: `${summary.conflicts} version conflict${summary.conflicts === 1 ? '' : 's'} need resolution`,
            description: 'Open Offline Sync Queue to inspect and resolve.',
          });
        }
      } catch {
        // Handled per-item inside syncEngine
      }
    };

    const handleOnline = () => {
      setOnlineStatus(true);
      void runAutoSync();
    };

    const handleOffline = () => {
      setOnlineStatus(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    // Initial check when workspace mounts while online
    if (userId && workspaceId && navigator.onLine) {
      void runAutoSync();
    }

    const timer = window.setInterval(() => {
      const items = useOfflineStore.getState().items;
      const hasPending = items.some((i) => i.status === 'pending');
      if (hasPending && navigator.onLine) {
        void runAutoSync();
      }
    }, 15000);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.clearInterval(timer);
    };
  }, [userId, workspaceId, setOnlineStatus, syncNow, addToast]);
}
