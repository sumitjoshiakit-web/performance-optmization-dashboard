import type { OutboxQueueItem, WorkspaceCacheEntry } from '../../types/offline';

export const OFFLINE_DB_NAME = 'newsroom_floor_ops_offline_v1';
export const OFFLINE_DB_VERSION = 1;
export const OUTBOX_STORE = 'outbox';
export const CACHE_STORE = 'workspace_cache';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
        const outboxStore = db.createObjectStore(OUTBOX_STORE, { keyPath: 'id' });
        outboxStore.createIndex('by_user_workspace', ['userId', 'workspaceId'], {
          unique: false,
        });
        outboxStore.createIndex('by_user', 'userId', { unique: false });
        outboxStore.createIndex('by_status', 'status', { unique: false });
      }
      if (!db.objectStoreNames.contains(CACHE_STORE)) {
        const cacheStore = db.createObjectStore(CACHE_STORE, { keyPath: 'cacheKey' });
        cacheStore.createIndex('by_user_workspace', ['userId', 'workspaceId'], {
          unique: false,
        });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB'));
  });
}

function wrapRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function waitForTransaction(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export async function putOutboxItem(item: OutboxQueueItem): Promise<void> {
  const db = await openDatabase();
  try {
    const tx = db.transaction(OUTBOX_STORE, 'readwrite');
    tx.objectStore(OUTBOX_STORE).put(item);
    await waitForTransaction(tx);
  } finally {
    db.close();
  }
}

export async function getOutboxItemById(id: string): Promise<OutboxQueueItem | undefined> {
  const db = await openDatabase();
  try {
    const tx = db.transaction(OUTBOX_STORE, 'readonly');
    const result = await wrapRequest(tx.objectStore(OUTBOX_STORE).get(id));
    return result as OutboxQueueItem | undefined;
  } finally {
    db.close();
  }
}

export async function deleteOutboxItem(id: string): Promise<void> {
  const db = await openDatabase();
  try {
    const tx = db.transaction(OUTBOX_STORE, 'readwrite');
    tx.objectStore(OUTBOX_STORE).delete(id);
    await waitForTransaction(tx);
  } finally {
    db.close();
  }
}

/**
 * Lists outbox items strictly scoped to a single (userId, workspaceId) pair,
 * ordered chronologically by createdAt (FIFO).
 */
export async function listOutboxItems(
  userId: string,
  workspaceId: string
): Promise<OutboxQueueItem[]> {
  const db = await openDatabase();
  try {
    const tx = db.transaction(OUTBOX_STORE, 'readonly');
    const index = tx.objectStore(OUTBOX_STORE).index('by_user_workspace');
    const items = (await wrapRequest(
      index.getAll(IDBKeyRange.only([userId, workspaceId]))
    )) as OutboxQueueItem[];

    return items.sort((a, b) => {
      const cmp = a.createdAt.localeCompare(b.createdAt);
      if (cmp !== 0) return cmp;
      return (a.sequence ?? 0) - (b.sequence ?? 0);
    });
  } finally {
    db.close();
  }
}

/**
 * Lists ALL unsynced outbox items across ALL workspaces belonging to a specific user.
 * Used for logout protection so users never lose unsynced local work.
 */
export async function listAllUnsyncedItemsForUser(
  userId: string
): Promise<OutboxQueueItem[]> {
  const db = await openDatabase();
  try {
    const tx = db.transaction(OUTBOX_STORE, 'readonly');
    const index = tx.objectStore(OUTBOX_STORE).index('by_user');
    const items = (await wrapRequest(
      index.getAll(IDBKeyRange.only(userId))
    )) as OutboxQueueItem[];

    return items.filter(
      (item) =>
        item.status === 'pending' ||
        item.status === 'syncing' ||
        item.status === 'conflict' ||
        item.status === 'failed'
    );
  } finally {
    db.close();
  }
}

export async function putWorkspaceCache<T>(
  userId: string,
  workspaceId: string,
  resource: string,
  data: T
): Promise<void> {
  const db = await openDatabase();
  try {
    const entry: WorkspaceCacheEntry<T> = {
      cacheKey: `${userId}:${workspaceId}:${resource}`,
      userId,
      workspaceId,
      resource,
      data,
      updatedAt: new Date().toISOString(),
    };
    const tx = db.transaction(CACHE_STORE, 'readwrite');
    tx.objectStore(CACHE_STORE).put(entry);
    await waitForTransaction(tx);
  } finally {
    db.close();
  }
}

export async function getWorkspaceCache<T>(
  userId: string,
  workspaceId: string,
  resource: string
): Promise<WorkspaceCacheEntry<T> | undefined> {
  const db = await openDatabase();
  try {
    const tx = db.transaction(CACHE_STORE, 'readonly');
    const key = `${userId}:${workspaceId}:${resource}`;
    const result = await wrapRequest(tx.objectStore(CACHE_STORE).get(key));
    return result as WorkspaceCacheEntry<T> | undefined;
  } finally {
    db.close();
  }
}

export async function clearOfflineDatabaseForTesting(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(OFFLINE_DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error('Failed to delete IndexedDB'));
    req.onblocked = () => resolve();
  });
}
