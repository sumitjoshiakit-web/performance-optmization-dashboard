import type { FormEvent } from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Edit3,
  Mail,
  Plus,
  Search,
  ShieldX,
  Trash2,
} from 'lucide-react';
import type {
  CreateInvitationResponse,
  EmploymentStatus,
  StaffInvitationRow,
  StaffProfileRow,
} from '../../types/database';
import type { WorkspaceDimensions } from '../../types/domain';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { EmptyState, ErrorAlert, TableSkeleton } from '../../components/DataStates';
import { Modal } from '../../components/Modal';
import { useActiveMembership } from '../../hooks/useActiveMembership';
import {
  createStaffInvitation,
  fetchWorkspaceInvitations,
  revokeStaffInvitation,
} from '../../services/invitationService';
import {
  createUnlinkedStaffProfile,
  fetchStaffDirectory,
  softDeleteStaffProfile,
  updateStaffProfile,
} from '../../services/staffService';
import { fetchWorkspaceDimensions } from '../../services/workspaceService';
import { useToastStore } from '../../stores/toastStore';
import { parseAppError } from '../../utils/errors';
import { logPerformanceOptimizationInteraction } from '../../utils/analytics';
import {
  canUiAssignRole,
  canUiManageStaffMember,
  hasPermission,
} from '../../utils/permissions';
import {
  validateInvitationEmail,
  validateStaffProfileInput,
} from '../../utils/validation';

function getEffectiveInvitationStatus(inv: StaffInvitationRow): string {
  if (inv.status === 'pending' && new Date(inv.expires_at).getTime() <= Date.now()) {
    return 'expired';
  }
  return inv.status;
}

