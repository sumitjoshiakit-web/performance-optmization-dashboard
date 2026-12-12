import type { FormEvent } from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CloudOff, Edit3, Trash2 } from 'lucide-react';
import type { DailyPerformanceLogRow, WorkAssignmentRow } from '../../types/database';
import type { WorkspaceDimensions } from '../../types/domain';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { EmptyState, ErrorAlert, TableSkeleton } from '../../components/DataStates';
import { Modal } from '../../components/Modal';
import { useActiveMembership } from '../../hooks/useActiveMembership';
import { fetchWorkAssignments } from '../../services/assignmentService';
import {
  fetchPerformanceLogs,
  softDeletePerformanceLog,
  submitPerformanceLogCreate,
  submitPerformanceLogUpdate,
} from '../../services/performanceService';
import { fetchWorkspaceDimensions } from '../../services/workspaceService';
import { useOfflineStore } from '../../stores/offlineStore';
import { useToastStore } from '../../stores/toastStore';
import {
  formatDisplayDate,
  formatDurationMinutes,
  formatNumber,
  getWorkspaceDateString,
} from '../../utils/dates';
import { parseAppError } from '../../utils/errors';
import { logPerformanceOptimizationInteraction } from '../../utils/analytics';
import { hasPermission } from '../../utils/permissions';
import { parseOptionalDuration, validatePerformanceLogInput } from '../../utils/validation';

