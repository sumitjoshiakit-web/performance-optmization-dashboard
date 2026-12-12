import { useState } from 'react';
import { AlertTriangle, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import type { OutboxQueueItem } from '../../types/offline';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { EmptyState } from '../../components/DataStates';
import { Modal } from '../../components/Modal';
import { useActiveMembership } from '../../hooks/useActiveMembership';
import { useOfflineStore } from '../../stores/offlineStore';
import { useToastStore } from '../../stores/toastStore';
import { formatDisplayDateTime } from '../../utils/dates';
import { logPerformanceOptimizationInteraction } from '../../utils/analytics';
import { parseAppError } from '../../utils/errors';

const STATUS_DISPLAY: Record<string, { label: string; className: string }> = {
  pending: { label: 'Pending Sync', className: 'text-neutral-800 font-medium' },
  syncing: { label: 'Syncing...', className: 'text-neutral-700 font-medium' },
  conflict: { label: 'Version Conflict', className: 'text-amber-800 font-semibold' },
  failed: { label: 'Failed (Preserved)', className: 'text-red-700 font-semibold' },
  quarantined: { label: 'Quarantined on Server', className: 'text-amber-800 font-medium' },
  synced: { label: 'Synced', className: 'text-emerald-700 font-medium' },
};

export function OfflineQueuePage() {
  const { membership, userId, workspaceId } = useActiveMembership();
  const isOnline = useOfflineStore((s) => s.isOnline);
  const isSyncing = useOfflineStore((s) => s.isSyncing);
  const items = useOfflineStore((s) => s.items);
  const syncNow = useOfflineStore((s) => s.syncNow);
  const retryItem = useOfflineStore((s) => s.retryItem);
  const resolveConflictItem = useOfflineStore((s) => s.resolveConflictItem);
  const dismissItem = useOfflineStore((s) => s.dismissQuarantinedOrFailedItem);
  const addToast = useToastStore((s) => s.addToast);

  const [conflictItem, setConflictItem] = useState<OutboxQueueItem | null>(null);
  const [resolvingStrategy, setResolvingStrategy] = useState<
    'accept_server' | 'keep_local' | null
  >(null);
  const [dismissTarget, setDismissTarget] = useState<OutboxQueueItem | null>(null);

  const handleSyncAll = async () => {
    if (!userId || !workspaceId) return;
    try {
      const summary = await syncNow(userId, workspaceId, { forceRetry: true });
      addToast({
        variant: summary.failed > 0 || summary.conflicts > 0 ? 'warning' : 'success',
        title: `Processed ${summary.processed} item(s)`,
        description: `${summary.committed + summary.deduplicated} saved · ${summary.conflicts} conflict(s) · ${summary.quarantined} quarantined · ${summary.failed} failed`,
      });
      if (summary.committed + summary.deduplicated + summary.quarantined > 0) {
        logPerformanceOptimizationInteraction();
      }
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Sync run failed',
        description: parseAppError(err).message,
      });
    }
  };

  const handleRetryOne = async (itemId: string) => {
    if (!userId || !workspaceId) return;
    try {
      await retryItem(itemId, userId, workspaceId);
      addToast({ variant: 'info', title: 'Retry queued' });
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Retry failed',
        description: parseAppError(err).message,
      });
    }
  };

  const handleResolveConflict = async (strategy: 'accept_server' | 'keep_local') => {
    if (!conflictItem || !userId || !workspaceId) return;
    setResolvingStrategy(strategy);
    try {
      await resolveConflictItem({
        itemId: conflictItem.id,
        userId,
        workspaceId,
        strategy,
      });
      addToast({
        variant: 'success',
        title:
          strategy === 'accept_server'
            ? 'Server version accepted'
            : 'Local changes re-applied over server version',
      });
      logPerformanceOptimizationInteraction();
      setConflictItem(null);
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Conflict resolution failed',
        description: parseAppError(err).message,
      });
    } finally {
      setResolvingStrategy(null);
    }
  };

  const handleConfirmDismiss = async () => {
    if (!dismissTarget || !userId || !workspaceId) return;
    await dismissItem(dismissTarget.id, userId, workspaceId);
    setDismissTarget(null);
    addToast({ variant: 'info', title: 'Removed item from local outbox view' });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-neutral-900">
            Offline Sync Queue & Conflict Resolution
          </h1>
          <p className="text-sm text-neutral-600 mt-0.5">
            Scoped strictly to your account and active workspace ({membership?.workspace.name}).
            Mutations execute in per-aggregate FIFO order with UUID idempotency keys.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleSyncAll()}
          disabled={!isOnline || isSyncing || items.length === 0}
          className="min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 disabled:opacity-50 inline-flex items-center gap-2 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`h-4 w-4 ${isSyncing ? 'animate-spin' : ''}`} />
          {isSyncing ? 'Syncing...' : 'Sync Queue Now'}
        </button>
      </div>

      <div className="border border-neutral-200 bg-white rounded-md px-4 py-3 text-xs text-neutral-700 flex flex-wrap items-center justify-between gap-2">
        <span>
          Connectivity:{' '}
          <strong className={isOnline ? 'text-emerald-700' : 'text-amber-800'}>
            {isOnline ? 'Online' : 'Offline'}
          </strong>
        </span>
        <span className="font-mono tabular-nums">
          Total Items in Local Workspace Outbox: {items.length}
        </span>
      </div>

      {items.length === 0 ? (
        <EmptyState
          title="Offline outbox is empty"
          description="All offline performance logs and edits for this workspace have synced cleanly to PostgreSQL."
        />
      ) : (
        <div className="border border-neutral-200 bg-white rounded-md overflow-x-auto">
          <table className="w-full text-sm text-left border-collapse">
            <thead>
              <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600 uppercase tracking-wide">
                <th className="px-4 py-3">Queued Operation</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Attempts / Retry</th>
                <th className="px-4 py-3">Details</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {items.map((item) => {
                const statusInfo = STATUS_DISPLAY[item.status] ?? {
                  label: item.status,
                  className: 'text-neutral-700',
                };
                return (
                  <tr key={item.id} className="hover:bg-neutral-50">
                    <td className="px-4 py-3 align-top">
                      <p className="font-medium text-neutral-900">{item.summaryLabel}</p>
                      <p className="text-xs font-mono text-neutral-500 mt-0.5">
                        {item.operationType.toUpperCase()} · {item.entityType} · Key{' '}
                        {item.id.slice(0, 8)}
                      </p>
                      <p className="text-[11px] font-mono text-neutral-400">
                        Queued{' '}
                        {formatDisplayDateTime(item.createdAt, membership?.workspace.timezone)}
                      </p>
                    </td>
                    <td className="px-4 py-3 align-top text-xs whitespace-nowrap">
                      <span className={statusInfo.className}>{statusInfo.label}</span>
                    </td>
                    <td className="px-4 py-3 align-top font-mono text-xs tabular-nums text-neutral-600 whitespace-nowrap">
                      <div>Attempts: {item.attemptCount}</div>
                      {item.nextRetryAt && (
                        <div className="text-[11px] text-neutral-500">
                          Next:{' '}
                          {formatDisplayDateTime(
                            item.nextRetryAt,
                            membership?.workspace.timezone
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 align-top text-xs text-neutral-600 max-w-sm">
                      {item.lastError || 'Waiting for connectivity or next sync cycle.'}
                    </td>
                    <td className="px-4 py-3 align-top text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        {item.status === 'conflict' && (
                          <button
                            type="button"
                            onClick={() => setConflictItem(item)}
                            className="min-h-[36px] px-3 rounded bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 inline-flex items-center gap-1"
                          >
                            <AlertTriangle className="h-3.5 w-3.5" />
                            Resolve Conflict
                          </button>
                        )}
                        {(item.status === 'failed' || item.status === 'pending') && (
                          <button
                            type="button"
                            disabled={!isOnline || isSyncing}
                            onClick={() => void handleRetryOne(item.id)}
                            className="min-h-[36px] px-2.5 rounded border border-neutral-300 bg-white text-xs font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-50 inline-flex items-center gap-1"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            Retry
                          </button>
                        )}
                        {(item.status === 'quarantined' || item.status === 'failed') && (
                          <button
                            type="button"
                            onClick={() => setDismissTarget(item)}
                            aria-label="Remove item from local queue"
                            className="min-h-[36px] min-w-[36px] rounded border border-neutral-300 bg-white text-red-700 hover:bg-red-50 inline-flex items-center justify-center"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Conflict Resolution Modal */}
      <Modal
        open={Boolean(conflictItem)}
        onClose={() => setConflictItem(null)}
        title="Resolve Version Conflict"
        description={
          conflictItem
            ? `Your local edit expected v${conflictItem.baseVersion}, but the server record is now at v${conflictItem.serverVersion}. Choose how to resolve.`
            : undefined
        }
        maxWidthClass="max-w-2xl"
      >
        {conflictItem && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="border border-neutral-200 rounded-md p-3.5 bg-neutral-50">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-neutral-700 mb-2">
                  Your Local Changes (Base v{conflictItem.baseVersion})
                </h3>
                <pre className="text-xs font-mono text-neutral-800 whitespace-pre-wrap break-words max-h-60 overflow-y-auto">
                  {JSON.stringify(conflictItem.payload, null, 2)}
                </pre>
              </div>
              <div className="border border-neutral-200 rounded-md p-3.5 bg-white">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-neutral-700 mb-2">
                  Current Server Snapshot (v{conflictItem.serverVersion})
                </h3>
                <pre className="text-xs font-mono text-neutral-800 whitespace-pre-wrap break-words max-h-60 overflow-y-auto">
                  {JSON.stringify(conflictItem.serverSnapshot ?? {}, null, 2)}
                </pre>
              </div>
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={resolvingStrategy !== null || !isOnline}
                onClick={() => void handleResolveConflict('accept_server')}
                className="min-h-[44px] px-4 rounded-md border border-neutral-300 bg-white text-sm font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
              >
                {resolvingStrategy === 'accept_server'
                  ? 'Accepting Server...'
                  : 'Accept Server Version'}
              </button>
              <button
                type="button"
                disabled={resolvingStrategy !== null || !isOnline}
                onClick={() => void handleResolveConflict('keep_local')}
                className="min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 disabled:opacity-50"
              >
                {resolvingStrategy === 'keep_local'
                  ? 'Applying Local...'
                  : 'Keep Local & Overwrite Server'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(dismissTarget)}
        onClose={() => setDismissTarget(null)}
        onConfirm={handleConfirmDismiss}
        title="Remove local queue entry"
        description={
          dismissTarget?.status === 'quarantined'
            ? 'This quarantined submission is already preserved on the server for supervisor review. Removing it only clears the local notice from this browser.'
            : 'This permanently deletes the failed local entry from this browser. Only discard it if you no longer want to retry or resubmit.'
        }
        confirmLabel="Remove Entry"
        destructive
      />
    </div>
  );
}
