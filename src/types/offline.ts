import type {
  OutboxEntityType,
  OutboxOperationType,
  QuarantinedLogSubmissionRow,
} from './database';

export type OutboxItemStatus =
  | 'pending'
  | 'syncing'
  | 'conflict'
  | 'failed'
  | 'quarantined'
  | 'synced';

export interface OutboxQueueItem {
  id: string; // UUID idempotency key
  userId: string;
  workspaceId: string;
  aggregateKey: string; // `${entityType}:${entityId}` for per-aggregate FIFO
  operationType: OutboxOperationType;
  entityType: OutboxEntityType;
  entityId: string;
  baseVersion: number | null;
  payload: Record<string, unknown>;
  status: OutboxItemStatus;
  sequence?: number;
  createdAt: string;
  updatedAt: string;
  attemptCount: number;
  nextRetryAt: string | null;
  lastError: string | null;
  lastErrorCode: string | null;
  serverVersion?: number | null;
  serverSnapshot?: Record<string, unknown> | null;
  quarantineId?: string | null;
  quarantineRecord?: QuarantinedLogSubmissionRow | null;
  summaryLabel: string;
}

export interface WorkspaceCacheEntry<T = unknown> {
  cacheKey: string; // `${userId}:${workspaceId}:${resource}`
  userId: string;
  workspaceId: string;
  resource: string;
  data: T;
  updatedAt: string;
}

export interface SyncRunSummary {
  processed: number;
  committed: number;
  deduplicated: number;
  conflicts: number;
  quarantined: number;
  failed: number;
  skipped: number;
}
