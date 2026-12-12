import type { FormEvent } from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Edit3, History, Plus, Trash2 } from 'lucide-react';
import type {
  AssignmentStatus,
  WorkAssignmentRow,
  WorkAssignmentStatusHistoryRow,
  WorkAssignmentTargetHistoryRow,
} from '../../types/database';
import type { WorkspaceDimensions } from '../../types/domain';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { EmptyState, ErrorAlert, TableSkeleton } from '../../components/DataStates';
import { Modal } from '../../components/Modal';
import { useActiveMembership } from '../../hooks/useActiveMembership';
import {
  createWorkAssignment,
  fetchAssignmentHistory,
  fetchWorkAssignments,
  softDeleteWorkAssignment,
  updateWorkAssignment,
} from '../../services/assignmentService';
import { fetchWorkspaceDimensions } from '../../services/workspaceService';
import { useToastStore } from '../../stores/toastStore';
import {
  formatDisplayDate,
  formatDisplayDateTime,
  formatNumber,
} from '../../utils/dates';
import { parseAppError } from '../../utils/errors';
import { logPerformanceOptimizationInteraction } from '../../utils/analytics';
import { hasPermission } from '../../utils/permissions';
import { validateAssignmentInput } from '../../utils/validation';

export function AssignmentsPage() {
  const { membership, userId, workspaceId, workspaceToday } = useActiveMembership();
  const addToast = useToastStore((s) => s.addToast);

  const canManageAssignments = hasPermission(
    membership?.permissions,
    'can_manage_assignments'
  );

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dimensions, setDimensions] = useState<WorkspaceDimensions | null>(null);
  const [assignments, setAssignments] = useState<WorkAssignmentRow[]>([]);

  // Filters
  const [deptFilter, setDeptFilter] = useState('');
  const [staffFilter, setStaffFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  // Create / Edit modal state
  const [modalMode, setModalMode] = useState<'create' | 'edit' | null>(null);
  const [editingAssign, setEditingAssign] = useState<WorkAssignmentRow | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [assignedStaffId, setAssignedStaffId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [targetQuantity, setTargetQuantity] = useState('');
  const [scheduledDate, setScheduledDate] = useState(workspaceToday);
  const [dueDate, setDueDate] = useState('');
  const [assignmentStatus, setAssignmentStatus] = useState<AssignmentStatus>('assigned');
  const [changeReason, setChangeReason] = useState('');
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  // History modal
  const [historyAssign, setHistoryAssign] = useState<WorkAssignmentRow | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [targetHistory, setTargetHistory] = useState<WorkAssignmentTargetHistoryRow[]>([]);
  const [statusHistory, setStatusHistory] = useState<WorkAssignmentStatusHistoryRow[]>([]);

  // Soft delete
  const [archivingAssign, setArchivingAssign] = useState<WorkAssignmentRow | null>(null);
  const [archivingBusy, setArchivingBusy] = useState(false);

  const loadData = useCallback(async () => {
    if (!userId || !workspaceId) return;
    setLoading(true);
    setError(null);
    try {
      const [dims, rows] = await Promise.all([
        fetchWorkspaceDimensions(userId, workspaceId),
        fetchWorkAssignments(userId, workspaceId),
      ]);
      setDimensions(dims);
      setAssignments(rows);
    } catch (err) {
      setError(parseAppError(err).message);
    } finally {
      setLoading(false);
    }
  }, [userId, workspaceId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const deptMap = useMemo(
    () => new Map((dimensions?.departments ?? []).map((d) => [d.id, d])),
    [dimensions?.departments]
  );
  const staffMap = useMemo(
    () => new Map((dimensions?.staff ?? []).map((s) => [s.id, s])),
    [dimensions?.staff]
  );
  const catMap = useMemo(
    () => new Map((dimensions?.categories ?? []).map((c) => [c.id, c])),
    [dimensions?.categories]
  );

  const filteredAssignments = useMemo(() => {
    return assignments.filter((a) => {
      if (deptFilter && a.department_id !== deptFilter) return false;
      if (staffFilter && a.assigned_staff_id !== staffFilter) return false;
      if (statusFilter && a.assignment_status !== statusFilter) return false;
      return true;
    });
  }, [assignments, deptFilter, staffFilter, statusFilter]);

  const openCreateModal = () => {
    setModalMode('create');
    setEditingAssign(null);
    setTitle('');
    setDescription('');
    setDepartmentId(dimensions?.departments[0]?.id ?? '');
    setAssignedStaffId(dimensions?.staff[0]?.id ?? '');
    setCategoryId(dimensions?.categories[0]?.id ?? '');
    setTargetQuantity('');
    setScheduledDate(workspaceToday);
    setDueDate('');
    setAssignmentStatus('assigned');
    setChangeReason('');
    setFormErrors({});
  };

  const openEditModal = (a: WorkAssignmentRow) => {
    setModalMode('edit');
    setEditingAssign(a);
    setTitle(a.title);
    setDescription(a.description ?? '');
    setDepartmentId(a.department_id);
    setAssignedStaffId(a.assigned_staff_id);
    setCategoryId(a.category_id);
    setTargetQuantity(String(a.target_quantity));
    setScheduledDate(a.scheduled_date);
    setDueDate(a.due_date ?? '');
    setAssignmentStatus(a.assignment_status);
    setChangeReason('');
    setFormErrors({});
  };

  const openHistoryModal = async (a: WorkAssignmentRow) => {
    if (!workspaceId) return;
    setHistoryAssign(a);
    setHistoryLoading(true);
    setTargetHistory([]);
    setStatusHistory([]);
    try {
      const res = await fetchAssignmentHistory(workspaceId, a.id);
      setTargetHistory(res.targetHistory);
      setStatusHistory(res.statusHistory);
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Unable to load assignment history',
        description: parseAppError(err).message,
      });
    } finally {
      setHistoryLoading(false);
    }
  };

  const targetChanged =
    modalMode === 'edit' &&
    editingAssign !== null &&
    Number(targetQuantity) !== Number(editingAssign.target_quantity);
  const statusChanged =
    modalMode === 'edit' &&
    editingAssign !== null &&
    assignmentStatus !== editingAssign.assignment_status;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspaceId) return;

    const validation = validateAssignmentInput({
      title,
      department_id: departmentId,
      assigned_staff_id: assignedStaffId,
      category_id: categoryId,
      target_quantity: targetQuantity,
      scheduled_date: scheduledDate,
      due_date: dueDate,
      change_reason: changeReason,
      requireChangeReason: targetChanged || statusChanged,
    });

    setFormErrors(validation.errors);
    if (!validation.valid) return;

    setSaving(true);
    try {
      if (modalMode === 'create') {
        const res = await createWorkAssignment(workspaceId, {
          department_id: departmentId,
          assigned_staff_id: assignedStaffId,
          category_id: categoryId,
          title: title.trim(),
          description: description.trim() || null,
          target_quantity: Number(targetQuantity),
          scheduled_date: scheduledDate,
          due_date: dueDate || null,
        });
        addToast({
          variant: 'success',
          title: 'Work assignment created',
          description: 'Initial target and status history revision recorded automatically.',
        });
        if (res.status !== 'conflict') {
          logPerformanceOptimizationInteraction();
        }
      } else if (modalMode === 'edit' && editingAssign) {
        const res = await updateWorkAssignment(
          workspaceId,
          editingAssign.id,
          editingAssign.version,
          {
            department_id: departmentId,
            assigned_staff_id: assignedStaffId,
            category_id: categoryId,
            title: title.trim(),
            description: description.trim() || null,
            target_quantity: Number(targetQuantity),
            scheduled_date: scheduledDate,
            due_date: dueDate || null,
            assignment_status: assignmentStatus,
            change_reason: changeReason.trim() || undefined,
          }
        );
        if (res.status === 'conflict') {
          addToast({
            variant: 'warning',
            title: 'Assignment updated concurrently',
            description: 'Reloading latest assignment records.',
          });
        } else {
          addToast({ variant: 'success', title: 'Work assignment updated' });
          logPerformanceOptimizationInteraction();
        }
      }
      setModalMode(null);
      setEditingAssign(null);
      await loadData();
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Unable to save assignment',
        description: parseAppError(err).message,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmArchive = async (reason?: string) => {
    if (!archivingAssign || !workspaceId || !reason) return;
    setArchivingBusy(true);
    try {
      const res = await softDeleteWorkAssignment(
        workspaceId,
        archivingAssign.id,
        archivingAssign.version,
        reason
      );
      addToast({ variant: 'success', title: 'Work assignment archived' });
      if (res.status !== 'conflict') {
        logPerformanceOptimizationInteraction();
      }
      setArchivingAssign(null);
      await loadData();
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Unable to archive assignment',
        description: parseAppError(err).message,
      });
    } finally {
      setArchivingBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-neutral-900">
            Work Assignments & Target History
          </h1>
          <p className="text-sm text-neutral-600 mt-0.5">
            Assign individual floor deliverables with full immutable revision history for every
            target and status change.
          </p>
        </div>

        {canManageAssignments && (
          <button
            type="button"
            onClick={openCreateModal}
            disabled={loading}
            className="min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 disabled:opacity-50 inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            New Assignment
          </button>
        )}
      </div>

      {/* Filters */}
      <div className="bg-white border border-neutral-200 rounded-md p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-3">
        <select
          value={deptFilter}
          onChange={(e) => setDeptFilter(e.target.value)}
          aria-label="Filter by department"
          className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm"
        >
          <option value="">All departments</option>
          {(dimensions?.departments ?? []).map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>

        <select
          value={staffFilter}
          onChange={(e) => setStaffFilter(e.target.value)}
          aria-label="Filter by staff member"
          className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm"
        >
          <option value="">All staff members</option>
          {(dimensions?.staff ?? []).map((s) => (
            <option key={s.id} value={s.id}>
              {s.display_name}
            </option>
          ))}
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter by status"
          className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm"
        >
          <option value="">All statuses</option>
          <option value="assigned">Assigned</option>
          <option value="in_progress">In Progress</option>
          <option value="completed">Completed</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </div>

      {error && <ErrorAlert message={error} onRetry={() => void loadData()} />}

      {loading ? (
        <TableSkeleton rows={5} columns={6} />
      ) : filteredAssignments.length === 0 ? (
        <EmptyState
          title="No work assignments found"
          description="Create an individual work assignment to set daily targets for newsroom floor staff."
          action={
            canManageAssignments ? (
              <button
                type="button"
                onClick={openCreateModal}
                className="min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800"
              >
                Create First Assignment
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="border border-neutral-200 bg-white rounded-md overflow-x-auto">
          <table className="w-full text-sm text-left border-collapse">
            <thead>
              <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600 uppercase tracking-wide">
                <th className="px-4 py-3">Assignment</th>
                <th className="px-4 py-3">Assigned Staff / Dept</th>
                <th className="px-4 py-3">Schedule</th>
                <th className="px-4 py-3 text-right">Current Target</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {filteredAssignments.map((a) => {
                const staff = staffMap.get(a.assigned_staff_id);
                const dept = deptMap.get(a.department_id);
                const cat = catMap.get(a.category_id);

                return (
                  <tr key={a.id} className="hover:bg-neutral-50">
                    <td className="px-4 py-3">
                      <p className="font-medium text-neutral-900">{a.title}</p>
                      <p className="text-xs text-neutral-500">
                        {cat ? `${cat.name} (${cat.unit_label})` : 'Category'} · v{a.version}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <p className="font-medium text-neutral-900">
                        {staff?.display_name ?? 'Staff'}
                      </p>
                      <p className="text-neutral-500">{dept?.name ?? 'Department'}</p>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums whitespace-nowrap text-neutral-700">
                      <div>{formatDisplayDate(a.scheduled_date)}</div>
                      {a.due_date && (
                        <div className="text-neutral-500">
                          Due {formatDisplayDate(a.due_date)}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums font-medium text-neutral-900 whitespace-nowrap">
                      {formatNumber(a.target_quantity)} {cat?.unit_label ?? ''}
                    </td>
                    <td className="px-4 py-3 text-xs capitalize whitespace-nowrap">
                      <span
                        className={
                          a.assignment_status === 'completed'
                            ? 'text-emerald-700 font-medium'
                            : a.assignment_status === 'cancelled'
                              ? 'text-neutral-400'
                              : 'text-neutral-900'
                        }
                      >
                        {a.assignment_status.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void openHistoryModal(a)}
                          className="min-h-[36px] px-2.5 rounded border border-neutral-300 bg-white text-xs font-medium text-neutral-800 hover:bg-neutral-50 inline-flex items-center gap-1"
                        >
                          <History className="h-3.5 w-3.5" />
                          History
                        </button>
                        {canManageAssignments && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEditModal(a)}
                              className="min-h-[36px] px-2.5 rounded border border-neutral-300 bg-white text-xs font-medium text-neutral-800 hover:bg-neutral-50 inline-flex items-center gap-1"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => setArchivingAssign(a)}
                              aria-label={`Archive ${a.title}`}
                              className="min-h-[36px] min-w-[36px] rounded border border-neutral-300 bg-white text-red-700 hover:bg-red-50 inline-flex items-center justify-center"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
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

      {/* Create / Edit Assignment Modal */}
      <Modal
        open={modalMode !== null}
        onClose={() => setModalMode(null)}
        title={
          modalMode === 'create' ? 'Create Work Assignment' : 'Update Work Assignment & Target'
        }
        description={
          modalMode === 'edit'
            ? 'Updating target quantity or status automatically appends a new immutable history revision.'
            : 'Assign individual work with a measurable target quantity.'
        }
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
          <div>
            <label
              htmlFor="assign-title"
              className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
            >
              Assignment Title <span className="text-red-700">*</span>
            </label>
            <input
              id="assign-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Breaking News Morning Copy Desk"
              className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm"
            />
            {formErrors.title && (
              <p className="mt-1 text-xs text-red-700">{formErrors.title}</p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="assign-dept"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Department <span className="text-red-700">*</span>
              </label>
              <select
                id="assign-dept"
                value={departmentId}
                onChange={(e) => setDepartmentId(e.target.value)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm"
              >
                <option value="">Select department</option>
                {(dimensions?.departments ?? []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
              {formErrors.department_id && (
                <p className="mt-1 text-xs text-red-700">{formErrors.department_id}</p>
              )}
            </div>

            <div>
              <label
                htmlFor="assign-staff"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Assigned Staff Member <span className="text-red-700">*</span>
              </label>
              <select
                id="assign-staff"
                value={assignedStaffId}
                onChange={(e) => setAssignedStaffId(e.target.value)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm"
              >
                <option value="">Select staff</option>
                {(dimensions?.staff ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.display_name}
                  </option>
                ))}
              </select>
              {formErrors.assigned_staff_id && (
                <p className="mt-1 text-xs text-red-700">{formErrors.assigned_staff_id}</p>
              )}
            </div>

            <div>
              <label
                htmlFor="assign-category"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Operation Category <span className="text-red-700">*</span>
              </label>
              <select
                id="assign-category"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm"
              >
                <option value="">Select category</option>
                {(dimensions?.categories ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.unit_label})
                  </option>
                ))}
              </select>
              {formErrors.category_id && (
                <p className="mt-1 text-xs text-red-700">{formErrors.category_id}</p>
              )}
            </div>

            <div>
              <label
                htmlFor="assign-target"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Target Quantity <span className="text-red-700">*</span>
              </label>
              <input
                id="assign-target"
                type="number"
                step="any"
                min="0"
                value={targetQuantity}
                onChange={(e) => setTargetQuantity(e.target.value)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm font-mono tabular-nums"
              />
              {formErrors.target_quantity && (
                <p className="mt-1 text-xs text-red-700">{formErrors.target_quantity}</p>
              )}
            </div>

            <div>
              <label
                htmlFor="assign-scheduled"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Scheduled Date <span className="text-red-700">*</span>
              </label>
              <input
                id="assign-scheduled"
                type="date"
                value={scheduledDate}
                onChange={(e) => setScheduledDate(e.target.value)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm font-mono"
              />
              {formErrors.scheduled_date && (
                <p className="mt-1 text-xs text-red-700">{formErrors.scheduled_date}</p>
              )}
            </div>

            <div>
              <label
                htmlFor="assign-due"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Due Date (Optional)
              </label>
              <input
                id="assign-due"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm font-mono"
              />
              {formErrors.due_date && (
                <p className="mt-1 text-xs text-red-700">{formErrors.due_date}</p>
              )}
            </div>
          </div>

          {modalMode === 'edit' && (
            <div>
              <label
                htmlFor="assign-status"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Assignment Status
              </label>
              <select
                id="assign-status"
                value={assignmentStatus}
                onChange={(e) => setAssignmentStatus(e.target.value as AssignmentStatus)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm"
              >
                <option value="assigned">Assigned</option>
                <option value="in_progress">In Progress</option>
                <option value="completed">Completed</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </div>
          )}

          <div>
            <label
              htmlFor="assign-desc"
              className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
            >
              Description / Editorial Notes (Optional)
            </label>
            <textarea
              id="assign-desc"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-md border border-neutral-300 px-3 py-2 text-sm"
            />
          </div>

          {(targetChanged || statusChanged) && (
            <div>
              <label
                htmlFor="assign-change-reason"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Target / Status Revision Reason <span className="text-red-700">*</span>
              </label>
              <input
                id="assign-change-reason"
                type="text"
                value={changeReason}
                onChange={(e) => setChangeReason(e.target.value)}
                placeholder="Explain why the target or status changed (stored in immutable history)"
                className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm"
              />
              {formErrors.change_reason && (
                <p className="mt-1 text-xs text-red-700">{formErrors.change_reason}</p>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setModalMode(null)}
              className="min-h-[44px] px-4 rounded-md border border-neutral-300 bg-white text-sm font-medium text-neutral-800 hover:bg-neutral-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 disabled:opacity-50"
            >
              {saving
                ? 'Saving...'
                : modalMode === 'create'
                  ? 'Create Assignment'
                  : 'Save Assignment'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Immutable Target & Status History Modal */}
      <Modal
        open={Boolean(historyAssign)}
        onClose={() => setHistoryAssign(null)}
        title={`Revision History: ${historyAssign?.title ?? ''}`}
        description={
          historyAssign
            ? `Current live target: ${formatNumber(historyAssign.target_quantity)} · Current status: ${historyAssign.assignment_status.replace('_', ' ')}`
            : undefined
        }
        maxWidthClass="max-w-2xl"
      >
        {historyLoading ? (
          <TableSkeleton rows={3} columns={4} />
        ) : (
          <div className="space-y-5">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-neutral-600 mb-2">
                Target Quantity Revisions (Immutable)
              </h3>
              {targetHistory.length === 0 ? (
                <p className="text-xs text-neutral-500">No target history revisions found.</p>
              ) : (
                <div className="border border-neutral-200 rounded-md overflow-x-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead>
                      <tr className="border-b border-neutral-200 bg-neutral-50 font-semibold text-neutral-600">
                        <th className="px-3 py-2">Rev #</th>
                        <th className="px-3 py-2 text-right">Target Qty</th>
                        <th className="px-3 py-2">Effective From</th>
                        <th className="px-3 py-2">Change Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-200">
                      {targetHistory.map((h) => (
                        <tr key={h.id}>
                          <td className="px-3 py-2 font-mono tabular-nums">
                            #{h.revision_no}
                            {h.revision_no === targetHistory[0]?.revision_no && (
                              <span className="ml-1.5 text-neutral-500">(Current)</span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums font-medium">
                            {formatNumber(h.target_quantity)}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-neutral-600 whitespace-nowrap">
                            {formatDisplayDateTime(
                              h.effective_from,
                              membership?.workspace.timezone
                            )}
                          </td>
                          <td className="px-3 py-2 text-neutral-700">
                            {h.change_reason || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-neutral-600 mb-2">
                Status Lifecycle Revisions (Immutable)
              </h3>
              {statusHistory.length === 0 ? (
                <p className="text-xs text-neutral-500">No status history revisions found.</p>
              ) : (
                <div className="border border-neutral-200 rounded-md overflow-x-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead>
                      <tr className="border-b border-neutral-200 bg-neutral-50 font-semibold text-neutral-600">
                        <th className="px-3 py-2">Rev #</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2">Effective From</th>
                        <th className="px-3 py-2">Change Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-200">
                      {statusHistory.map((h) => (
                        <tr key={h.id}>
                          <td className="px-3 py-2 font-mono tabular-nums">#{h.revision_no}</td>
                          <td className="px-3 py-2 capitalize font-medium text-neutral-900">
                            {h.assignment_status.replace('_', ' ')}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-neutral-600 whitespace-nowrap">
                            {formatDisplayDateTime(
                              h.effective_from,
                              membership?.workspace.timezone
                            )}
                          </td>
                          <td className="px-3 py-2 text-neutral-700">
                            {h.change_reason || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(archivingAssign)}
        onClose={() => setArchivingAssign(null)}
        onConfirm={handleConfirmArchive}
        title={`Archive assignment: ${archivingAssign?.title ?? ''}`}
        description="Soft-deleting preserves historical accountability for reporting periods prior to archival while removing the assignment from active queues."
        confirmLabel="Archive Assignment"
        destructive
        requireReason
        reasonLabel="Archive reason"
        busy={archivingBusy}
      />
    </div>
  );
}
