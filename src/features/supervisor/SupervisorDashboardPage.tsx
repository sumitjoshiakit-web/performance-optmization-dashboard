import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, RefreshCw, X } from 'lucide-react';
import type {
  AssignmentProgressRow,
  AuditEventRow,
  PerformanceReportResponse,
  QuarantinedLogSubmissionRow,
} from '../../types/database';
import type { WorkspaceDimensions } from '../../types/domain';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { EmptyState, ErrorAlert, ProgressBar, TableSkeleton } from '../../components/DataStates';
import { useActiveMembership } from '../../hooks/useActiveMembership';
import { fetchCurrentAssignmentProgress } from '../../services/assignmentService';
import {
  fetchQuarantinedSubmissions,
  resolveQuarantinedSubmission,
} from '../../services/quarantineService';
import { fetchPerformanceReport } from '../../services/reportService';
import {
  fetchRecentAuditEvents,
  fetchWorkspaceDimensions,
} from '../../services/workspaceService';
import { useToastStore } from '../../stores/toastStore';
import {
  formatDisplayDate,
  formatDisplayDateTime,
  formatNumber,
  formatPercentage,
} from '../../utils/dates';
import { parseAppError } from '../../utils/errors';
import { logPerformanceOptimizationInteraction } from '../../utils/analytics';
import { hasPermission } from '../../utils/permissions';

