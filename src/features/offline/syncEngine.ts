import type {
  ConflictResolutionResponse,
  OutboxEntityType,
  OutboxMutationResponse,
  OutboxOperationType,
} from '../../types/database';
import type { OutboxQueueItem, SyncRunSummary } from '../../types/offline';
import { parseAppError } from '../../utils/errors';
import {
  deleteOutboxItem,
  getOutboxItemById,
  listOutboxItems,
  putOutboxItem,
} from './indexedDb';

export interface OutboxMutationExecutor {
  getAuthenticatedUserId: () => Promise<string | null>;
  applyOutboxMutation: (params: {
    p_workspace_id: string;
    p_idempotency_key: string;
    p_operation_type: OutboxOperationType;
    p_entity_type: OutboxEntityType;
    p_entity_id: string;
    p_base_version: number | null;
    p_payload: Record<string, unknown>;
  }) => Promise<OutboxMutationResponse>;
  resolveOutboxConflict: (params: {
    p_workspace_id: string;
    p_idempotency_key: string;
    p_entity_type: 'daily_performance_logs' | 'work_assignments';
    p_entity_id: string;
    p_expected_server_version: number;
    p_resolution_strategy: 'accept_server' | 'keep_local';
    p_payload: Record<string, unknown>;
  }) => Promise<ConflictResolutionResponse>;
}

const BASE_BACKOFF_MS = 2000;
const MAX_BACKOFF_MS = 60000;
const MAX_AUTO_ATTEMPTS = 6;

export function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Calculates bounded exponential backoff with deterministic-friendly jitter hook.
 */
export function computeRetryDelayMs(
  attemptCount: number,
  randomFn: () => number = Math.random
): number {
  const exp = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, Math.max(0, attemptCount - 1)));
  const jitter = Math.floor(randomFn() * Math.min(1000, exp * 0.25));
  return exp + jitter;
}

export interface EnqueueMutationInput {
  userId: string;
  workspaceId: string;
  operationType: OutboxOperationType;
  entityType: OutboxEntityType;
  entityId?: string;
  baseVersion: number | null;
  payload: Record<string, unknown>;
  summaryLabel: string;
  idempotencyKey?: string;
}

let monotonicEnqueueSeq = 0;

export async function enqueueOutboxMutation(
  input: EnqueueMutationInput
): Promise<OutboxQueueItem> {
  const now = new Date().toISOString();
  monotonicEnqueueSeq += 1;
  const entityId = input.entityId ?? generateUuid();
  const item: OutboxQueueItem = {
    id: input.idempotencyKey ?? generateUuid(),
    userId: input.userId,
    workspaceId: input.workspaceId,
    aggregateKey: `${input.entityType}:${entityId}`,
    operationType: input.operationType,
    entityType: input.entityType,
    entityId,
    baseVersion: input.baseVersion,
    payload: input.payload,
    status: 'pending',
    sequence: monotonicEnqueueSeq,
    createdAt: now,
    updatedAt: now,
    attemptCount: 0,
    nextRetryAt: null,
    lastError: null,
    lastErrorCode: null,
    serverVersion: null,
    serverSnapshot: null,
    quarantineId: null,
    quarantineRecord: null,
    summaryLabel: input.summaryLabel,
  };

  await putOutboxItem(item);
  return item;
}

/**
 * Processes pending outbox items strictly for (userId, workspaceId) with:
 * - Strict authenticated JWT user match check (NEVER sync User A's items under User B's JWT)
 * - Strict per-aggregate FIFO ordering (`entityType:entityId`)
 * - Exponential backoff with jitter for transient network / 5xx errors
 * - Preservation of conflicts, quarantined items, and terminal failures (never silent discard)
 */
