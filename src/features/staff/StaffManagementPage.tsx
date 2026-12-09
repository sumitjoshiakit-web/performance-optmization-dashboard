import type { FormEvent } from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Edit3, Plus, Search, Trash2 } from 'lucide-react';
import type { EmploymentStatus, StaffProfileRow } from '../../types/database';
import type { WorkspaceDimensions } from '../../types/domain';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { EmptyState, ErrorAlert, TableSkeleton } from '../../components/DataStates';
import { Modal } from '../../components/Modal';
import { useActiveMembership } from '../../hooks/useActiveMembership';
import {
  createUnlinkedStaffProfile,
  fetchStaffDirectory,
  softDeleteStaffProfile,
  updateStaffProfile,
} from '../../services/staffService';
import { fetchWorkspaceDimensions } from '../../services/workspaceService';
import { useToastStore } from '../../stores/toastStore';
import { parseAppError } from '../../utils/errors';
import {
  canUiAssignRole,
  canUiManageStaffMember,
  hasPermission,
} from '../../utils/permissions';
import { validateStaffProfileInput } from '../../utils/validation';

export function StaffManagementPage() {
  const { membership, userId, workspaceId } = useActiveMembership();
  const addToast = useToastStore((s) => s.addToast);

  const canManageStaff = hasPermission(membership?.permissions, 'can_manage_staff');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dimensions, setDimensions] = useState<WorkspaceDimensions | null>(null);
  const [staffList, setStaffList] = useState<StaffProfileRow[]>([]);

  const [searchQuery, setSearchQuery] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  // Create / Edit modal state
  const [modalMode, setModalMode] = useState<'create' | 'edit' | null>(null);
  const [editingStaff, setEditingStaff] = useState<StaffProfileRow | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [employeeCode, setEmployeeCode] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [roleDefinitionId, setRoleDefinitionId] = useState('');
  const [employmentStatus, setEmploymentStatus] = useState<EmploymentStatus>('active');
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  // Soft delete confirmation
  const [archivingStaff, setArchivingStaff] = useState<StaffProfileRow | null>(null);
  const [archivingBusy, setArchivingBusy] = useState(false);

  const loadData = useCallback(async () => {
    if (!userId || !workspaceId) return;
    setLoading(true);
    setError(null);
    try {
      const [dims, staff] = await Promise.all([
        fetchWorkspaceDimensions(userId, workspaceId),
        fetchStaffDirectory(workspaceId, false),
      ]);
      setDimensions(dims);
      setStaffList(staff);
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
  const roleMap = useMemo(
    () => new Map((dimensions?.roles ?? []).map((r) => [r.id, r])),
    [dimensions?.roles]
  );

  // Strict UI-mirror of app_core.can_assign_role_definition (DB trigger + RLS still authoritative)
  const assignableRoles = useMemo(() => {
    return (dimensions?.roles ?? []).filter((r) =>
      canUiAssignRole(membership?.permissions, r)
    );
  }, [dimensions?.roles, membership?.permissions]);

  const filteredStaff = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return staffList.filter((s) => {
      if (deptFilter && s.department_id !== deptFilter) return false;
      if (statusFilter && s.employment_status !== statusFilter) return false;
      if (q) {
        const hay = `${s.display_name} ${s.employee_code ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [staffList, deptFilter, statusFilter, searchQuery]);

  const openCreateModal = () => {
    setModalMode('create');
    setEditingStaff(null);
    setDisplayName('');
    setEmployeeCode('');
    setDepartmentId(dimensions?.departments[0]?.id ?? '');
    setRoleDefinitionId(assignableRoles[0]?.id ?? '');
    setEmploymentStatus('active');
    setFormErrors({});
  };

  const openEditModal = (staff: StaffProfileRow) => {
    setModalMode('edit');
    setEditingStaff(staff);
    setDisplayName(staff.display_name);
    setEmployeeCode(staff.employee_code ?? '');
    setDepartmentId(staff.department_id ?? '');
    setRoleDefinitionId(staff.role_definition_id);
    setEmploymentStatus(staff.employment_status);
    setFormErrors({});
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspaceId) return;

    const validation = validateStaffProfileInput({
      display_name: displayName,
      employee_code: employeeCode,
      department_id: departmentId,
      role_definition_id: roleDefinitionId,
      employment_status: employmentStatus,
    });
    setFormErrors(validation.errors);
    if (!validation.valid) return;

    setSaving(true);
    try {
      if (modalMode === 'create') {
        await createUnlinkedStaffProfile(workspaceId, {
          display_name: displayName,
          employee_code: employeeCode.trim() || null,
          department_id: departmentId,
          role_definition_id: roleDefinitionId,
          employment_status: employmentStatus,
        });
        addToast({
          variant: 'success',
          title: 'Unlinked staff profile created',
          description:
            'Profile is ready for trusted server-side account binding during onboarding.',
        });
      } else if (modalMode === 'edit' && editingStaff) {
        const res = await updateStaffProfile(workspaceId, editingStaff.id, editingStaff.version, {
          display_name: displayName.trim(),
          employee_code: employeeCode.trim() || null,
          department_id: departmentId,
          role_definition_id: roleDefinitionId,
          employment_status: employmentStatus,
        });
        if (res.status === 'conflict') {
          addToast({
            variant: 'warning',
            title: 'Staff profile changed on server',
            description: 'Reloading latest staff directory.',
          });
        } else {
          addToast({ variant: 'success', title: 'Staff profile updated' });
        }
      }
      setModalMode(null);
      setEditingStaff(null);
      await loadData();
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Unable to save staff profile',
        description: parseAppError(err).message,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmArchive = async (reason?: string) => {
    if (!archivingStaff || !workspaceId || !reason) return;
    setArchivingBusy(true);
    try {
      const res = await softDeleteStaffProfile(
        workspaceId,
        archivingStaff.id,
        archivingStaff.version,
        reason
      );
      if (res.status === 'conflict') {
        addToast({
          variant: 'warning',
          title: 'Staff profile changed before archiving',
          description: 'Reloading latest records.',
        });
      } else {
        addToast({ variant: 'success', title: 'Staff profile archived' });
      }
      setArchivingStaff(null);
      await loadData();
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Archive rejected',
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
            Staff Directory & Role Management
          </h1>
          <p className="text-sm text-neutral-600 mt-0.5">
            New staff profiles are created unlinked. Account identity binding is enforced
            server-side through trusted onboarding.
          </p>
        </div>

        {canManageStaff && (
          <button
            type="button"
            onClick={openCreateModal}
            disabled={loading || assignableRoles.length === 0}
            className="min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 disabled:opacity-50 inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            Add Unlinked Staff Profile
          </button>
        )}
      </div>

      {/* Filters */}
      <div className="bg-white border border-neutral-200 rounded-md p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="relative">
          <Search className="h-4 w-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by name or employee code..."
            aria-label="Search staff"
            className="w-full min-h-[44px] pl-9 pr-3 rounded-md border border-neutral-300 text-sm text-neutral-900"
          />
        </div>

        <select
          value={deptFilter}
          onChange={(e) => setDeptFilter(e.target.value)}
          aria-label="Filter by department"
          className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm text-neutral-900"
        >
          <option value="">All departments</option>
          {(dimensions?.departments ?? []).map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter by employment status"
          className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm text-neutral-900"
        >
          <option value="">All employment statuses</option>
          <option value="active">Active</option>
          <option value="on_leave">On Leave</option>
          <option value="inactive">Inactive</option>
        </select>
      </div>

      {error && <ErrorAlert message={error} onRetry={() => void loadData()} />}

      {loading ? (
        <TableSkeleton rows={5} columns={6} />
      ) : filteredStaff.length === 0 ? (
        <EmptyState
          title="No staff profiles match your filters"
          description="Adjust your search criteria or add a new unlinked staff profile for your workspace."
        />
      ) : (
        <div className="border border-neutral-200 bg-white rounded-md overflow-x-auto">
          <table className="w-full text-sm text-left border-collapse">
            <thead>
              <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600 uppercase tracking-wide">
                <th className="px-4 py-3">Staff Member</th>
                <th className="px-4 py-3">Department</th>
                <th className="px-4 py-3">Role Definition</th>
                <th className="px-4 py-3">Account Binding</th>
                <th className="px-4 py-3">Status</th>
                {canManageStaff && <th className="px-4 py-3 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {filteredStaff.map((staff) => {
                const dept = staff.department_id ? deptMap.get(staff.department_id) : null;
                const role = roleMap.get(staff.role_definition_id);
                const manageable = canUiManageStaffMember(
                  membership?.permissions,
                  userId,
                  staff,
                  role
                );

                return (
                  <tr key={staff.id} className="hover:bg-neutral-50">
                    <td className="px-4 py-3">
                      <p className="font-medium text-neutral-900">{staff.display_name}</p>
                      <p className="text-xs font-mono text-neutral-500">
                        {staff.employee_code || 'No employee code'}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-neutral-700">
                      {dept ? dept.name : 'Unassigned'}
                    </td>
                    <td className="px-4 py-3 text-neutral-900">
                      <span>{role?.display_name ?? 'Unknown role'}</span>
                      {role?.deleted_at && (
                        <span className="ml-1.5 text-xs text-amber-800">(Archived role)</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {staff.profile_id ? (
                        <span className="text-emerald-700 font-medium">
                          Bound (Immutable Identity)
                        </span>
                      ) : (
                        <span className="text-amber-800 font-medium">
                          Pending Server-Side Onboarding
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs capitalize text-neutral-700 whitespace-nowrap">
                      {staff.employment_status.replace('_', ' ')}
                    </td>
                    {canManageStaff && (
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        {manageable ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditModal(staff)}
                              className="min-h-[36px] px-2.5 rounded border border-neutral-300 bg-white text-xs font-medium text-neutral-800 hover:bg-neutral-50 inline-flex items-center gap-1"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => setArchivingStaff(staff)}
                              aria-label={`Archive ${staff.display_name}`}
                              className="min-h-[36px] min-w-[36px] rounded border border-neutral-300 bg-white text-red-700 hover:bg-red-50 inline-flex items-center justify-center"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs text-neutral-400">Protected</span>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Create / Edit Staff Modal */}
      <Modal
        open={modalMode !== null}
        onClose={() => setModalMode(null)}
        title={
          modalMode === 'create'
            ? 'Add Unlinked Staff Profile'
            : `Edit Staff Profile: ${editingStaff?.display_name ?? ''}`
        }
        description={
          modalMode === 'create'
            ? 'Creates a staff profile with profile_id = NULL. User account binding must be completed through a trusted server-side onboarding Edge Function.'
            : 'Bound account identities are immutable and cannot be transferred or cleared.'
        }
      >
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
          <div>
            <label
              htmlFor="staff-display-name"
              className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
            >
              Display Name <span className="text-red-700">*</span>
            </label>
            <input
              id="staff-display-name"
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm"
            />
            {formErrors.display_name && (
              <p className="mt-1 text-xs text-red-700">{formErrors.display_name}</p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="staff-emp-code"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Employee Code (Optional)
              </label>
              <input
                id="staff-emp-code"
                type="text"
                value={employeeCode}
                onChange={(e) => setEmployeeCode(e.target.value)}
                placeholder="e.g. ED-104"
                className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm font-mono"
              />
            </div>

            <div>
              <label
                htmlFor="staff-status"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Employment Status
              </label>
              <select
                id="staff-status"
                value={employmentStatus}
                onChange={(e) => setEmploymentStatus(e.target.value as EmploymentStatus)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm"
              >
                <option value="active">Active</option>
                <option value="on_leave">On Leave</option>
                <option value="inactive">Inactive</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="staff-dept"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Department <span className="text-red-700">*</span>
              </label>
              <select
                id="staff-dept"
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
                htmlFor="staff-role"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Role Definition <span className="text-red-700">*</span>
              </label>
              <select
                id="staff-role"
                value={roleDefinitionId}
                onChange={(e) => setRoleDefinitionId(e.target.value)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm"
              >
                <option value="">Select role</option>
                {assignableRoles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.display_name}
                  </option>
                ))}
              </select>
              {formErrors.role_definition_id && (
                <p className="mt-1 text-xs text-red-700">{formErrors.role_definition_id}</p>
              )}
            </div>
          </div>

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
                  ? 'Create Unlinked Profile'
                  : 'Save Changes'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(archivingStaff)}
        onClose={() => setArchivingStaff(null)}
        onConfirm={handleConfirmArchive}
        title={`Archive staff profile: ${archivingStaff?.display_name ?? ''}`}
        description="This soft-deletes the staff profile and sets status to inactive while preserving all historical assignments and performance logs."
        confirmLabel="Archive Staff Profile"
        destructive
        requireReason
        reasonLabel="Archive reason"
        busy={archivingBusy}
      />
    </div>
  );
}
