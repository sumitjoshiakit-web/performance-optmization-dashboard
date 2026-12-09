import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearOfflineDatabaseForTesting,
  listAllUnsyncedItemsForUser,
  listOutboxItems,
} from '../indexedDb';
import {
  computeRetryDelayMs,
  enqueueOutboxMutation,
  resolveQueuedConflict,
  syncWorkspaceOutbox,
  type OutboxMutationExecutor,
} from '../syncEngine';

describe('Offline IndexedDB queue, isolation, FIFO sync, backoff, and conflicts', () => {
  beforeEach(async () => {
    await clearOfflineDatabaseForTesting();
  });

  afterEach(async () => {
    await clearOfflineDatabaseForTesting();
  });

  it('strictly isolates queued items by userId and workspaceId and refuses cross-user sync', async () => {
    await enqueueOutboxMutation({
      userId: 'user-a',
      workspaceId: 'ws-1',
      operationType: 'create',
      entityType: 'daily_performance_logs',
      baseVersion: null,
      payload: { completed_quantity: 5 },
      summaryLabel: 'User A WS1',
    });

    await enqueueOutboxMutation({
      userId: 'user-a',
      workspaceId: 'ws-2',
      operationType: 'create',
      entityType: 'daily_performance_logs',
      baseVersion: null,
      payload: { completed_quantity: 9 },
      summaryLabel: 'User A WS2',
    });

    await enqueueOutboxMutation({
      userId: 'user-b',
      workspaceId: 'ws-1',
      operationType: 'create',
      entityType: 'daily_performance_logs',
      baseVersion: null,
      payload: { completed_quantity: 2 },
      summaryLabel: 'User B WS1',
    });

    const userAWs1 = await listOutboxItems('user-a', 'ws-1');
    expect(userAWs1).toHaveLength(1);
    expect(userAWs1[0].summaryLabel).toBe('User A WS1');

    // Logout protection across all workspaces for user-a
    const allUserAUnsynced = await listAllUnsyncedItemsForUser('user-a');
    expect(allUserAUnsynced).toHaveLength(2);

    // Attempt to sync user-a's queue while JWT belongs to user-b -> MUST execute 0 mutations
    const applySpy = vi.fn();
    const executor: OutboxMutationExecutor = {
      getAuthenticatedUserId: async () => 'user-b',
      applyOutboxMutation: applySpy,
      resolveOutboxConflict: vi.fn(),
    };

    const summary = await syncWorkspaceOutbox({
      userId: 'user-a',
      workspaceId: 'ws-1',
      executor,
    });

    expect(summary.processed).toBe(0);
    expect(applySpy).not.toHaveBeenCalled();
    expect(await listOutboxItems('user-a', 'ws-1')).toHaveLength(1);
  });

  it('enforces per-aggregate FIFO ordering and schedules exponential backoff with jitter on network error', async () => {
    const sharedEntityId = '11111111-1111-4111-8111-111111111111';
    const otherEntityId = '22222222-2222-4222-8222-222222222222';

    const first = await enqueueOutboxMutation({
      userId: 'user-a',
      workspaceId: 'ws-1',
      operationType: 'create',
      entityType: 'daily_performance_logs',
      entityId: sharedEntityId,
      baseVersion: null,
      payload: { completed_quantity: 4 },
      summaryLabel: 'Create Log 1',
    });

    await enqueueOutboxMutation({
      userId: 'user-a',
      workspaceId: 'ws-1',
      operationType: 'update',
      entityType: 'daily_performance_logs',
      entityId: sharedEntityId,
      baseVersion: 1,
      payload: { completed_quantity: 6 },
      summaryLabel: 'Update Log 1',
    });

    await enqueueOutboxMutation({
      userId: 'user-a',
      workspaceId: 'ws-1',
      operationType: 'create',
      entityType: 'daily_performance_logs',
      entityId: otherEntityId,
      baseVersion: null,
      payload: { completed_quantity: 10 },
      summaryLabel: 'Create Independent Log 2',
    });

    const dispatchedIds: string[] = [];
    const executor: OutboxMutationExecutor = {
      getAuthenticatedUserId: async () => 'user-a',
      applyOutboxMutation: async (params) => {
        dispatchedIds.push(params.p_entity_id);
        if (params.p_entity_id === sharedEntityId) {
          throw new Error('Failed to fetch');
        }
        return {
          status: 'committed',
          entity_type: params.p_entity_type,
          entity_id: params.p_entity_id,
          version: 1,
          record: { id: params.p_entity_id },
        };
      },
      resolveOutboxConflict: vi.fn(),
    };

    const nowMs = Date.UTC(2026, 5, 10, 12, 0, 0);
    const summary = await syncWorkspaceOutbox({
      userId: 'user-a',
      workspaceId: 'ws-1',
      executor,
      nowMs,
      randomFn: () => 0.5,
    });

    // First item failed with retryable network error -> blocked 2nd item on SAME aggregate,
    // while independent aggregate (otherEntityId) still synced cleanly.
    expect(dispatchedIds).toEqual([sharedEntityId, otherEntityId]);
    expect(summary.committed).toBe(1);
    expect(summary.skipped).toBe(1);

    const remaining = await listOutboxItems('user-a', 'ws-1');
    expect(remaining).toHaveLength(2);
    const retryFirst = remaining.find((i) => i.id === first.id)!;
    expect(retryFirst.status).toBe('pending');
    expect(retryFirst.attemptCount).toBe(1);
    expect(retryFirst.nextRetryAt).not.toBeNull();

    // Verify exponential backoff grows across attempts
    const delay1 = computeRetryDelayMs(1, () => 0);
    const delay2 = computeRetryDelayMs(2, () => 0);
    const delay3 = computeRetryDelayMs(3, () => 0);
    expect(delay2).toBeGreaterThan(delay1);
    expect(delay3).toBeGreaterThan(delay2);
  });

  it('preserves conflicts and resolves them cleanly via resolve_outbox_conflict', async () => {
    const logId = '33333333-3333-4333-8333-333333333333';
    const item = await enqueueOutboxMutation({
      userId: 'user-a',
      workspaceId: 'ws-1',
      operationType: 'update',
      entityType: 'daily_performance_logs',
      entityId: logId,
      baseVersion: 1,
      payload: { completed_quantity: 12 },
      summaryLabel: 'Update Log',
    });

    const resolveSpy = vi.fn().mockResolvedValue({
      status: 'committed',
      entity_type: 'daily_performance_logs',
      entity_id: logId,
      version: 3,
      record: { id: logId, completed_quantity: 12, version: 3 },
    });

    const executor: OutboxMutationExecutor = {
      getAuthenticatedUserId: async () => 'user-a',
      applyOutboxMutation: async () => ({
        status: 'conflict',
        entity_type: 'daily_performance_logs',
        entity_id: logId,
        expected_version: 1,
        server_version: 2,
        server_snapshot: { id: logId, completed_quantity: 9, version: 2 },
      }),
      resolveOutboxConflict: resolveSpy,
    };

    const summary = await syncWorkspaceOutbox({
      userId: 'user-a',
      workspaceId: 'ws-1',
      executor,
    });
    expect(summary.conflicts).toBe(1);

    const queuedAfterConflict = await listOutboxItems('user-a', 'ws-1');
    expect(queuedAfterConflict).toHaveLength(1);
    expect(queuedAfterConflict[0].status).toBe('conflict');
    expect(queuedAfterConflict[0].serverVersion).toBe(2);

    await resolveQueuedConflict({
      itemId: item.id,
      userId: 'user-a',
      strategy: 'keep_local',
      executor,
    });

    expect(resolveSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        p_entity_id: logId,
        p_expected_server_version: 2,
        p_resolution_strategy: 'keep_local',
      })
    );
    expect(await listOutboxItems('user-a', 'ws-1')).toHaveLength(0);
  });

  it('preserves quarantined submissions without silently discarding them', async () => {
    await enqueueOutboxMutation({
      userId: 'user-a',
      workspaceId: 'ws-1',
      operationType: 'create',
      entityType: 'daily_performance_logs',
      baseVersion: null,
      payload: { completed_quantity: 7, log_date: '2026-05-01' },
      summaryLabel: 'Late offline log',
    });

    const executor: OutboxMutationExecutor = {
      getAuthenticatedUserId: async () => 'user-a',
      applyOutboxMutation: async () => ({
        status: 'quarantined',
        reason: 'grace_window_expired',
        quarantine_id: 'q-123',
        client_clock_skew_flagged: false,
        quarantine_record: {
          id: 'q-123',
          workspace_id: 'ws-1',
          staff_profile_id: 'sp-1',
          work_assignment_id: null,
          category_id: 'cat-1',
          quality_option_id: 'qual-1',
          submitted_by_profile_id: 'user-a',
          source_idempotency_key: 'idem-1',
          log_date: '2026-05-01',
          manual_target_quantity: 0,
          client_observed_target_quantity: null,
          completed_quantity: 7,
          work_duration_minutes: null,
          blocker_exception_notes: null,
          client_recorded_at: null,
          server_received_at: '2026-06-10T10:00:00Z',
          client_clock_skew_flagged: false,
          quarantine_reason: 'grace_window_expired',
          status: 'pending_review',
          resolved_by_profile_id: null,
          resolved_at: null,
          resolution_reason: null,
          resolution_idempotency_key: null,
          resulting_log_id: null,
          version: 1,
          created_at: '2026-06-10T10:00:00Z',
          updated_at: '2026-06-10T10:00:00Z',
        },
      }),
      resolveOutboxConflict: vi.fn(),
    };

    const summary = await syncWorkspaceOutbox({
      userId: 'user-a',
      workspaceId: 'ws-1',
      executor,
    });
    expect(summary.quarantined).toBe(1);

    const remaining = await listOutboxItems('user-a', 'ws-1');
    expect(remaining).toHaveLength(1);
    expect(remaining[0].status).toBe('quarantined');
    expect(remaining[0].quarantineId).toBe('q-123');
  });
});