export async function syncWorkspaceOutbox(options: {
  userId: string;
  workspaceId: string;
  executor: OutboxMutationExecutor;
  forceRetry?: boolean;
  nowMs?: number;
  randomFn?: () => number;
}): Promise<SyncRunSummary> {
  const {
    userId,
    workspaceId,
    executor,
    forceRetry = false,
    nowMs = Date.now(),
    randomFn = Math.random,
  } = options;

  const summary: SyncRunSummary = {
    processed: 0,
    committed: 0,
    deduplicated: 0,
    conflicts: 0,
    quarantined: 0,
    failed: 0,
    skipped: 0,
  };

  // CRITICAL SECURITY CHECK: verify active authenticated session matches the queue owner
  const authenticatedUserId = await executor.getAuthenticatedUserId();
  if (!authenticatedUserId || authenticatedUserId !== userId) {
    return summary;
  }

  const allItems = await listOutboxItems(userId, workspaceId);
  const blockedAggregates = new Set<string>();

  for (const item of allItems) {
    // Already terminal / awaiting manual user resolution: block later operations on same aggregate
    if (item.status === 'conflict' || item.status === 'failed') {
      blockedAggregates.add(item.aggregateKey);
      continue;
    }

    if (item.status === 'quarantined' || item.status === 'synced') {
      continue;
    }

    // Strict per-aggregate FIFO: if an earlier mutation on this aggregate is blocked or deferred, skip later ones
    if (blockedAggregates.has(item.aggregateKey)) {
      summary.skipped += 1;
      continue;
    }

    // Respect exponential backoff schedule unless user triggered manual "Retry Now"
    if (
      !forceRetry &&
      item.nextRetryAt &&
      new Date(item.nextRetryAt).getTime() > nowMs
    ) {
      blockedAggregates.add(item.aggregateKey);
      summary.skipped += 1;
      continue;
    }

    // Re-verify session identity right before dispatching each RPC
    const currentUid = await executor.getAuthenticatedUserId();
    if (!currentUid || currentUid !== item.userId) {
      break;
    }

    summary.processed += 1;
    const syncingItem: OutboxQueueItem = {
      ...item,
      status: 'syncing',
      updatedAt: new Date(nowMs).toISOString(),
    };
    await putOutboxItem(syncingItem);

    try {
      const response = await executor.applyOutboxMutation({
        p_workspace_id: item.workspaceId,
        p_idempotency_key: item.id,
        p_operation_type: item.operationType,
        p_entity_type: item.entityType,
        p_entity_id: item.entityId,
        p_base_version: item.baseVersion,
        p_payload: item.payload,
      });

      const resolvedAt = new Date().toISOString();

      if (response.status === 'committed') {
        summary.committed += 1;
        await deleteOutboxItem(item.id);
      } else if (response.status === 'deduplicated') {
        const inner = response.original_response;
        if (inner && inner.status === 'quarantined') {
          summary.quarantined += 1;
          await putOutboxItem({
            ...item,
            status: 'quarantined',
            updatedAt: resolvedAt,
            quarantineId: inner.quarantine_id,
            quarantineRecord: inner.quarantine_record,
            lastError:
              'Submitted after the 24-hour offline grace window. Preserved on the server for supervisor review.',
            lastErrorCode: inner.reason,
            nextRetryAt: null,
          });
        } else {
          summary.deduplicated += 1;
          await deleteOutboxItem(item.id);
        }
      } else if (response.status === 'quarantined') {
        summary.quarantined += 1;
        await putOutboxItem({
          ...item,
          status: 'quarantined',
          updatedAt: resolvedAt,
          quarantineId: response.quarantine_id,
          quarantineRecord: response.quarantine_record,
          lastError:
            'Submitted after the 24-hour offline grace window. Preserved on the server for supervisor review.',
          lastErrorCode: response.reason,
          nextRetryAt: null,
        });
      } else if (response.status === 'conflict') {
        summary.conflicts += 1;
        blockedAggregates.add(item.aggregateKey);
        await putOutboxItem({
          ...item,
          status: 'conflict',
          updatedAt: resolvedAt,
          serverVersion: response.server_version,
          serverSnapshot: response.server_snapshot,
          lastError: `Version conflict: expected v${response.expected_version}, server is at v${response.server_version}.`,
          lastErrorCode: 'version_conflict',
          nextRetryAt: null,
        });
      }
    } catch (err) {
      const parsed = parseAppError(err);
      const nextAttempts = item.attemptCount + 1;
      blockedAggregates.add(item.aggregateKey);

      if (parsed.isRetryable && nextAttempts < MAX_AUTO_ATTEMPTS) {
        const delayMs = computeRetryDelayMs(nextAttempts, randomFn);
        const retryAt = new Date(nowMs + delayMs).toISOString();
        await putOutboxItem({
          ...item,
          status: 'pending',
          attemptCount: nextAttempts,
          nextRetryAt: retryAt,
          lastError: parsed.message,
          lastErrorCode: parsed.code,
          updatedAt: new Date(nowMs).toISOString(),
        });
      } else {
        summary.failed += 1;
        await putOutboxItem({
          ...item,
          status: 'failed',
          attemptCount: nextAttempts,
          nextRetryAt: null,
          lastError: parsed.message,
          lastErrorCode: parsed.code,
          updatedAt: new Date(nowMs).toISOString(),
        });
      }
    }
  }

  return summary;
}