export function SupervisorDashboardPage() {
  const { membership, userId, workspaceId, workspaceToday } = useActiveMembership();
  const addToast = useToastStore((s) => s.addToast);

  const canResolveQuarantine =
    hasPermission(membership?.permissions, 'can_resolve_quarantine') ||
    hasPermission(membership?.permissions, 'can_manage_workspace_logs');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dimensions, setDimensions] = useState<WorkspaceDimensions | null>(null);
  const [todayReport, setTodayReport] = useState<PerformanceReportResponse | null>(null);
  const [progressRows, setProgressRows] = useState<AssignmentProgressRow[]>([]);
  const [quarantined, setQuarantined] = useState<QuarantinedLogSubmissionRow[]>([]);
  const [auditEvents, setAuditEvents] = useState<AuditEventRow[]>([]);

  const [resolvingTarget, setResolvingTarget] = useState<{
    item: QuarantinedLogSubmissionRow;
    decision: 'approve' | 'reject';
  } | null>(null);
  const [resolvingBusy, setResolvingBusy] = useState(false);

  const loadOverview = useCallback(async () => {
    if (!userId || !workspaceId) return;
    setLoading(true);
    setError(null);
    try {
      const [dims, report, progress, quarantineList, audits] = await Promise.all([
        fetchWorkspaceDimensions(userId, workspaceId),
        fetchPerformanceReport({
          workspaceId,
          startDate: workspaceToday,
          endDate: workspaceToday,
        }),
        fetchCurrentAssignmentProgress(userId, workspaceId),
        canResolveQuarantine
          ? fetchQuarantinedSubmissions(workspaceId, 'pending_review')
          : Promise.resolve([]),
        fetchRecentAuditEvents(workspaceId, 15).catch(() => [] as AuditEventRow[]),
      ]);

      setDimensions(dims);
      setTodayReport(report);
      setProgressRows(progress);
      setQuarantined(quarantineList);
      setAuditEvents(audits);
    } catch (err) {
      setError(parseAppError(err).message);
    } finally {
      setLoading(false);
    }
  }, [userId, workspaceId, workspaceToday, canResolveQuarantine]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const departmentStaffGroups = useMemo(() => {
    if (!dimensions) return [];
    const roleMap = new Map(dimensions.roles.map((r) => [r.id, r]));
    return dimensions.departments.map((dept) => {
      const members = dimensions.staff.filter((s) => s.department_id === dept.id);
      return {
        department: dept,
        members: members.map((m) => ({
          staff: m,
          roleName: roleMap.get(m.role_definition_id)?.display_name ?? 'Role',
        })),
      };
    });
  }, [dimensions]);

  const staffMap = useMemo(
    () => new Map((dimensions?.staff ?? []).map((s) => [s.id, s])),
    [dimensions?.staff]
  );
  const categoryMap = useMemo(
    () => new Map((dimensions?.categories ?? []).map((c) => [c.id, c])),
    [dimensions?.categories]
  );

  const handleConfirmQuarantineDecision = async (reason?: string) => {
    if (!resolvingTarget || !workspaceId || !reason) return;
    setResolvingBusy(true);
    try {
      const res = await resolveQuarantinedSubmission({
        workspaceId,
        quarantineId: resolvingTarget.item.id,
        decision: resolvingTarget.decision,
        resolutionReason: reason,
        expectedVersion: resolvingTarget.item.version,
      });

      if (res.status === 'conflict') {
        addToast({
          variant: 'warning',
          title: 'Quarantine record changed concurrently',
          description: 'Refreshing pending review queue.',
        });
      } else {
        addToast({
          variant: 'success',
          title:
            resolvingTarget.decision === 'approve'
              ? 'Submission approved and materialized into performance logs'
              : 'Submission rejected and retained in audit history',
        });
        logPerformanceOptimizationInteraction();
      }
      setResolvingTarget(null);
      await loadOverview();
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Quarantine resolution failed',
        description: parseAppError(err).message,
      });
    } finally {
      setResolvingBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-neutral-900">
            Supervisor Operations Overview
          </h1>
          <p className="text-sm text-neutral-600 mt-0.5">
            {membership?.workspace.name} · Daily accountability for{' '}
            <span className="font-mono tabular-nums">{workspaceToday}</span>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadOverview()}
            disabled={loading}
            className="min-h-[44px] px-3.5 rounded-md border border-neutral-300 bg-white text-sm font-medium text-neutral-800 hover:bg-neutral-50 inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <Link
            to="/assignments"
            className="min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 inline-flex items-center whitespace-nowrap shrink-0"
          >
            Manage Assignments
          </Link>
        </div>
      </div>

      {error && <ErrorAlert message={error} onRetry={() => void loadOverview()} />}

      {/* Live Database KPI Strip (Strictly real RPC counts) */}
      <section aria-label="Today's workspace summary">
        <div className="grid grid-cols-2 lg:grid-cols-5 border border-neutral-200 bg-white rounded-md divide-y lg:divide-y-0 lg:divide-x divide-neutral-200">
          <div className="p-4">
            <p className="text-xs font-medium text-neutral-500 uppercase tracking-wide">
              Active Staff
            </p>
            <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-neutral-900">
              {loading
                ? '—'
                : (dimensions?.staff.filter((s) => s.employment_status === 'active').length ?? 0)}
            </p>
          </div>
          <div className="p-4">
            <p className="text-xs font-medium text-neutral-500 uppercase tracking-wide">
              Today Assignments
            </p>
            <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-neutral-900">
              {loading ? '—' : todayReport?.in_period_assignments_count ?? 0}
            </p>
            <p className="text-[11px] text-neutral-500 mt-0.5 font-mono tabular-nums">
              {loading
                ? ''
                : `${todayReport?.logged_assignments_count ?? 0} logged · ${
                    todayReport?.unlogged_assignments_count ?? 0
                  } unlogged`}
            </p>
          </div>
          <div className="p-4">
            <p className="text-xs font-medium text-neutral-500 uppercase tracking-wide">
              Today Completed / Target
            </p>
            <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-neutral-900">
              {loading
                ? '—'
                : `${formatNumber(todayReport?.total_completed_quantity ?? 0)} / ${
                    todayReport?.combined_target_total === null
                      ? 'N/A'
                      : formatNumber(todayReport?.combined_target_total)
                  }`}
            </p>
            <p className="text-[11px] text-neutral-500 mt-0.5 font-mono tabular-nums">
              Completion: {loading ? '—' : formatPercentage(todayReport?.completion_percentage)}
            </p>
          </div>
          <div className="p-4">
            <p className="text-xs font-medium text-neutral-500 uppercase tracking-wide">
              Exception Flags Today
            </p>
            <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-neutral-900">
              {loading ? '—' : todayReport?.exception_flagged_count ?? 0}
            </p>
          </div>
          <div className="p-4">
            <p className="text-xs font-medium text-neutral-500 uppercase tracking-wide">
              Quarantine Pending
            </p>
            <p
              className={`mt-1.5 text-2xl font-semibold font-mono tabular-nums ${
                quarantined.length > 0 ? 'text-amber-800' : 'text-neutral-900'
              }`}
            >
              {loading ? '—' : quarantined.length}
            </p>
          </div>
        </div>
      </section>

      {/* Quarantined Offline Submissions Review Queue */}
      {canResolveQuarantine && (
        <section aria-labelledby="quarantine-heading" className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 id="quarantine-heading" className="text-base font-semibold text-neutral-900">
              Pending Quarantined Offline Submissions
            </h2>
            <span className="text-xs text-neutral-500">
              Expired offline logs (&gt;24h grace window) awaiting supervisor approval or rejection
            </span>
          </div>

          {loading ? (
            <TableSkeleton rows={3} columns={6} />
          ) : quarantined.length === 0 ? (
            <EmptyState
              title="No quarantined submissions pending review"
              description="Offline submissions received past the 24-hour workspace grace window will appear here for audited approval or rejection."
            />
          ) : (
            <div className="border border-neutral-200 bg-white rounded-md overflow-x-auto">
              <table className="w-full text-sm text-left border-collapse">
                <thead>
                  <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600 uppercase tracking-wide">
                    <th className="px-4 py-3">Log Date</th>
                    <th className="px-4 py-3">Staff</th>
                    <th className="px-4 py-3">Category</th>
                    <th className="px-4 py-3 text-right">Completed</th>
                    <th className="px-4 py-3">Received</th>
                    <th className="px-4 py-3">Signals</th>
                    <th className="px-4 py-3 text-right">Decision</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200">
                  {quarantined.map((q) => {
                    const staff = staffMap.get(q.staff_profile_id);
                    const cat = categoryMap.get(q.category_id);
                    return (
                      <tr key={q.id} className="hover:bg-neutral-50">
                        <td className="px-4 py-3 font-mono text-xs tabular-nums whitespace-nowrap">
                          {formatDisplayDate(q.log_date)}
                        </td>
                        <td className="px-4 py-3 font-medium text-neutral-900">
                          {staff?.display_name ?? q.staff_profile_id}
                        </td>
                        <td className="px-4 py-3 text-neutral-700">
                          {cat ? `${cat.name} (${cat.unit_label})` : 'Category'}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums font-medium">
                          {formatNumber(q.completed_quantity)}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums text-neutral-600 whitespace-nowrap">
                          {formatDisplayDateTime(
                            q.server_received_at,
                            membership?.workspace.timezone
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-neutral-700">
                          <span>{q.quarantine_reason}</span>
                          {q.client_clock_skew_flagged && (
                            <span className="block text-amber-800 font-medium">
                              Clock skew flagged
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                setResolvingTarget({ item: q, decision: 'approve' })
                              }
                              className="min-h-[36px] px-2.5 rounded bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 inline-flex items-center gap-1"
                            >
                              <Check className="h-3.5 w-3.5" />
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setResolvingTarget({ item: q, decision: 'reject' })
                              }
                              className="min-h-[36px] px-2.5 rounded border border-red-300 bg-white text-red-700 text-xs font-medium hover:bg-red-50 inline-flex items-center gap-1"
                            >
                              <X className="h-3.5 w-3.5" />
                              Reject
                            </button>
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
      )}

      {/* Department-Wise Staff Directory Summary */}
      <section aria-labelledby="dept-staff-heading" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 id="dept-staff-heading" className="text-base font-semibold text-neutral-900">
            Department Staff Coverage
          </h2>
          <Link
            to="/staff"
            className="text-xs font-medium text-neutral-700 hover:text-neutral-900 underline underline-offset-4"
          >
            Open Staff Directory
          </Link>
        </div>

        {loading ? (
          <TableSkeleton rows={3} columns={4} />
        ) : departmentStaffGroups.length === 0 ? (
          <EmptyState
            title="No departments configured"
            description="Departments configured in Workspace Settings will group your staff roster here."
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {departmentStaffGroups.map(({ department, members }) => (
              <div
                key={department.id}
                className="bg-white border border-neutral-200 rounded-md overflow-hidden"
              >
                <div className="px-4 py-3 bg-neutral-50 border-b border-neutral-200 flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-neutral-900">{department.name}</h3>
                    <p className="text-xs font-mono text-neutral-500">{department.code}</p>
                  </div>
                  <span className="text-xs font-mono tabular-nums text-neutral-600">
                    {members.length} staff
                  </span>
                </div>
                {members.length === 0 ? (
                  <p className="px-4 py-4 text-xs text-neutral-500">
                    No staff assigned to this department.
                  </p>
                ) : (
                  <ul className="divide-y divide-neutral-200">
                    {members.map(({ staff, roleName }) => (
                      <li
                        key={staff.id}
                        className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-neutral-900 truncate">
                            {staff.display_name}
                          </p>
                          <p className="text-neutral-500 truncate">
                            {roleName}
                            {!staff.profile_id ? ' · Pending onboarding' : ''}
                          </p>
                        </div>
                        <span className="font-mono text-neutral-600 capitalize shrink-0">
                          {staff.employment_status.replace('_', ' ')}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Active Workspace Assignments Snapshot */}
      <section aria-labelledby="workspace-assignments-heading" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 id="workspace-assignments-heading" className="text-base font-semibold text-neutral-900">
            Active Assignment Progress
          </h2>
          <Link
            to="/reports"
            className="text-xs font-medium text-neutral-700 hover:text-neutral-900 underline underline-offset-4"
          >
            Open Full Reports
          </Link>
        </div>

        {loading ? (
          <TableSkeleton rows={4} columns={5} />
        ) : progressRows.length === 0 ? (
          <EmptyState
            title="No active work assignments"
            description="Create work assignments to track floor targets and daily output across departments."
          />
        ) : (
          <div className="border border-neutral-200 bg-white rounded-md overflow-x-auto">
            <table className="w-full text-sm text-left border-collapse">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600 uppercase tracking-wide">
                  <th className="px-4 py-3">Assignment</th>
                  <th className="px-4 py-3">Staff / Dept</th>
                  <th className="px-4 py-3 text-right">Completed / Target</th>
                  <th className="px-4 py-3 min-w-[140px]">Progress</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200">
                {progressRows.slice(0, 10).map((row) => (
                  <tr key={row.work_assignment_id} className="hover:bg-neutral-50">
                    <td className="px-4 py-3">
                      <p className="font-medium text-neutral-900">{row.title}</p>
                      <p className="text-xs text-neutral-500">
                        {row.category_name} · Scheduled {formatDisplayDate(row.scheduled_date)}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-xs text-neutral-700">
                      <p className="font-medium text-neutral-900">{row.staff_display_name}</p>
                      <p className="text-neutral-500">{row.department_name}</p>
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                      {formatNumber(row.cumulative_completed_qty)} /{' '}
                      {formatNumber(row.current_assignment_target)} {row.unit_label}
                    </td>
                    <td className="px-4 py-3">
                      <div className="space-y-1">
                        <span className="text-xs font-mono tabular-nums text-neutral-700">
                          {formatPercentage(row.completion_percentage)}
                        </span>
                        <ProgressBar
                          completed={Number(row.cumulative_completed_qty) || 0}
                          target={Number(row.current_assignment_target) || 0}
                        />
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs capitalize text-neutral-700 whitespace-nowrap">
                      {row.assignment_status.replace('_', ' ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Recent Audit Activity */}
      <section aria-labelledby="audit-activity-heading" className="space-y-3">
        <h2 id="audit-activity-heading" className="text-base font-semibold text-neutral-900">
          Recent Workspace Audit Activity
        </h2>

        {loading ? (
          <TableSkeleton rows={4} columns={4} />
        ) : auditEvents.length === 0 ? (
          <EmptyState
            title="No audit events visible"
            description="Audited workspace mutations such as target changes, historical edits, and quarantine resolutions will be listed here."
          />
        ) : (
          <div className="border border-neutral-200 bg-white rounded-md overflow-x-auto">
            <table className="w-full text-sm text-left border-collapse">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600 uppercase tracking-wide">
                  <th className="px-4 py-3">Timestamp</th>
                  <th className="px-4 py-3">Entity</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200">
                {auditEvents.map((ev) => (
                  <tr key={ev.id} className="hover:bg-neutral-50">
                    <td className="px-4 py-3 font-mono text-xs tabular-nums text-neutral-600 whitespace-nowrap">
                      {formatDisplayDateTime(ev.created_at, membership?.workspace.timezone)}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-neutral-800 whitespace-nowrap">
                      {ev.entity_type}
                    </td>
                    <td className="px-4 py-3 text-xs font-medium text-neutral-900 uppercase">
                      {ev.action}
                    </td>
                    <td className="px-4 py-3 text-xs text-neutral-600">
                      {ev.reason || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={Boolean(resolvingTarget)}
        onClose={() => setResolvingTarget(null)}
        onConfirm={handleConfirmQuarantineDecision}
        title={
          resolvingTarget?.decision === 'approve'
            ? 'Approve quarantined offline submission'
            : 'Reject quarantined offline submission'
        }
        description={
          resolvingTarget?.decision === 'approve'
            ? 'Approving will materialize exactly one daily performance log using the canonical historical target effective when the submission arrived.'
            : 'Rejecting will mark this submission rejected while preserving it permanently in audit history.'
        }
        confirmLabel={
          resolvingTarget?.decision === 'approve'
            ? 'Approve & Materialize Log'
            : 'Reject Submission'
        }
        destructive={resolvingTarget?.decision === 'reject'}
        requireReason
        reasonLabel="Supervisor resolution reason"
        busy={resolvingBusy}
      />
    </div>
  );
}
