import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import type {
  DailyPerformanceLogRow,
  PerformanceReportResponse,
} from '../../types/database';
import type { WorkspaceDimensions } from '../../types/domain';
import { EmptyState, ErrorAlert, TableSkeleton } from '../../components/DataStates';
import { useActiveMembership } from '../../hooks/useActiveMembership';
import {
  fetchBlockerLogsForPeriod,
  fetchPerformanceReport,
} from '../../services/reportService';
import { fetchWorkspaceDimensions } from '../../services/workspaceService';
import { useToastStore } from '../../stores/toastStore';
import { buildSafeCsv, triggerCsvDownload } from '../../utils/csv';
import {
  formatDisplayDate,
  formatDurationMinutes,
  formatNumber,
  formatPercentage,
  shiftDateString,
} from '../../utils/dates';
import { parseAppError } from '../../utils/errors';
import { logPerformanceOptimizationInteraction } from '../../utils/analytics';
import { hasPermission } from '../../utils/permissions';
import {
  aggregateAssignmentsByDepartment,
  aggregateAssignmentsByStaff,
  buildAssignmentReportCsvRows,
} from '../../utils/reportAggregations';

type ReportTab = 'assignments' | 'staff' | 'departments' | 'blockers';

export function ReportsPage() {
  const { membership, userId, workspaceId, workspaceToday } = useActiveMembership();
  const addToast = useToastStore((s) => s.addToast);

  const canViewWorkspaceLogs =
    hasPermission(membership?.permissions, 'can_view_workspace_logs') ||
    hasPermission(membership?.permissions, 'can_manage_workspace_logs');
  const canExportReports = hasPermission(membership?.permissions, 'can_export_reports');

  const [startDate, setStartDate] = useState(() => shiftDateString(workspaceToday, -6));
  const [endDate, setEndDate] = useState(workspaceToday);
  const [staffFilter, setStaffFilter] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [activeTab, setActiveTab] = useState<ReportTab>('assignments');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dimensions, setDimensions] = useState<WorkspaceDimensions | null>(null);
  const [report, setReport] = useState<PerformanceReportResponse | null>(null);
  const [blockerLogs, setBlockerLogs] = useState<DailyPerformanceLogRow[]>([]);

  useEffect(() => {
    setStartDate(shiftDateString(workspaceToday, -6));
    setEndDate(workspaceToday);
  }, [workspaceToday]);

  const loadReport = useCallback(async () => {
    if (!userId || !workspaceId || !startDate || !endDate) return;
    if (startDate > endDate) {
      setError('Start date must be on or before end date.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const effectiveStaffFilter = canViewWorkspaceLogs
        ? staffFilter || null
        : membership?.staffProfile.id ?? null;

      const [dims, reportData, blockers] = await Promise.all([
        fetchWorkspaceDimensions(userId, workspaceId),
        fetchPerformanceReport({
          workspaceId,
          startDate,
          endDate,
          staffProfileId: effectiveStaffFilter,
          departmentId: deptFilter || null,
          categoryId: categoryFilter || null,
        }),
        fetchBlockerLogsForPeriod({
          workspaceId,
          startDate,
          endDate,
          staffProfileId: effectiveStaffFilter,
          departmentId: deptFilter || null,
          categoryId: categoryFilter || null,
        }),
      ]);

      setDimensions(dims);
      setReport(reportData);
      setBlockerLogs(blockers);
    } catch (err) {
      setError(parseAppError(err).message);
    } finally {
      setLoading(false);
    }
  }, [
    userId,
    workspaceId,
    startDate,
    endDate,
    staffFilter,
    deptFilter,
    categoryFilter,
    canViewWorkspaceLogs,
    membership?.staffProfile.id,
  ]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const staffRows = useMemo(
    () => aggregateAssignmentsByStaff(report?.assignments ?? []),
    [report?.assignments]
  );

  const deptRows = useMemo(
    () => aggregateAssignmentsByDepartment(report?.assignments ?? []),
    [report?.assignments]
  );

  const staffMap = useMemo(
    () => new Map((dimensions?.staff ?? []).map((s) => [s.id, s])),
    [dimensions?.staff]
  );
  const qualityMap = useMemo(
    () => new Map((dimensions?.qualityOptions ?? []).map((q) => [q.id, q])),
    [dimensions?.qualityOptions]
  );

  const applyPreset = (preset: 'today' | 'last7' | 'last30') => {
    if (preset === 'today') {
      setStartDate(workspaceToday);
      setEndDate(workspaceToday);
    } else if (preset === 'last7') {
      setStartDate(shiftDateString(workspaceToday, -6));
      setEndDate(workspaceToday);
    } else {
      setStartDate(shiftDateString(workspaceToday, -29));
      setEndDate(workspaceToday);
    }
  };

  const handleExportCsv = () => {
    if (!report) return;
    const { headers, rows } = buildAssignmentReportCsvRows(report);
    const csv = buildSafeCsv(headers, rows);
    const slug = membership?.workspace.slug ?? 'workspace';
    triggerCsvDownload(`performance_report_${slug}_${startDate}_to_${endDate}.csv`, csv);
    addToast({
      variant: 'success',
      title: 'CSV report exported',
      description: 'Formula-injection protection applied to all text fields.',
    });
    logPerformanceOptimizationInteraction();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-neutral-900">
            Performance Accountability Reports
          </h1>
          <p className="text-sm text-neutral-600 mt-0.5">
            Scheduled + Logged Accountability powered by immutable historical target revisions.
            Unlogged scheduled assignments are included without target duplication.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadReport()}
            disabled={loading}
            className="min-h-[44px] px-3.5 rounded-md border border-neutral-300 bg-white text-sm font-medium text-neutral-800 hover:bg-neutral-50 inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {canExportReports && (
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={!report || loading}
              className="min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 disabled:opacity-50 inline-flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <Download className="h-4 w-4" />
              Export Safe CSV
            </button>
          )}
        </div>
      </div>

      {/* Filters Bar */}
      <div className="bg-white border border-neutral-200 rounded-md p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => applyPreset('today')}
            className="min-h-[36px] px-3 rounded border border-neutral-300 bg-white text-xs font-medium text-neutral-800 hover:bg-neutral-50"
          >
            Daily (Today)
          </button>
          <button
            type="button"
            onClick={() => applyPreset('last7')}
            className="min-h-[36px] px-3 rounded border border-neutral-300 bg-white text-xs font-medium text-neutral-800 hover:bg-neutral-50"
          >
            Last 7 Days
          </button>
          <button
            type="button"
            onClick={() => applyPreset('last30')}
            className="min-h-[36px] px-3 rounded border border-neutral-300 bg-white text-xs font-medium text-neutral-800 hover:bg-neutral-50"
          >
            Last 30 Days
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <label htmlFor="report-start" className="block text-xs text-neutral-600 mb-1">
              Start Date
            </label>
            <input
              id="report-start"
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm font-mono"
            />
          </div>
          <div>
            <label htmlFor="report-end" className="block text-xs text-neutral-600 mb-1">
              End Date
            </label>
            <input
              id="report-end"
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm font-mono"
            />
          </div>

          {canViewWorkspaceLogs && (
            <div>
              <label htmlFor="report-staff" className="block text-xs text-neutral-600 mb-1">
                Staff Member
              </label>
              <select
                id="report-staff"
                value={staffFilter}
                onChange={(e) => setStaffFilter(e.target.value)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm"
              >
                <option value="">All staff</option>
                {(dimensions?.staff ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.display_name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label htmlFor="report-dept" className="block text-xs text-neutral-600 mb-1">
              Department
            </label>
            <select
              id="report-dept"
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm"
            >
              <option value="">All departments</option>
              {(dimensions?.departments ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="report-cat" className="block text-xs text-neutral-600 mb-1">
              Category
            </label>
            <select
              id="report-cat"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm"
            >
              <option value="">All categories</option>
              {(dimensions?.categories ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {error && <ErrorAlert message={error} onRetry={() => void loadReport()} />}

      {/* Period Summary Strip */}
      {report && (
        <section aria-label="Report summary">
          <div className="grid grid-cols-2 lg:grid-cols-5 border border-neutral-200 bg-white rounded-md divide-y lg:divide-y-0 lg:divide-x divide-neutral-200">
            <div className="p-4">
              <p className="text-xs font-medium text-neutral-500 uppercase tracking-wide">
                In-Period Assignments
              </p>
              <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-neutral-900">
                {report.in_period_assignments_count}
              </p>
              <p className="text-[11px] font-mono tabular-nums text-neutral-500 mt-0.5">
                {report.logged_assignments_count} logged · {report.unlogged_assignments_count}{' '}
                unlogged
              </p>
            </div>

            <div className="p-4">
              <p className="text-xs font-medium text-neutral-500 uppercase tracking-wide">
                Combined Target
              </p>
              <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-neutral-900">
                {report.combined_target_total === null
                  ? 'N/A'
                  : formatNumber(report.combined_target_total)}
              </p>
              <p className="text-[11px] font-mono tabular-nums text-neutral-500 mt-0.5">
                Assign: {formatNumber(report.assignment_target_total)} · Ad-hoc:{' '}
                {formatNumber(report.adhoc_target_total)}
              </p>
            </div>

            <div className="p-4">
              <p className="text-xs font-medium text-neutral-500 uppercase tracking-wide">
                Completed Output
              </p>
              <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-neutral-900">
                {formatNumber(report.total_completed_quantity)}
              </p>
              <p className="text-[11px] font-mono tabular-nums text-neutral-500 mt-0.5">
                {report.total_logs_count} logs ({report.adhoc_logs_count} ad-hoc)
              </p>
            </div>

            <div className="p-4">
              <p className="text-xs font-medium text-neutral-500 uppercase tracking-wide">
                Completion Rate
              </p>
              <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-neutral-900">
                {formatPercentage(report.completion_percentage)}
              </p>
              <p className="text-[11px] text-neutral-500 mt-0.5">
                Neutral N/A when target = 0
              </p>
            </div>

            <div className="p-4">
              <p className="text-xs font-medium text-neutral-500 uppercase tracking-wide">
                Recorded Duration
              </p>
              <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-neutral-900">
                {formatDurationMinutes(report.total_duration_minutes)}
              </p>
              <p className="text-[11px] font-mono tabular-nums text-neutral-500 mt-0.5">
                {report.duration_logged_count} logged · {report.duration_missing_count} blank
              </p>
            </div>
          </div>
        </section>
      )}

      {/* Quality Breakdown Strip */}
      {report && report.quality_breakdown.length > 0 && (
        <section className="bg-white border border-neutral-200 rounded-md p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-neutral-600">
              Configurable Quality Breakdown
            </h2>
            <span className="text-xs font-mono tabular-nums text-neutral-600">
              Exception Flagged: {report.exception_flagged_count}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {report.quality_breakdown.map((item) => (
              <div
                key={item.quality_option_id}
                className="border border-neutral-200 rounded px-3 py-2.5"
              >
                <p
                  className={`text-xs font-medium ${
                    item.is_exception_flag ? 'text-amber-800' : 'text-neutral-700'
                  }`}
                >
                  {item.label}
                </p>
                <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-neutral-900">
                  {item.log_count}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Breakdown Tabs */}
      <div className="border-b border-neutral-200 flex items-center gap-1 overflow-x-auto">
        {(
          [
            { key: 'assignments', label: `Assignment-Wise (${report?.assignments.length ?? 0})` },
            { key: 'staff', label: `Staff-Wise (${staffRows.length})` },
            { key: 'departments', label: `Department-Wise (${deptRows.length})` },
            { key: 'blockers', label: `Blocker / Exception Notes (${blockerLogs.length})` },
          ] as { key: ReportTab; label: string }[]
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveTab(tab.key)}
            className={`min-h-[44px] px-4 text-sm font-medium border-b-2 whitespace-nowrap transition-colors ${
              activeTab === tab.key
                ? 'border-neutral-900 text-neutral-900'
                : 'border-transparent text-neutral-600 hover:text-neutral-900'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      {loading ? (
        <TableSkeleton rows={5} columns={6} />
      ) : activeTab === 'assignments' ? (
        !report || report.assignments.length === 0 ? (
          <EmptyState
            title="No assignments in this reporting period"
            description="Adjust the date range or filters to review historical assignment accountability."
          />
        ) : (
          <div className="border border-neutral-200 bg-white rounded-md overflow-x-auto">
            <table className="w-full text-sm text-left border-collapse">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600 uppercase tracking-wide">
                  <th className="px-4 py-3">Assignment</th>
                  <th className="px-4 py-3">Staff / Dept</th>
                  <th className="px-4 py-3 text-right">Period Target</th>
                  <th className="px-4 py-3 text-right">Current Target</th>
                  <th className="px-4 py-3 text-right">Latest Log Snapshot</th>
                  <th className="px-4 py-3 text-right">Period Completed</th>
                  <th className="px-4 py-3 text-right">Completion %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200">
                {report.assignments.map((row) => (
                  <tr key={row.work_assignment_id} className="hover:bg-neutral-50">
                    <td className="px-4 py-3">
                      <p className="font-medium text-neutral-900">{row.title}</p>
                      <p className="text-xs text-neutral-500">
                        {row.category_name} ({row.unit_label}) · Scheduled{' '}
                        {formatDisplayDate(row.scheduled_date)} · Period status:{' '}
                        {row.period_effective_status.replace('_', ' ')}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <p className="font-medium text-neutral-900">{row.staff_display_name}</p>
                      <p className="text-neutral-500">{row.department_name}</p>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums font-medium text-neutral-900">
                      {formatNumber(row.period_effective_target)}
                      <span className="block text-[11px] text-neutral-500">
                        Rev #{row.period_effective_revision_no}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-neutral-600">
                      {formatNumber(row.current_assignment_target)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-neutral-600">
                      {row.latest_log_target_snapshot === null
                        ? '—'
                        : formatNumber(row.latest_log_target_snapshot)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums font-medium text-neutral-900">
                      {formatNumber(row.period_completed_quantity)}
                      <span className="block text-[11px] text-neutral-500">
                        {row.period_logs_count} log{row.period_logs_count === 1 ? '' : 's'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-neutral-900">
                      {formatPercentage(row.period_completion_percentage)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : activeTab === 'staff' ? (
        staffRows.length === 0 ? (
          <EmptyState
            title="No staff-wise records in this period"
            description="No scheduled or logged assignments matched your selected period."
          />
        ) : (
          <div className="border border-neutral-200 bg-white rounded-md overflow-x-auto">
            <table className="w-full text-sm text-left border-collapse">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600 uppercase tracking-wide">
                  <th className="px-4 py-3">Staff Member</th>
                  <th className="px-4 py-3 text-right">Assignments (Logged / Unlogged)</th>
                  <th className="px-4 py-3 text-right">Period Target Total</th>
                  <th className="px-4 py-3 text-right">Period Completed Total</th>
                  <th className="px-4 py-3 text-right">Completion %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200">
                {staffRows.map((row) => (
                  <tr key={row.staff_profile_id} className="hover:bg-neutral-50">
                    <td className="px-4 py-3 font-medium text-neutral-900">
                      {row.staff_display_name}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-neutral-700">
                      {row.assignments_count} ({row.logged_assignments_count} /{' '}
                      {row.unlogged_assignments_count})
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-neutral-900">
                      {formatNumber(row.period_effective_target_total)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums font-medium text-neutral-900">
                      {formatNumber(row.period_completed_total)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-neutral-900">
                      {formatPercentage(row.completion_percentage)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : activeTab === 'departments' ? (
        deptRows.length === 0 ? (
          <EmptyState
            title="No department-wise records in this period"
            description="No scheduled or logged assignments matched your selected period."
          />
        ) : (
          <div className="border border-neutral-200 bg-white rounded-md overflow-x-auto">
            <table className="w-full text-sm text-left border-collapse">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600 uppercase tracking-wide">
                  <th className="px-4 py-3">Department</th>
                  <th className="px-4 py-3 text-right">Assignments (Logged / Unlogged)</th>
                  <th className="px-4 py-3 text-right">Period Target Total</th>
                  <th className="px-4 py-3 text-right">Period Completed Total</th>
                  <th className="px-4 py-3 text-right">Completion %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200">
                {deptRows.map((row) => (
                  <tr key={row.department_id} className="hover:bg-neutral-50">
                    <td className="px-4 py-3 font-medium text-neutral-900">
                      {row.department_name}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-neutral-700">
                      {row.assignments_count} ({row.logged_assignments_count} /{' '}
                      {row.unlogged_assignments_count})
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-neutral-900">
                      {formatNumber(row.period_effective_target_total)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums font-medium text-neutral-900">
                      {formatNumber(row.period_completed_total)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-neutral-900">
                      {formatPercentage(row.completion_percentage)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : blockerLogs.length === 0 ? (
        <EmptyState
          title="No blocker or exception notes recorded"
          description="Logs containing operational blocker or exception notes during the selected date range will appear here."
        />
      ) : (
        <div className="border border-neutral-200 bg-white rounded-md overflow-x-auto">
          <table className="w-full text-sm text-left border-collapse">
            <thead>
              <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600 uppercase tracking-wide">
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Staff</th>
                <th className="px-4 py-3">Quality</th>
                <th className="px-4 py-3">Blocker / Exception Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {blockerLogs.map((log) => {
                const staff = staffMap.get(log.staff_profile_id);
                const qual = qualityMap.get(log.quality_option_id);
                return (
                  <tr key={log.id} className="hover:bg-neutral-50">
                    <td className="px-4 py-3 font-mono text-xs tabular-nums whitespace-nowrap">
                      {formatDisplayDate(log.log_date)}
                    </td>
                    <td className="px-4 py-3 font-medium text-neutral-900 whitespace-nowrap">
                      {staff?.display_name ?? 'Staff'}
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
                    <td className="px-4 py-3 text-sm text-neutral-700">
                      {log.blocker_exception_notes}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