export function PerformanceLoggingPage() {
  const [searchParams] = useSearchParams();
  const initialAssignmentParam = searchParams.get('assignmentId') ?? '';

  const { membership, userId, workspaceId, workspaceToday } = useActiveMembership();
  const isOnline = useOfflineStore((s) => s.isOnline);
  const refreshQueue = useOfflineStore((s) => s.refreshQueue);
  const addToast = useToastStore((s) => s.addToast);

  const canManageWorkspaceLogs = hasPermission(
    membership?.permissions,
    'can_manage_workspace_logs'
  );
  const ownStaffId = membership?.staffProfile.id ?? '';
  const workspaceTimezone = membership?.workspace.timezone ?? 'UTC';

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dimensions, setDimensions] = useState<WorkspaceDimensions | null>(null);
  const [assignments, setAssignments] = useState<WorkAssignmentRow[]>([]);
  const [logs, setLogs] = useState<DailyPerformanceLogRow[]>([]);

  // Create form state
  const [selectedStaffId, setSelectedStaffId] = useState(ownStaffId);
  const [selectedAssignmentId, setSelectedAssignmentId] = useState(initialAssignmentParam);
  const [categoryId, setCategoryId] = useState('');
  const [qualityOptionId, setQualityOptionId] = useState('');
  const [logDate, setLogDate] = useState(workspaceToday);
  const [completedQty, setCompletedQty] = useState('');
  const [manualTargetQty, setManualTargetQty] = useState('');
  const [durationMinutes, setDurationMinutes] = useState('');
  const [blockerNotes, setBlockerNotes] = useState('');
  const [historicalReason, setHistoricalReason] = useState('');
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  // Edit modal state
  const [editingLog, setEditingLog] = useState<DailyPerformanceLogRow | null>(null);
  const [editCompletedQty, setEditCompletedQty] = useState('');
  const [editDuration, setEditDuration] = useState('');
  const [editQualityId, setEditQualityId] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editReason, setEditReason] = useState('');
  const [editErrors, setEditErrors] = useState<Record<string, string>>({});
  const [savingEdit, setSavingEdit] = useState(false);

  // Soft delete confirmation state (supervisor only)
  const [deletingLog, setDeletingLog] = useState<DailyPerformanceLogRow | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  useEffect(() => {
    setSelectedStaffId(ownStaffId);
  }, [ownStaffId]);

  useEffect(() => {
    setLogDate(workspaceToday);
  }, [workspaceToday]);

  const loadData = useCallback(async () => {
    if (!userId || !workspaceId || !ownStaffId) return;
    setLoading(true);
    setError(null);
    try {
      const [dims, assigns, recentLogs] = await Promise.all([
        fetchWorkspaceDimensions(userId, workspaceId),
        fetchWorkAssignments(userId, workspaceId, {
          staffProfileId: canManageWorkspaceLogs ? undefined : ownStaffId,
        }),
        fetchPerformanceLogs(userId, workspaceId, {
          staffProfileId: canManageWorkspaceLogs ? undefined : ownStaffId,
          limit: 40,
        }),
      ]);
      setDimensions(dims);
      setAssignments(assigns);
      setLogs(recentLogs);

      if (dims.qualityOptions.length > 0) {
        const activeQuality =
          dims.qualityOptions.find((q) => q.is_active) ?? dims.qualityOptions[0];
        setQualityOptionId((prev) => prev || activeQuality.id);
      }
      if (dims.categories.length > 0 && !initialAssignmentParam) {
        const activeCategory = dims.categories.find((c) => c.is_active) ?? dims.categories[0];
        setCategoryId((prev) => prev || activeCategory.id);
      }
    } catch (err) {
      setError(parseAppError(err).message);
    } finally {
      setLoading(false);
    }
  }, [userId, workspaceId, ownStaffId, canManageWorkspaceLogs, initialAssignmentParam]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const eligibleAssignments = useMemo(() => {
    return assignments.filter(
      (a) =>
        a.deleted_at === null &&
        a.assignment_status !== 'cancelled' &&
        a.assigned_staff_id === (canManageWorkspaceLogs ? selectedStaffId : ownStaffId)
    );
  }, [assignments, canManageWorkspaceLogs, selectedStaffId, ownStaffId]);

  const selectedAssignment = useMemo(
    () => eligibleAssignments.find((a) => a.id === selectedAssignmentId) ?? null,
    [eligibleAssignments, selectedAssignmentId]
  );

  useEffect(() => {
    if (selectedAssignment) {
      setCategoryId(selectedAssignment.category_id);
    }
  }, [selectedAssignment]);

  const categoryMap = useMemo(
    () => new Map((dimensions?.categories ?? []).map((c) => [c.id, c])),
    [dimensions?.categories]
  );
  const qualityMap = useMemo(
    () => new Map((dimensions?.qualityOptions ?? []).map((q) => [q.id, q])),
    [dimensions?.qualityOptions]
  );
  const staffMap = useMemo(
    () => new Map((dimensions?.staff ?? []).map((s) => [s.id, s])),
    [dimensions?.staff]
  );
  const assignmentMap = useMemo(
    () => new Map(assignments.map((a) => [a.id, a])),
    [assignments]
  );

  const isSupervisorHistoricalCreate =
    canManageWorkspaceLogs && Boolean(logDate) && logDate < workspaceToday;

  const handleCreateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!userId || !workspaceId) return;

    const assignmentCreatedDate = selectedAssignment
      ? getWorkspaceDateString(workspaceTimezone, new Date(selectedAssignment.created_at))
      : null;

    const validation = validatePerformanceLogInput({
      log_date: logDate,
      workspaceToday,
      work_assignment_id: selectedAssignment ? selectedAssignment.id : null,
      assignmentCreatedDate,
      category_id: categoryId,
      quality_option_id: qualityOptionId,
      completed_quantity: completedQty,
      assigned_target_quantity: manualTargetQty,
      work_duration_minutes: durationMinutes,
      blocker_exception_notes: blockerNotes,
      requiresAuditReason: isSupervisorHistoricalCreate,
      edit_reason: historicalReason,
    });

    setFormErrors(validation.errors);
    if (!validation.valid) return;

    setSubmitting(true);
    try {
      const targetStaff = canManageWorkspaceLogs ? selectedStaffId : ownStaffId;
      const parsedDuration = parseOptionalDuration(durationMinutes);
      const summaryLabel = selectedAssignment
        ? `Log ${completedQty} for "${selectedAssignment.title}" (${logDate})`
        : `Ad-hoc log ${completedQty} (${logDate})`;

      const result = await submitPerformanceLogCreate({
        userId,
        workspaceId,
        summaryLabel,
        payload: {
          staff_profile_id: targetStaff,
          work_assignment_id: selectedAssignment ? selectedAssignment.id : null,
          category_id: categoryId,
          quality_option_id: qualityOptionId,
          log_date: logDate,
          completed_quantity: Number(completedQty),
          assigned_target_quantity: selectedAssignment
            ? null
            : manualTargetQty.trim() === ''
              ? 0
              : Number(manualTargetQty),
          client_observed_target_quantity: selectedAssignment
            ? Number(selectedAssignment.target_quantity)
            : null,
          work_duration_minutes: parsedDuration,
          blocker_exception_notes: blockerNotes.trim() || null,
          client_recorded_at: new Date().toISOString(),
          ...(isSupervisorHistoricalCreate ? { edit_reason: historicalReason.trim() } : {}),
        },
      });

      if (result.mode === 'queued_offline') {
        await refreshQueue(userId, workspaceId);
        addToast({
          variant: 'info',
          title: 'Performance log saved offline',
          description: 'Queued in IndexedDB and will sync automatically once online.',
        });
        logPerformanceOptimizationInteraction();
      } else if (result.response?.status === 'quarantined') {
        addToast({
          variant: 'warning',
          title: 'Submission quarantined for supervisor review',
          description:
            'This log fell outside the 24-hour offline grace window and has been preserved safely for supervisor approval.',
        });
        logPerformanceOptimizationInteraction();
      } else if (result.response?.status !== 'conflict') {
        addToast({
          variant: 'success',
          title: 'Performance log recorded',
        });
        logPerformanceOptimizationInteraction();
      }

      setCompletedQty('');
      setDurationMinutes('');
      setBlockerNotes('');
      setHistoricalReason('');
      setManualTargetQty('');
      setFormErrors({});
      if (result.mode === 'online') {
        await loadData();
      }
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Unable to record performance log',
        description: parseAppError(err).message,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const openEditModal = (log: DailyPerformanceLogRow) => {
    setEditingLog(log);
    setEditCompletedQty(String(log.completed_quantity));
    setEditDuration(
      log.work_duration_minutes === null ? '' : String(log.work_duration_minutes)
    );
    setEditQualityId(log.quality_option_id);
    setEditNotes(log.blocker_exception_notes ?? '');
    setEditReason('');
    setEditErrors({});
  };

  const handleEditSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingLog || !userId || !workspaceId) return;

    const isHistorical = editingLog.log_date !== workspaceToday;
    const requiresReason = canManageWorkspaceLogs && isHistorical;

    const validation = validatePerformanceLogInput({
      log_date: editingLog.log_date,
      workspaceToday,
      work_assignment_id: editingLog.work_assignment_id,
      category_id: editingLog.category_id,
      quality_option_id: editQualityId,
      completed_quantity: editCompletedQty,
      assigned_target_quantity: String(editingLog.assigned_target_quantity),
      work_duration_minutes: editDuration,
      blocker_exception_notes: editNotes,
      requiresAuditReason: requiresReason,
      edit_reason: editReason,
    });

    setEditErrors(validation.errors);
    if (!validation.valid) return;

    setSavingEdit(true);
    try {
      const result = await submitPerformanceLogUpdate({
        userId,
        workspaceId,
        logId: editingLog.id,
        baseVersion: editingLog.version,
        summaryLabel: `Edit log from ${editingLog.log_date} (qty ${editCompletedQty})`,
        payload: {
          quality_option_id: editQualityId,
          completed_quantity: Number(editCompletedQty),
          work_duration_minutes: parseOptionalDuration(editDuration),
          blocker_exception_notes: editNotes.trim() || null,
          ...(requiresReason ? { edit_reason: editReason.trim() } : {}),
        },
      });

      if (result.mode === 'queued_offline') {
        await refreshQueue(userId, workspaceId);
        addToast({
          variant: 'info',
          title: 'Edit queued offline',
          description: 'Changes will sync with optimistic version validation when online.',
        });
        logPerformanceOptimizationInteraction();
        setEditingLog(null);
      } else if (result.response?.status === 'conflict') {
        addToast({
          variant: 'warning',
          title: 'Version conflict detected',
          description: `Server record is now at v${result.response.server_version}. Reloading latest version.`,
        });
        setEditingLog(null);
        await loadData();
      } else {
        addToast({ variant: 'success', title: 'Performance log updated' });
        logPerformanceOptimizationInteraction();
        setEditingLog(null);
        await loadData();
      }
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Update rejected',
        description: parseAppError(err).message,
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async (reason?: string) => {
    if (!deletingLog || !workspaceId || !reason) return;
    setDeletingBusy(true);
    try {
      const res = await softDeletePerformanceLog({
        workspaceId,
        logId: deletingLog.id,
        baseVersion: deletingLog.version,
        reason,
      });
      if (res.status === 'conflict') {
        addToast({
          variant: 'warning',
          title: 'Record changed before archiving',
          description: 'Refreshing log list.',
        });
      } else {
        addToast({ variant: 'success', title: 'Performance log archived' });
        logPerformanceOptimizationInteraction();
      }
      setDeletingLog(null);
      await loadData();
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Unable to archive log',
        description: parseAppError(err).message,
      });
    } finally {
      setDeletingBusy(false);
    }
  };

  const canEditLog = (log: DailyPerformanceLogRow): boolean => {
    if (canManageWorkspaceLogs) return true;
    return (
      log.staff_profile_id === ownStaffId &&
      log.recorded_by_profile_id === userId &&
      log.log_date === workspaceToday &&
      log.deleted_at === null
    );
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-neutral-900">
          Daily Performance Logging
        </h1>
        <p className="text-sm text-neutral-600 mt-0.5">
          Record daily output against assigned work or ad-hoc tasks. Same-day self-edits follow{' '}
          <span className="font-mono">{workspaceTimezone}</span> ({workspaceToday}).
        </p>
      </div>

      {!isOnline && (
        <div className="border border-neutral-300 bg-white rounded-md px-4 py-3 flex items-center gap-2.5 text-sm text-neutral-800">
          <CloudOff className="h-4 w-4 shrink-0" />
          <span>
            Offline mode active. Submissions will be stored securely in IndexedDB and synced when
            connectivity returns.
          </span>
        </div>
      )}

      {error && <ErrorAlert message={error} onRetry={() => void loadData()} />}

      {/* Create Performance Log Form */}
      <section className="bg-white border border-neutral-200 rounded-md p-5">
        <h2 className="text-base font-semibold text-neutral-900 mb-4">
          Record Performance Entry
        </h2>

        <form onSubmit={(e) => void handleCreateSubmit(e)} className="space-y-4" noValidate>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {canManageWorkspaceLogs && (
              <div>
                <label
                  htmlFor="log-staff"
                  className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
                >
                  Staff Member
                </label>
                <select
                  id="log-staff"
                  value={selectedStaffId}
                  onChange={(e) => {
                    setSelectedStaffId(e.target.value);
                    setSelectedAssignmentId('');
                  }}
                  className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm text-neutral-900"
                >
                  {(dimensions?.staff ?? []).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.display_name}
                      {s.employee_code ? ` (${s.employee_code})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label
                htmlFor="log-assignment"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Work Assignment (or Ad-Hoc)
              </label>
              <select
                id="log-assignment"
                value={selectedAssignmentId}
                onChange={(e) => setSelectedAssignmentId(e.target.value)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm text-neutral-900"
              >
                <option value="">Ad-hoc / Unassigned work</option>
                {eligibleAssignments.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.title} — Target: {a.target_quantity} ({a.scheduled_date})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="log-date"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Log Date <span className="text-red-700">*</span>
              </label>
              <input
                id="log-date"
                type="date"
                max={workspaceToday}
                value={logDate}
                onChange={(e) => setLogDate(e.target.value)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm font-mono text-neutral-900"
              />
              {formErrors.log_date && (
                <p className="mt-1 text-xs text-red-700" role="alert">
                  {formErrors.log_date}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="log-category"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Operation Category <span className="text-red-700">*</span>
              </label>
              <select
                id="log-category"
                value={categoryId}
                disabled={Boolean(selectedAssignment)}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm text-neutral-900 disabled:bg-neutral-100"
              >
                <option value="">Select category</option>
                {(dimensions?.categories ?? [])
                  .filter((c) => c.is_active || c.id === categoryId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.unit_label})
                    </option>
                  ))}
              </select>
              {formErrors.category_id && (
                <p className="mt-1 text-xs text-red-700" role="alert">
                  {formErrors.category_id}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="log-completed-qty"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Completed Quantity <span className="text-red-700">*</span>
              </label>
              <input
                id="log-completed-qty"
                type="number"
                step="any"
                min="0"
                value={completedQty}
                onChange={(e) => setCompletedQty(e.target.value)}
                placeholder="e.g. 12"
                className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm font-mono tabular-nums text-neutral-900"
              />
              {formErrors.completed_quantity && (
                <p className="mt-1 text-xs text-red-700" role="alert">
                  {formErrors.completed_quantity}
                </p>
              )}
            </div>

            {selectedAssignment ? (
              <div>
                <p className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5">
                  Observed Assignment Target
                </p>
                <div className="min-h-[44px] rounded-md border border-neutral-200 bg-neutral-50 px-3 flex items-center justify-between text-sm font-mono tabular-nums text-neutral-800">
                  <span>{formatNumber(selectedAssignment.target_quantity)}</span>
                  <span className="text-[11px] font-sans text-neutral-500">
                    Server snapshots canonical target
                  </span>
                </div>
              </div>
            ) : (
              <div>
                <label
                  htmlFor="log-adhoc-target"
                  className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
                >
                  Ad-Hoc Target Quantity (Optional)
                </label>
                <input
                  id="log-adhoc-target"
                  type="number"
                  step="any"
                  min="0"
                  value={manualTargetQty}
                  onChange={(e) => setManualTargetQty(e.target.value)}
                  placeholder="0 if untargeted"
                  className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm font-mono tabular-nums text-neutral-900"
                />
                {formErrors.assigned_target_quantity && (
                  <p className="mt-1 text-xs text-red-700" role="alert">
                    {formErrors.assigned_target_quantity}
                  </p>
                )}
              </div>
            )}

            <div>
              <label
                htmlFor="log-duration"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Work Duration in Minutes (Optional)
              </label>
              <input
                id="log-duration"
                type="number"
                min="1"
                max="1440"
                step="1"
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(e.target.value)}
                placeholder="Leave blank if not tracked"
                className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm font-mono tabular-nums text-neutral-900"
              />
              {formErrors.work_duration_minutes && (
                <p className="mt-1 text-xs text-red-700" role="alert">
                  {formErrors.work_duration_minutes}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="log-quality"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Quality Status <span className="text-red-700">*</span>
              </label>
              <select
                id="log-quality"
                value={qualityOptionId}
                onChange={(e) => setQualityOptionId(e.target.value)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm text-neutral-900"
              >
                <option value="">Select quality indicator</option>
                {(dimensions?.qualityOptions ?? [])
                  .filter((q) => q.is_active)
                  .map((q) => (
                    <option key={q.id} value={q.id}>
                      {q.label}
                      {q.is_exception_flag ? ' (Exception)' : ''}
                    </option>
                  ))}
              </select>
              {formErrors.quality_option_id && (
                <p className="mt-1 text-xs text-red-700" role="alert">
                  {formErrors.quality_option_id}
                </p>
              )}
            </div>
          </div>

          <div>
            <label
              htmlFor="log-notes"
              className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
            >
              Blocker / Exception Notes (Optional)
            </label>
            <textarea
              id="log-notes"
              rows={2}
              value={blockerNotes}
              onChange={(e) => setBlockerNotes(e.target.value)}
              placeholder="Document editorial blockers, CMS outages, or exception context..."
              className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900"
            />
          </div>

          {isSupervisorHistoricalCreate && (
            <div>
              <label
                htmlFor="log-historical-reason"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Supervisor Historical Entry Reason <span className="text-red-700">*</span>
              </label>
              <input
                id="log-historical-reason"
                type="text"
                value={historicalReason}
                onChange={(e) => setHistoricalReason(e.target.value)}
                placeholder="Reason for recording a prior-day entry (min 3 characters)"
                className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm text-neutral-900"
              />
              {formErrors.edit_reason && (
                <p className="mt-1 text-xs text-red-700" role="alert">
                  {formErrors.edit_reason}
                </p>
              )}
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting || loading}
              className="min-h-[44px] px-5 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 disabled:opacity-50"
            >
              {submitting
                ? 'Saving...'
                : !isOnline
                  ? 'Queue Offline Entry'
                  : 'Save Performance Log'}
            </button>
          </div>
        </form>
      </section>

      {/* Logs History Table */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-neutral-900">
            {canManageWorkspaceLogs ? 'Workspace Performance Logs' : 'Your Performance Logs'}
          </h2>
          <span className="text-xs text-neutral-500">
            Same-day logs can be edited directly; prior-day edits require supervisor privileges.
          </span>
        </div>

        {loading ? (
          <TableSkeleton rows={5} columns={7} />
        ) : logs.length === 0 ? (
          <EmptyState
            title="No performance logs found"
            description="Use the form above to record your first daily output entry."
          />
        ) : (
          <div className="border border-neutral-200 bg-white rounded-md overflow-x-auto">
            <table className="w-full text-sm text-left border-collapse">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600 uppercase tracking-wide">
                  <th className="px-4 py-3">Date</th>
                  {canManageWorkspaceLogs && <th className="px-4 py-3">Staff</th>}
                  <th className="px-4 py-3">Assignment / Category</th>
                  <th className="px-4 py-3 text-right">Completed</th>
                  <th className="px-4 py-3 text-right">Target</th>
                  <th className="px-4 py-3">Duration</th>
                  <th className="px-4 py-3">Quality</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200">
                {logs.map((log) => {
                  const cat = categoryMap.get(log.category_id);
                  const qual = qualityMap.get(log.quality_option_id);
                  const staff = staffMap.get(log.staff_profile_id);
                  const assign = log.work_assignment_id
                    ? assignmentMap.get(log.work_assignment_id)
                    : null;
                  const editable = canEditLog(log);

                  return (
                    <tr key={log.id} className="hover:bg-neutral-50">
                      <td className="px-4 py-3 font-mono text-xs tabular-nums whitespace-nowrap">
                        {formatDisplayDate(log.log_date)}
                        <span className="block text-[11px] text-neutral-400">v{log.version}</span>
                      </td>
                      {canManageWorkspaceLogs && (
                        <td className="px-4 py-3 text-neutral-900 whitespace-nowrap">
                          {staff?.display_name ?? 'Staff'}
                        </td>
                      )}
                      <td className="px-4 py-3">
                        <p className="font-medium text-neutral-900">
                          {assign ? assign.title : cat?.name ?? 'Ad-hoc Entry'}
                        </p>
                        <p className="text-xs text-neutral-500">
                          {cat ? `${cat.name} (${cat.unit_label})` : 'Category'}
                          {log.blocker_exception_notes
                            ? ` · ${log.blocker_exception_notes}`
                            : ''}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-medium">
                        {formatNumber(log.completed_quantity)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-neutral-600">
                        {formatNumber(log.assigned_target_quantity)}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-neutral-700 whitespace-nowrap">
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
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {editable ? (
                            <button
                              type="button"
                              onClick={() => openEditModal(log)}
                              className="min-h-[36px] px-2.5 rounded border border-neutral-300 bg-white text-xs font-medium text-neutral-800 hover:bg-neutral-50 inline-flex items-center gap-1"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              Edit
                            </button>
                          ) : (
                            <span className="text-xs text-neutral-400">Locked</span>
                          )}
                          {canManageWorkspaceLogs && (
                            <button
                              type="button"
                              onClick={() => setDeletingLog(log)}
                              aria-label="Archive performance log"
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
      </section>

      {/* Edit Log Modal */}
      <Modal
        open={Boolean(editingLog)}
        onClose={() => setEditingLog(null)}
        title="Edit Performance Log"
        description={
          editingLog
            ? `Log date: ${editingLog.log_date} · Current version: v${editingLog.version}`
            : undefined
        }
      >
        {editingLog && (
          <form onSubmit={(e) => void handleEditSubmit(e)} className="space-y-4" noValidate>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="edit-completed"
                  className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
                >
                  Completed Quantity <span className="text-red-700">*</span>
                </label>
                <input
                  id="edit-completed"
                  type="number"
                  step="any"
                  min="0"
                  value={editCompletedQty}
                  onChange={(e) => setEditCompletedQty(e.target.value)}
                  className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm font-mono tabular-nums"
                />
                {editErrors.completed_quantity && (
                  <p className="mt-1 text-xs text-red-700">{editErrors.completed_quantity}</p>
                )}
              </div>

              <div>
                <label
                  htmlFor="edit-duration"
                  className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
                >
                  Duration Minutes (Optional)
                </label>
                <input
                  id="edit-duration"
                  type="number"
                  min="1"
                  max="1440"
                  step="1"
                  value={editDuration}
                  onChange={(e) => setEditDuration(e.target.value)}
                  placeholder="Blank for not recorded"
                  className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm font-mono tabular-nums"
                />
                {editErrors.work_duration_minutes && (
                  <p className="mt-1 text-xs text-red-700">{editErrors.work_duration_minutes}</p>
                )}
              </div>
            </div>

            <div>
              <label
                htmlFor="edit-quality"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Quality Status
              </label>
              <select
                id="edit-quality"
                value={editQualityId}
                onChange={(e) => setEditQualityId(e.target.value)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm"
              >
                {(dimensions?.qualityOptions ?? []).map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="edit-notes"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Blocker / Exception Notes
              </label>
              <textarea
                id="edit-notes"
                rows={2}
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                className="w-full rounded-md border border-neutral-300 px-3 py-2 text-sm"
              />
            </div>

            {canManageWorkspaceLogs && editingLog.log_date !== workspaceToday && (
              <div>
                <label
                  htmlFor="edit-audit-reason"
                  className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
                >
                  Historical Edit Audit Reason <span className="text-red-700">*</span>
                </label>
                <input
                  id="edit-audit-reason"
                  type="text"
                  value={editReason}
                  onChange={(e) => setEditReason(e.target.value)}
                  placeholder="Required for historical supervisor corrections (min 3 chars)"
                  className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm"
                />
                {editErrors.edit_reason && (
                  <p className="mt-1 text-xs text-red-700">{editErrors.edit_reason}</p>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingLog(null)}
                className="min-h-[44px] px-4 rounded-md border border-neutral-300 bg-white text-sm font-medium text-neutral-800 hover:bg-neutral-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 disabled:opacity-50"
              >
                {savingEdit ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(deletingLog)}
        onClose={() => setDeletingLog(null)}
        onConfirm={handleConfirmDelete}
        title="Archive performance log"
        description="Archived performance logs are excluded from operational totals while preserving the full audit trail."
        confirmLabel="Archive Log"
        destructive
        requireReason
        reasonLabel="Supervisor archive reason"
        busy={deletingBusy}
      />
    </div>
  );
}