export function StaffManagementPage() {
  const { membership, userId, workspaceId } = useActiveMembership();
  const addToast = useToastStore((s) => s.addToast);

  const canManageStaff = hasPermission(membership?.permissions, 'can_manage_staff');
  const canConfigureWorkspace = hasPermission(
    membership?.permissions,
    'can_configure_workspace'
  );
  const canViewInvitations = canManageStaff || canConfigureWorkspace;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dimensions, setDimensions] = useState<WorkspaceDimensions | null>(null);
  const [staffList, setStaffList] = useState<StaffProfileRow[]>([]);
  const [invitations, setInvitations] = useState<StaffInvitationRow[]>([]);
  const [invitationsError, setInvitationsError] = useState<string | null>(null);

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

  // Invite modal state
  const [invitingStaff, setInvitingStaff] = useState<StaffProfileRow | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteExpiryHours, setInviteExpiryHours] = useState('72');
  const [inviteEmailError, setInviteEmailError] = useState<string | null>(null);
  const [invitingBusy, setInvitingBusy] = useState(false);
  const [createdInvitation, setCreatedInvitation] = useState<CreateInvitationResponse | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  // Revoke invitation confirmation
  const [revokingInvitation, setRevokingInvitation] = useState<StaffInvitationRow | null>(null);
  const [revokingBusy, setRevokingBusy] = useState(false);

  const loadData = useCallback(async () => {
    if (!userId || !workspaceId) return;
    setLoading(true);
    setError(null);
    setInvitationsError(null);
    try {
      const [dims, staff] = await Promise.all([
        fetchWorkspaceDimensions(userId, workspaceId),
        fetchStaffDirectory(workspaceId, false),
      ]);
      setDimensions(dims);
      setStaffList(staff);

      if (canViewInvitations) {
        try {
          const invRows = await fetchWorkspaceInvitations(workspaceId);
          setInvitations(invRows);
        } catch (invErr) {
          setInvitations([]);
          setInvitationsError(parseAppError(invErr).message);
        }
      } else {
        setInvitations([]);
      }
    } catch (err) {
      setError(parseAppError(err).message);
    } finally {
      setLoading(false);
    }
  }, [userId, workspaceId, canViewInvitations]);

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
  const staffMap = useMemo(
    () => new Map(staffList.map((s) => [s.id, s])),
    [staffList]
  );

  // Pending unexpired invitation lookup by staff_profile_id
  const pendingInviteByStaff = useMemo(() => {
    const map = new Map<string, StaffInvitationRow>();
    for (const inv of invitations) {
      if (getEffectiveInvitationStatus(inv) === 'pending') {
        map.set(inv.staff_profile_id, inv);
      }
    }
    return map;
  }, [invitations]);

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

  const openInviteModal = (staff: StaffProfileRow) => {
    setInvitingStaff(staff);
    setInviteEmail(pendingInviteByStaff.get(staff.id)?.invited_email ?? '');
    setInviteExpiryHours('72');
    setInviteEmailError(null);
    setCreatedInvitation(null);
    setCopiedLink(false);
  };

  const closeInviteModal = () => {
    setInvitingStaff(null);
    setCreatedInvitation(null);
    setInviteEmailError(null);
    setCopiedLink(false);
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
        const res = await createUnlinkedStaffProfile(workspaceId, {
          display_name: displayName.trim(),
          employee_code: employeeCode.trim(),
          department_id: departmentId,
          role_definition_id: roleDefinitionId,
          employment_status: employmentStatus,
        });
        addToast({
          variant: 'success',
          title: 'Unlinked staff profile created',
          description:
            'Use the Invite action to issue a single-use, email-bound onboarding link.',
        });
        if (res.status !== 'conflict') {
          logPerformanceOptimizationInteraction();
        }
      } else if (modalMode === 'edit' && editingStaff) {
        const res = await updateStaffProfile(workspaceId, editingStaff.id, editingStaff.version, {
          display_name: displayName.trim(),
          employee_code: employeeCode.trim(),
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
          logPerformanceOptimizationInteraction();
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

  const handleSendInvitation = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspaceId || !invitingStaff) return;

    const emailErr = validateInvitationEmail(inviteEmail);
    setInviteEmailError(emailErr);
    if (emailErr) return;

    setInvitingBusy(true);
    try {
      const response = await createStaffInvitation({
        workspaceId,
        staffProfileId: invitingStaff.id,
        invitedEmail: inviteEmail,
        expiresInHours: Number(inviteExpiryHours) || 72,
      });
      setCreatedInvitation(response);
      addToast({
        variant: 'success',
        title: 'Staff invitation issued',
        description: `Single-use invitation created for ${response.invitation.invited_email}.`,
      });
      logPerformanceOptimizationInteraction();
      await loadData();
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Unable to issue invitation',
        description: parseAppError(err).message,
      });
    } finally {
      setInvitingBusy(false);
    }
  };

  const handleCopyAcceptUrl = async () => {
    if (!createdInvitation?.accept_url) return;
    try {
      await navigator.clipboard.writeText(createdInvitation.accept_url);
      setCopiedLink(true);
      addToast({ variant: 'success', title: 'Invitation link copied to clipboard' });
    } catch {
      addToast({
        variant: 'warning',
        title: 'Copy unavailable',
        description: 'Select and copy the invitation link manually from the field.',
      });
    }
  };

  const handleConfirmRevoke = async (reason?: string) => {
    if (!revokingInvitation || !workspaceId || !reason) return;
    setRevokingBusy(true);
    try {
      await revokeStaffInvitation({
        workspaceId,
        invitationId: revokingInvitation.id,
        reason,
      });
      addToast({
        variant: 'success',
        title: 'Invitation revoked',
        description: `Revoked pending invitation for ${revokingInvitation.invited_email}.`,
      });
      logPerformanceOptimizationInteraction();
      setRevokingInvitation(null);
      await loadData();
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Revocation rejected',
        description: parseAppError(err).message,
      });
    } finally {
      setRevokingBusy(false);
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
        logPerformanceOptimizationInteraction();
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
            Staff Directory & Onboarding
          </h1>
          <p className="text-sm text-neutral-600 mt-0.5">
            Create unlinked staff profiles and issue expiring, email-bound single-use invitations.
            Bound account identities are immutable.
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
                const pendingInvite = pendingInviteByStaff.get(staff.id);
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
                      <p className="text-xs font-mono text-neutral-500">{staff.employee_code}</p>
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
                      ) : pendingInvite ? (
                        <div>
                          <span className="text-neutral-900 font-medium">Invitation Sent</span>
                          <p className="text-neutral-500 font-mono mt-0.5">
                            {pendingInvite.invited_email}
                          </p>
                        </div>
                      ) : (
                        <span className="text-amber-800 font-medium">Unlinked — Ready to Invite</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs capitalize text-neutral-700 whitespace-nowrap">
                      {staff.employment_status.replace('_', ' ')}
                    </td>
                    {canManageStaff && (
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        {manageable ? (
                          <div className="inline-flex items-center gap-1.5">
                            {!staff.profile_id && (
                              <button
                                type="button"
                                onClick={() => openInviteModal(staff)}
                                className="min-h-[36px] px-2.5 rounded border border-neutral-900 bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 inline-flex items-center gap-1"
                              >
                                <Mail className="h-3.5 w-3.5" />
                                {pendingInvite ? 'Re-invite' : 'Invite'}
                              </button>
                            )}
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

      {/* Workspace Staff Invitations Ledger */}
      {canViewInvitations && !loading && (
        <section className="space-y-3">
          <div>
            <h2 className="text-base font-semibold text-neutral-900">
              Workspace Staff Invitations
            </h2>
            <p className="text-xs text-neutral-600 mt-0.5">
              Single-use, email-bound onboarding invitations. Plaintext tokens are never stored in
              PostgreSQL.
            </p>
          </div>

          {invitationsError ? (
            <ErrorAlert message={invitationsError} onRetry={() => void loadData()} />
          ) : invitations.length === 0 ? (
            <EmptyState
              title="No staff invitations issued yet"
              description="Create an unlinked staff profile above and click Invite to send a secure workspace invitation."
            />
          ) : (
            <div className="border border-neutral-200 bg-white rounded-md overflow-x-auto">
              <table className="w-full text-sm text-left border-collapse">
                <thead>
                  <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600 uppercase tracking-wide">
                    <th className="px-4 py-3">Invited Email</th>
                    <th className="px-4 py-3">Staff Profile</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Expiry / Resolution</th>
                    {canManageStaff && <th className="px-4 py-3 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200">
                  {invitations.map((inv) => {
                    const targetStaff = staffMap.get(inv.staff_profile_id);
                    const targetRole = targetStaff
                      ? roleMap.get(targetStaff.role_definition_id)
                      : undefined;
                    const effectiveStatus = getEffectiveInvitationStatus(inv);
                    const canRevoke =
                      canManageStaff &&
                      effectiveStatus === 'pending' &&
                      (!targetStaff ||
                        canUiManageStaffMember(
                          membership?.permissions,
                          userId,
                          targetStaff,
                          targetRole
                        ));

                    return (
                      <tr key={inv.id} className="hover:bg-neutral-50">
                        <td className="px-4 py-3 font-mono text-xs text-neutral-900">
                          {inv.invited_email}
                        </td>
                        <td className="px-4 py-3 text-xs text-neutral-800">
                          {targetStaff ? (
                            <>
                              <span className="font-medium text-neutral-900">
                                {targetStaff.display_name}
                              </span>{' '}
                              <span className="font-mono text-neutral-500">
                                ({targetStaff.employee_code})
                              </span>
                            </>
                          ) : (
                            <span className="text-neutral-500">Archived or external record</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs font-medium capitalize">
                          <span
                            className={
                              effectiveStatus === 'accepted'
                                ? 'text-emerald-700'
                                : effectiveStatus === 'pending'
                                  ? 'text-neutral-900'
                                  : effectiveStatus === 'revoked'
                                    ? 'text-red-700'
                                    : 'text-amber-800'
                            }
                          >
                            {effectiveStatus}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-xs text-neutral-600">
                          {effectiveStatus === 'accepted' && inv.accepted_at ? (
                            <span>Accepted {new Date(inv.accepted_at).toLocaleString()}</span>
                          ) : effectiveStatus === 'revoked' ? (
                            <div>
                              <span>
                                Revoked{' '}
                                {inv.revoked_at
                                  ? new Date(inv.revoked_at).toLocaleString()
                                  : ''}
                              </span>
                              {inv.revoke_reason && (
                                <p className="text-neutral-500 mt-0.5">
                                  Reason: {inv.revoke_reason}
                                </p>
                              )}
                            </div>
                          ) : (
                            <span>Expires {new Date(inv.expires_at).toLocaleString()}</span>
                          )}
                        </td>
                        {canManageStaff && (
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            {canRevoke ? (
                              <button
                                type="button"
                                onClick={() => setRevokingInvitation(inv)}
                                className="min-h-[36px] px-2.5 rounded border border-red-300 bg-white text-xs font-medium text-red-700 hover:bg-red-50 inline-flex items-center gap-1"
                              >
                                <ShieldX className="h-3.5 w-3.5" />
                                Revoke
                              </button>
                            ) : (
                              <span className="text-xs text-neutral-400">—</span>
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
        </section>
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
            ? 'Creates a staff profile with profile_id = NULL. Use the Invite action afterward to securely bind the user account.'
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
                Employee Code <span className="text-red-700">*</span>
              </label>
              <input
                id="staff-emp-code"
                type="text"
                value={employeeCode}
                onChange={(e) => setEmployeeCode(e.target.value)}
                placeholder="e.g. ED-104"
                className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm font-mono"
              />
              {formErrors.employee_code && (
                <p className="mt-1 text-xs text-red-700">{formErrors.employee_code}</p>
              )}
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

      {/* Invite Staff Member Modal */}
      <Modal
        open={Boolean(invitingStaff)}
        onClose={closeInviteModal}
        title={`Invite Staff Member: ${invitingStaff?.display_name ?? ''}`}
        description="Generates a single-use, email-bound invitation verified server-side. Issuing a new invitation automatically revokes any previous pending invitation for this profile."
      >
        {!createdInvitation ? (
          <form onSubmit={(e) => void handleSendInvitation(e)} className="space-y-4" noValidate>
            <div>
              <label
                htmlFor="invite-email"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Corporate Email Address <span className="text-red-700">*</span>
              </label>
              <input
                id="invite-email"
                type="email"
                value={inviteEmail}
                onChange={(e) => {
                  setInviteEmail(e.target.value);
                  setInviteEmailError(null);
                }}
                placeholder="reporter@newsroom.example"
                className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm"
              />
              {inviteEmailError && (
                <p className="mt-1 text-xs text-red-700">{inviteEmailError}</p>
              )}
            </div>

            <div>
              <label
                htmlFor="invite-expiry"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Invitation Validity Window
              </label>
              <select
                id="invite-expiry"
                value={inviteExpiryHours}
                onChange={(e) => setInviteExpiryHours(e.target.value)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 text-sm"
              >
                <option value="24">24 hours</option>
                <option value="48">48 hours</option>
                <option value="72">72 hours (Recommended)</option>
                <option value="168">7 days (Maximum)</option>
              </select>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={closeInviteModal}
                className="min-h-[44px] px-4 rounded-md border border-neutral-300 bg-white text-sm font-medium text-neutral-800 hover:bg-neutral-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={invitingBusy}
                className="min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 disabled:opacity-50 inline-flex items-center gap-2"
              >
                <Mail className="h-4 w-4" />
                {invitingBusy ? 'Issuing Invitation...' : 'Create Invitation'}
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-4">
            <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-950 space-y-1">
              <p className="font-semibold">Single-use invitation generated</p>
              <p>
                Bound email: <span className="font-mono">{createdInvitation.invitation.invited_email}</span>
              </p>
              <p>
                {createdInvitation.email_delivery === 'auth_invite_sent'
                  ? 'A Supabase Auth onboarding email was also sent to this address. You can also share the link below directly.'
                  : createdInvitation.email_delivery === 'existing_account_use_link'
                    ? 'An existing Supabase Auth account was detected for this email. Share the single-use acceptance link below so they can sign in and bind this workspace.'
                    : 'Share the single-use acceptance link below securely with the invited staff member.'}
              </p>
            </div>

            <div>
              <label
                htmlFor="generated-invite-url"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                One-Time Acceptance Link
              </label>
              <div className="flex gap-2">
                <input
                  id="generated-invite-url"
                  type="text"
                  readOnly
                  value={createdInvitation.accept_url}
                  className="flex-1 min-h-[44px] rounded-md border border-neutral-300 bg-neutral-50 px-3 text-xs font-mono text-neutral-900"
                />
                <button
                  type="button"
                  onClick={() => void handleCopyAcceptUrl()}
                  className="min-h-[44px] px-3.5 rounded-md border border-neutral-300 bg-white text-xs font-medium text-neutral-900 hover:bg-neutral-50 inline-flex items-center gap-1.5 shrink-0"
                >
                  {copiedLink ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedLink ? 'Copied' : 'Copy'}
                </button>
              </div>
              <p className="mt-1.5 text-xs text-neutral-500">
                Save or deliver this link now. For security, only its SHA-256 hash is stored and the
                raw token cannot be displayed again.
              </p>
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={closeInviteModal}
                className="min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(revokingInvitation)}
        onClose={() => setRevokingInvitation(null)}
        onConfirm={handleConfirmRevoke}
        title={`Revoke invitation for ${revokingInvitation?.invited_email ?? ''}`}
        description="The single-use invitation token will be invalidated immediately and recorded in the immutable audit log."
        confirmLabel="Revoke Invitation"
        destructive
        requireReason
        reasonLabel="Revocation reason"
        busy={revokingBusy}
      />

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