export async function retryFailedOutboxItem(
  itemId: string,
  userId: string
): Promise<OutboxQueueItem | null> {
  const item = await getOutboxItemById(itemId);
  if (!item || item.userId !== userId) {
    return null;
  }

  const updated: OutboxQueueItem = {
    ...item,
    status: 'pending',
    nextRetryAt: null,
    lastError: null,
    lastErrorCode: null,
    updatedAt: new Date().toISOString(),
  };
  await putOutboxItem(updated);
  return updated;
}

export async function resolveQueuedConflict(options: {
  itemId: string;
  userId: string;
  strategy: 'accept_server' | 'keep_local';
  updatedPayload?: Record<string, unknown>;
  executor: OutboxMutationExecutor;
}): Promise<ConflictResolutionResponse> {
  const { itemId, userId, strategy, updatedPayload, executor } = options;

  const authenticatedUserId = await executor.getAuthenticatedUserId();
  if (!authenticatedUserId || authenticatedUserId !== userId) {
    throw new Error('Active authenticated session does not match queued item owner.');
  }

  const item = await getOutboxItemById(itemId);
  if (!item || item.userId !== userId) {
    throw new Error('Queued conflict item not found.');
  }

  if (
    item.entityType !== 'daily_performance_logs' &&
    item.entityType !== 'work_assignments'
  ) {
    throw new Error('Conflict resolution RPC is only supported for logs and assignments.');
  }

  const expectedServerVersion = item.serverVersion ?? item.baseVersion ?? 1;
  // Generate a fresh idempotency key for the resolution attempt so payload changes never trigger idempotency_payload_mismatch
  const resolutionKey = generateUuid();
  const payloadToSend = updatedPayload ?? item.payload;

  const response = await executor.resolveOutboxConflict({
    p_workspace_id: item.workspaceId,
    p_idempotency_key: resolutionKey,
    p_entity_type: item.entityType,
    p_entity_id: item.entityId,
    p_expected_server_version: expectedServerVersion,
    p_resolution_strategy: strategy,
    p_payload: payloadToSend,
  });

  if (
    response.status === 'accepted_server' ||
    response.status === 'committed' ||
    response.status === 'deduplicated'
  ) {
    await deleteOutboxItem(item.id);
  } else if (response.status === 'conflict') {
    await putOutboxItem({
      ...item,
      status: 'conflict',
      serverVersion: response.server_version,
      serverSnapshot: response.server_snapshot,
      payload: payloadToSend,
      lastError: `Server updated again (now v${response.server_version}). Please review again.`,
      updatedAt: new Date().toISOString(),
    });
  }

  return response;
}
