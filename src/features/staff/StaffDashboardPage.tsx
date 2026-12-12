import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ClipboardCheck, CloudOff, RefreshCw } from 'lucide-react';
import type {
  AssignmentProgressRow,
  DailyPerformanceLogRow,
  WorkAssignmentRow,
} from '../../types/database';
import type { WorkspaceDimensions } from '../../types/domain';
import { EmptyState, ErrorAlert, ProgressBar, TableSkeleton } from '../../components/DataStates';
import { useActiveMembership } from '../../hooks/useActiveMembership';
import {
  fetchCurrentAssignmentProgress,
  fetchWorkAssignments,
  updateOwnAssignmentStatus,
} from '../../services/assignmentService';
import { fetchPerformanceLogs } from '../../services/performanceService';
import { fetchWorkspaceDimensions } from '../../services/workspaceService';
import { useOfflineStore } from '../../stores/offlineStore';
import { useToastStore } from '../../stores/toastStore';
import {
  formatDisplayDate,
  formatDurationMinutes,
  formatNumber,
  formatPercentage,
} from '../../utils/dates';
import { parseAppError } from '../../utils/errors';
import { logPerformanceOptimizationInteraction } from '../../utils/analytics';

const STATUS_LABELS: Record<string, string> = {
  assigned: 'Assigned',
  in_progress: 'In Progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

export function StaffDashboardPage() {
  const { membership, userId, workspaceId, workspaceToday } = useActiveMembership();
  const isOnline = useOfflineStore((s) => s.isOnline);
  const queueItems = useOfflineStore((s) => s.items);
  const addToast = useToastStore((s) => s.addToast);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [progressRows, setProgressRows] = useState<AssignmentProgressRow[]>([]);
  const [rawAssignments, setRawAssignments] = useState<WorkAssignmentRow[]>([]);
  const [recentLogs, setRecentLogs] = useState<DailyPerformanceLogRow[]>([]);
  const [dimensions, setDimensions] = useState<WorkspaceDimensions | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const staffId = membership?.staffProfile.id ?? null;

  const loadData = useCallback(async () => {
    if (!userId || !workspaceId || !staffId) return;
    setLoading(true);
    setError(null);
    try {
      const [progress, assignments, logs, dims] = await Promise.all([
        fetchCurrentAssignmentProgress(userId, workspaceId, { staffProfileId: staffId }),
        fetchWorkAssignments(userId, workspaceId, { staffProfileId: staffId }),
        fetchPerformanceLogs(userId, workspaceId, { staffProfileId: staffId, limit: 15 }),
        fetchWorkspaceDimensions(userId, workspaceId),
      ]);
      setProgressRows(progress);
      setRawAssignments(assignments);
      setRecentLogs(logs);
      setDimensions(dims);
    } catch (err) {
      setError(parseAppError(err).message);
    } finally {
      setLoading(false);
    }
  }, [userId, workspaceId, staffId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const assignmentVersionMap = useMemo(
    () => new Map(rawAssignments.map((a) => [a.id, a])),
    [rawAssignments]
  );

  const categoryMap = useMemo(
    () => new Map((dimensions?.categories ?? []).map((c) => [c.id, c])),
    [dimensions?.categories]
  );

  const qualityMap = useMemo(
    () => new Map((dimensions?.qualityOptions ?? []).map((q) => [q.id, q])),
    [dimensions?.qualityOptions]
  );

  const activeAssignments = useMemo(
    () => progressRows.filter((a) => a.assignment_status !== 'cancelled'),
    [progressRows]
  );

  const todayAndActiveTotals = useMemo(() => {
    let targetTotal = 0;
    let completedTotal = 0;
    for (const row of activeAssignments) {
      targetTotal += Number(row.current_assignment_target) || 0;
      completedTotal += Number(row.cumulative_completed_qty) || 0;
    }
    const remainingTotal = Math.max(0, targetTotal - completedTotal);
    return { targetTotal, completedTotal, remainingTotal };
  }, [activeAssignments]);

  const pendingQueueCount = queueItems.filter(
    (i) => i.status === 'pending' || i.status === 'syncing'
  ).length;
  const issueQueueCount = queueItems.filter(
    (i) => i.status === 'conflict' || i.status === 'failed'
  ).length;

  const handleStatusChange = async (
    assignmentId: string,
    nextStatus: 'in_progress' | 'completed'
  ) => {
    if (!workspaceId) return;
    const raw = assignmentVersionMap.get(assignmentId);
    if (!raw) return;

    setUpdatingId(assignmentId);
    try {
      const res = await updateOwnAssignmentStatus(
        workspaceId,
        assignmentId,
        raw.version,
        nextStatus
      );
      if (res.status === 'conflict') {
        addToast({
          variant: 'warning',
          title: 'Assignment was updated on the server',
          description: 'Refreshing latest assignment status.',
        });
      } else {
        addToast({
          variant: 'success',
          title: `Assignment marked ${STATUS_LABELS[nextStatus]}`,
        });
        logPerformanceOptimizationInteraction();
      }
      await loadData();
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Status update failed',
        description: parseAppError(err).message,
      });
    } finally {
      setUpdatingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-neutral-900">
            Staff Operations Dashboard
          </h1>
          <p className="text-sm text-neutral-600 mt-0.5">
            {membership?.staffProfile.display_name} · Workspace Date:{' '}
            <span className="font-mono tabular-nums">{workspaceToday}</span> (
            {membership?.workspace.timezone})
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            className="min-h-[44px] px-3.5 rounded-md border border-neutral-300 bg-white text-sm font-medium text-neutral-800 hover:bg-neutral-50 inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <Link
            to="/log"
            className="min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <ClipboardCheck className="h-4 w-4" />
            Log Performance
          </Link>
        </div>
      </div>

      {/* Offline / Sync Status Banner when relevant */}
      {(!isOnline || pendingQueueCount > 0 || issueQueueCount > 0) && (
        <div className="border border-neutral-300 bg-white rounded-md px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-sm">
            <CloudOff className="h-4 w-4 text-neutral-700 mt-0.5 shrink-0" />
            <div>
              <p className="font-medium text-neutral-900">
                {!isOnline
                  ? 'Working offline — new performance logs will queue locally in IndexedDB.'
                  : `${pendingQueueCount} pending and ${issueQueueCount} issue(s) in your offline outbox.`}
              </p>
              <p className="text-xs text-neutral-600 mt-0.5">
                Offline entries sync automatically when connected and are never silently discarded.
              </p>
            </div>
          </div>
          <Link
            to="/offline-queue"
            className="min-h-[44px] px-3.5 rounded-md border border-neutral-300 bg-white text-xs font-medium text-neutral-900 hover:bg-neutral-50 inline-flex items-center justify-center whitespace-nowrap shrink-0"
          >
            Open Sync Queue
          </Link>
        </div>
      )}

      {/* Operational Summary Strip (Strictly Real DB Totals) */}
      <section aria-label="Assignment totals">
        <div className="grid grid-cols-2 lg:grid-cols-4 border border-neutral-200 bg-white rounded-md divide-y lg:divide-y-0 lg:divide-x divide-neutral-200">
          <div className="p-4">
            <p className="text-xs font-medium text-neutral-500 uppercase tracking-wide">
              Active Assignments
            </p>
            <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-neutral-900">
              {loading ? '—' : activeAssignments.length}
            </p>
          </div>
          <div className="p-4">
            <p className="text-xs font-medium text-neutral-500 uppercase tracking-wide">
              Current Target Total
            </p>
            <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-neutral-900">
              {loading ? '—' : formatNumber(todayAndActiveTotals.targetTotal)}
            </p>
          </div>
          <div className="p-4">
            <p className="text-xs font-medium text-neutral-500 uppercase tracking-wide">
              Cumulative Completed
            </p>
            <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-neutral-900">
              {loading ? '—' : formatNumber(todayAndActiveTotals.completedTotal)}
            </p>
          </div>
          <div className="p-4">
            <p className="text-xs font-medium text-neutral-500 uppercase tracking-wide">
              Remaining Quantity
            </p>
            <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-neutral-900">
              {loading ? '—' : formatNumber(todayAndActiveTotals.remainingTotal)}
            </p>
          </div>
        </div>
      </section>

      {error && <ErrorAlert message={error} onRetry={() => void loadData()} />}

      {/* Assigned Work Table */}
      <section aria-labelledby="assigned-work-heading" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 id="assigned-work-heading" className="text-base font-semibold text-neutral-900">
            Assigned Work & Live Progress
          </h2>
          <span className="text-xs text-neutral-500">
            Measured against current assignment target
          </span>
        </div>

        {loading ? (
          <TableSkeleton rows={4} columns={6} />
        ) : progressRows.length === 0 ? (
          <EmptyState
            title="No work assignments yet"
            description="Assignments created for you by your supervisor will appear here with live targets and completion progress."
            action={
              <Link
                to="/log"
                className="min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 inline-flex items-center"
              >
                Log Ad-Hoc Performance Entry
              </Link>
            }
          />
        ) : (
          <div className="border border-neutral-200 bg-white rounded-md overflow-x-auto">
            <table className="w-full text-sm text-left border-collapse">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600 uppercase tracking-wide">
                  <th className="px-4 py-3">Assignment</th>
                  <th className="px-4 py-3">Schedule</th>
                  <th className="px-4 py-3 text-right">Target</th>
                  <th className="px-4 py-3 text-right">Completed</th>
                  <th className="px-4 py-3 text-right">Remaining</th>
                  <th className="px-4 py-3 min-w-[140px]">Progress</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200">
                {progressRows.map((row) => {
                  const target = Number(row.current_assignment_target) || 0;
                  const completed = Number(row.cumulative_completed_qty) || 0;
                  const remaining = Math.max(0, target - completed);
                  const isCancelled = row.assignment_status === 'cancelled';

                  return (
                    <tr key={row.work_assignment_id} className="hover:bg-neutral-50">
                      <td className="px-4 py-3 align-top">
                        <p className="font-medium text-neutral-900">{row.title}</p>
                        <p className="text-xs text-neutral-500 mt-0.5">
                          {row.category_name} ({row.unit_label}) · {row.department_name}
                        </p>
                      </td>
                      <td className="px-4 py-3 align-top font-mono text-xs tabular-nums text-neutral-700 whitespace-nowrap">
                        <div>{formatDisplayDate(row.scheduled_date)}</div>
                        {row.due_date && (
                          <div className="text-neutral-500">Due {formatDisplayDate(row.due_date)}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 align-top text-right font-mono tabular-nums text-neutral-900 whitespace-nowrap">
                        {formatNumber(target)}
                        {row.target_revision_count > 1 && (
                          <span className="block text-[11px] text-neutral-500">
                            Rev {row.target_revision_count}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 align-top text-right font-mono tabular-nums text-neutral-900 whitespace-nowrap">
                        {formatNumber(completed)}
                        <span className="block text-[11px] text-neutral-500">
                          {row.logs_count} log{row.logs_count === 1 ? '' : 's'}
                        </span>
                      </td>
                      <td className="px-4 py-3 align-top text-right font-mono tabular-nums text-neutral-900 whitespace-nowrap">
                        {formatNumber(remaining)}
                      </td>
                      <td className="px-4 py-3 align-top">
                        <div className="space-y-1.5">
                          <div className="text-xs font-mono tabular-nums text-neutral-700">
                            {formatPercentage(row.completion_percentage)}
                          </div>
                          <ProgressBar completed={completed} target={target} />
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top whitespace-nowrap">
                        <span
                          className={`text-xs font-medium ${
                            row.assignment_status === 'completed'
                              ? 'text-emerald-700'
                              : row.assignment_status === 'cancelled'
                                ? 'text-neutral-400'
                                : 'text-neutral-900'
                          }`}
                        >
                          {STATUS_LABELS[row.assignment_status] ?? row.assignment_status}
                        </span>
                      </td>
                      <td className="px-4 py-3 align-top text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          {!isCancelled && row.assignment_status === 'assigned' && (
                            <button
                              type="button"
                              disabled={updatingId === row.work_assignment_id || !isOnline}
                              onClick={() =>
                                void handleStatusChange(row.work_assignment_id, 'in_progress')
                              }
                              className="min-h-[36px] px-2.5 rounded border border-neutral-300 bg-white text-xs font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
                            >
                              Start
                            </button>
                          )}
                          {!isCancelled && row.assignment_status !== 'completed' && (
                            <button
                              type="button"
                              disabled={updatingId === row.work_assignment_id || !isOnline}
                              onClick={() =>
                                void handleStatusChange(row.work_assignment_id, 'completed')
                              }
                              className="min-h-[36px] px-2.5 rounded border border-neutral-300 bg-white text-xs font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
                            >
                              Complete
                            </button>
                          )}
                          <Link
                            to={`/log?assignmentId=${row.work_assignment_id}`}
                            className="min-h-[36px] px-2.5 rounded bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 inline-flex items-center"
                          >
                            Log
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Recent Performance Logs */}
      <section aria-labelledby="recent-logs-heading" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 id="recent-logs-heading" className="text-base font-semibold text-neutral-900">
            Recent Performance Logs
          </h2>
          <Link
            to="/log"
            className="text-xs font-medium text-neutral-700 hover:text-neutral-900 underline underline-offset-4"
          >
            View & edit logs
          </Link>
        </div>

        {loading ? (
          <TableSkeleton rows={4} columns={5} />
        ) : recentLogs.length === 0 ? (
          <EmptyState
            title="No performance logs recorded yet"
            description="Once you log completed output, your recent entries will appear here with target snapshots and quality status."
          />
        ) : (
          <div className="border border-neutral-200 bg-white rounded-md overflow-x-auto">
            <table className="w-full text-sm text-left border-collapse">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600 uppercase tracking-wide">
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3 text-right">Completed</th>
                  <th className="px-4 py-3 text-right">Target Snapshot</th>
                  <th className="px-4 py-3">Duration</th>
                  <th className="px-4 py-3">Quality</th>
                  <th className="px-4 py-3">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200">
                {recentLogs.map((log) => {
                  const cat = categoryMap.get(log.category_id);
                  const qual = qualityMap.get(log.quality_option_id);
                  return (
                    <tr key={log.id} className="hover:bg-neutral-50">
                      <td className="px-4 py-3 font-mono text-xs tabular-nums whitespace-nowrap">
                        {formatDisplayDate(log.log_date)}
                      </td>
                      <td className="px-4 py-3 text-neutral-900">
                        {cat ? `${cat.name} (${cat.unit_label})` : 'Category'}
                        {!log.work_assignment_id && (
                          <span className="ml-1.5 text-xs text-neutral-500">· Ad-hoc</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-medium text-neutral-900">
                        {formatNumber(log.completed_quantity)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-neutral-600">
                        {formatNumber(log.assigned_target_quantity)}
                      </td>
                      <td className="px-4 py-3 text-xs font-mono tabular-nums text-neutral-700 whitespace-nowrap">
                        {formatDurationMinutes(log.work_duration_minutes)}
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap">
                        <span
                          className={
                            qual?.is_exception_flag
                              ? 'font-semibold text-amber-800'
                              : 'text-neutral-700'
                          }
                        >
                          {qual?.label ?? 'Recorded'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-neutral-600 max-w-xs truncate">
                        {log.blocker_exception_notes || '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
