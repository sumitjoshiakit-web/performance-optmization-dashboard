import type { FormEvent } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { Plus, Shield } from 'lucide-react';
import type { PermissionKey, RolePermissions } from '../../types/database';
import type { WorkspaceDimensions } from '../../types/domain';
import { EmptyState, ErrorAlert, TableSkeleton } from '../../components/DataStates';
import { Modal } from '../../components/Modal';
import { useActiveMembership } from '../../hooks/useActiveMembership';
import {
  createCustomRole,
  createDepartment,
  createOperationCategory,
  createQualityOption,
  fetchWorkspaceDimensions,
  updateWorkspaceSettings,
} from '../../services/workspaceService';
import { useAuthStore } from '../../stores/authStore';
import { useToastStore } from '../../stores/toastStore';
import { logPerformanceOptimizationInteraction } from '../../utils/analytics';
import { parseAppError } from '../../utils/errors';

const PERMISSION_LABELS: { key: PermissionKey; label: string }[] = [
  { key: 'can_view_workspace_logs', label: 'View Workspace Logs' },
  { key: 'can_manage_workspace_logs', label: 'Manage / Edit Historical Logs' },
  { key: 'can_manage_assignments', label: 'Manage Assignments' },
  { key: 'can_resolve_quarantine', label: 'Resolve Quarantined Submissions' },
  { key: 'can_manage_staff', label: 'Manage Staff & Invitations' },
  { key: 'can_configure_workspace', label: 'Configure Workspace Settings' },
  { key: 'can_export_reports', label: 'Export Reports (CSV)' },
];

const EMPTY_PERMISSIONS: RolePermissions = {
  can_view_workspace_logs: false,
  can_manage_workspace_logs: false,
  can_manage_assignments: false,
  can_resolve_quarantine: false,
  can_manage_staff: false,
  can_configure_workspace: false,
  can_export_reports: false,
};

function isValidIanaTimezone(tz: string): boolean {
  const trimmed = tz.trim();
  if (!trimmed) return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

export function WorkspaceSettingsPage() {
  const { membership, userId, workspaceId } = useActiveMembership();
  const refreshContext = useAuthStore((s) => s.refreshContext);
  const addToast = useToastStore((s) => s.addToast);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dimensions, setDimensions] = useState<WorkspaceDimensions | null>(null);

  const [wsName, setWsName] = useState(membership?.workspace.name ?? '');
  const [wsTimezone, setWsTimezone] = useState(membership?.workspace.timezone ?? 'UTC');
  const [wsError, setWsError] = useState<string | null>(null);
  const [savingWs, setSavingWs] = useState(false);

  const [deptName, setDeptName] = useState('');
  const [deptCode, setDeptCode] = useState('');
  const [deptError, setDeptError] = useState<string | null>(null);
  const [savingDept, setSavingDept] = useState(false);

  const [catName, setCatName] = useState('');
  const [catUnit, setCatUnit] = useState('');
  const [catError, setCatError] = useState<string | null>(null);
  const [savingCat, setSavingCat] = useState(false);

  const [qualCode, setQualCode] = useState('');
  const [qualLabel, setQualLabel] = useState('');
  const [qualException, setQualException] = useState(false);
  const [qualError, setQualError] = useState<string | null>(null);
  const [savingQual, setSavingQual] = useState(false);

  // Custom role creation modal
  const [roleModalOpen, setRoleModalOpen] = useState(false);
  const [roleDisplayName, setRoleDisplayName] = useState('');
  const [roleKey, setRoleKey] = useState('');
  const [rolePermissions, setRolePermissions] = useState<RolePermissions>(EMPTY_PERMISSIONS);
  const [roleError, setRoleError] = useState<string | null>(null);
  const [savingRole, setSavingRole] = useState(false);

  useEffect(() => {
    setWsName(membership?.workspace.name ?? '');
    setWsTimezone(membership?.workspace.timezone ?? 'UTC');
  }, [membership?.workspace.name, membership?.workspace.timezone]);

  const loadDimensions = useCallback(async () => {
    if (!userId || !workspaceId) return;
    setLoading(true);
    setError(null);
    try {
      const dims = await fetchWorkspaceDimensions(userId, workspaceId);
      setDimensions(dims);
    } catch (err) {
      setError(parseAppError(err).message);
    } finally {
      setLoading(false);
    }
  }, [userId, workspaceId]);

  useEffect(() => {
    void loadDimensions();
  }, [loadDimensions]);

  const handleSaveWorkspace = async (e: FormEvent) => {
    e.preventDefault();
    if (!membership || !workspaceId) return;
    setWsError(null);

    if (wsName.trim().length < 2 || wsName.trim().length > 120) {
      setWsError('Workspace name must be between 2 and 120 characters.');
      return;
    }
    if (!isValidIanaTimezone(wsTimezone)) {
      setWsError('Enter a valid IANA timezone identifier (for example, UTC or America/New_York).');
      return;
    }

    setSavingWs(true);
    try {
      const res = await updateWorkspaceSettings(workspaceId, membership.workspace.version, {
        name: wsName.trim(),
        timezone: wsTimezone.trim(),
      });
      await refreshContext();
      addToast({ variant: 'success', title: 'Workspace configuration updated' });
      if (res.status !== 'conflict') {
        logPerformanceOptimizationInteraction();
      }
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Unable to update workspace',
        description: parseAppError(err).message,
      });
    } finally {
      setSavingWs(false);
    }
  };

  const handleAddDepartment = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspaceId) return;
    setDeptError(null);
    if (deptName.trim().length < 2 || deptCode.trim().length < 1) {
      setDeptError('Enter both a department name (min 2 chars) and code.');
      return;
    }
    setSavingDept(true);
    try {
      const res = await createDepartment(workspaceId, { name: deptName, code: deptCode });
      setDeptName('');
      setDeptCode('');
      addToast({ variant: 'success', title: 'Department created' });
      if (res.status !== 'conflict') {
        logPerformanceOptimizationInteraction();
      }
      await loadDimensions();
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Unable to create department',
        description: parseAppError(err).message,
      });
    } finally {
      setSavingDept(false);
    }
  };

  const handleAddCategory = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspaceId) return;
    setCatError(null);
    if (catName.trim().length < 2 || catUnit.trim().length < 1) {
      setCatError('Enter both a category name (min 2 chars) and unit label.');
      return;
    }
    setSavingCat(true);
    try {
      const res = await createOperationCategory(workspaceId, { name: catName, unit_label: catUnit });
      setCatName('');
      setCatUnit('');
      addToast({ variant: 'success', title: 'Operation category created' });
      if (res.status !== 'conflict') {
        logPerformanceOptimizationInteraction();
      }
      await loadDimensions();
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Unable to create category',
        description: parseAppError(err).message,
      });
    } finally {
      setSavingCat(false);
    }
  };

  const handleAddQuality = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspaceId) return;
    setQualError(null);
    if (qualLabel.trim().length < 2 || qualCode.trim().length < 2) {
      setQualError('Enter both a quality label and code (min 2 chars each).');
      return;
    }
    setSavingQual(true);
    try {
      const res = await createQualityOption(workspaceId, {
        code: qualCode,
        label: qualLabel,
        is_exception_flag: qualException,
        sort_order: ((dimensions?.qualityOptions.length ?? 0) + 1) * 10,
      });
      setQualCode('');
      setQualLabel('');
      setQualException(false);
      addToast({ variant: 'success', title: 'Quality option created' });
      if (res.status !== 'conflict') {
        logPerformanceOptimizationInteraction();
      }
      await loadDimensions();
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Unable to create quality option',
        description: parseAppError(err).message,
      });
    } finally {
      setSavingQual(false);
    }
  };

  const handleCreateCustomRole = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspaceId) return;
    setRoleError(null);

    const normalizedKey = roleKey.trim().toLowerCase().replace(/\s+/g, '_');
    if (roleDisplayName.trim().length < 2) {
      setRoleError('Role display name must be at least 2 characters.');
      return;
    }
    if (!/^[a-z0-9_]{2,50}$/.test(normalizedKey)) {
      setRoleError('Role key must be 2–50 lowercase letters, numbers, or underscores.');
      return;
    }

    setSavingRole(true);
    try {
      const res = await createCustomRole(workspaceId, {
        role_key: normalizedKey,
        display_name: roleDisplayName.trim(),
        permissions: rolePermissions,
      });
      setRoleModalOpen(false);
      setRoleDisplayName('');
      setRoleKey('');
      setRolePermissions(EMPTY_PERMISSIONS);
      addToast({ variant: 'success', title: 'Custom role definition created' });
      if (res.status !== 'conflict') {
        logPerformanceOptimizationInteraction();
      }
      await loadDimensions();
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Unable to create role definition',
        description: parseAppError(err).message,
      });
    } finally {
      setSavingRole(false);
    }
  };

  const activeRoles = (dimensions?.roles ?? []).filter((r) => !r.deleted_at);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-neutral-900">
          Workspace Configuration
        </h1>
        <p className="text-sm text-neutral-600 mt-0.5">
          Manage workspace timezone, departments, operation categories, quality options, and role
          definitions. Requires <span className="font-mono">can_configure_workspace</span>.
        </p>
      </div>

      {error && <ErrorAlert message={error} onRetry={() => void loadDimensions()} />}

      {/* General Workspace Settings */}
      <section className="bg-white border border-neutral-200 rounded-md p-5 space-y-3">
        <h2 className="text-base font-semibold text-neutral-900">General Settings</h2>
        <form
          onSubmit={(e) => void handleSaveWorkspace(e)}
          className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end"
          noValidate
        >
          <div>
            <label htmlFor="ws-name" className="block text-xs font-medium text-neutral-700 mb-1.5">
              Workspace Name
            </label>
            <input
              id="ws-name"
              type="text"
              value={wsName}
              onChange={(e) => {
                setWsName(e.target.value);
                setWsError(null);
              }}
              className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm"
            />
          </div>
          <div>
            <label
              htmlFor="ws-tz"
              className="block text-xs font-medium text-neutral-700 mb-1.5"
            >
              IANA Timezone
            </label>
            <input
              id="ws-tz"
              type="text"
              value={wsTimezone}
              onChange={(e) => {
                setWsTimezone(e.target.value);
                setWsError(null);
              }}
              placeholder="e.g. America/New_York"
              className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm font-mono"
            />
          </div>
          <button
            type="submit"
            disabled={savingWs}
            className="min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 disabled:opacity-50"
          >
            {savingWs ? 'Saving...' : 'Save Workspace Settings'}
          </button>
        </form>
        {wsError && <p className="text-xs text-red-700">{wsError}</p>}
      </section>

      {loading ? (
        <TableSkeleton rows={4} columns={3} />
      ) : (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Departments */}
            <section className="bg-white border border-neutral-200 rounded-md p-4 space-y-4">
              <h2 className="text-sm font-semibold text-neutral-900">Departments</h2>
              <form
                onSubmit={(e) => void handleAddDepartment(e)}
                className="space-y-2.5"
                noValidate
              >
                <input
                  type="text"
                  aria-label="Department name"
                  placeholder="Department name"
                  value={deptName}
                  onChange={(e) => {
                    setDeptName(e.target.value);
                    setDeptError(null);
                  }}
                  className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm"
                />
                <div className="flex gap-2">
                  <input
                    type="text"
                    aria-label="Department code"
                    placeholder="Code (e.g. DESK)"
                    value={deptCode}
                    onChange={(e) => {
                      setDeptCode(e.target.value);
                      setDeptError(null);
                    }}
                    className="flex-1 min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm font-mono"
                  />
                  <button
                    type="submit"
                    disabled={savingDept}
                    className="min-h-[44px] px-3 rounded-md bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 disabled:opacity-50 inline-flex items-center gap-1"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {savingDept ? 'Adding...' : 'Add'}
                  </button>
                </div>
                {deptError && <p className="text-xs text-red-700">{deptError}</p>}
              </form>
              {(dimensions?.departments ?? []).length === 0 ? (
                <p className="text-xs text-neutral-500">No departments configured yet.</p>
              ) : (
                <ul className="divide-y divide-neutral-200 text-xs">
                  {(dimensions?.departments ?? []).map((d) => (
                    <li key={d.id} className="py-2 flex items-center justify-between gap-2">
                      <span className="font-medium text-neutral-900">{d.name}</span>
                      <span className="font-mono text-neutral-500">{d.code}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Operation Categories */}
            <section className="bg-white border border-neutral-200 rounded-md p-4 space-y-4">
              <h2 className="text-sm font-semibold text-neutral-900">Operation Categories</h2>
              <form
                onSubmit={(e) => void handleAddCategory(e)}
                className="space-y-2.5"
                noValidate
              >
                <input
                  type="text"
                  aria-label="Category name"
                  placeholder="Category name (e.g. Articles Published)"
                  value={catName}
                  onChange={(e) => {
                    setCatName(e.target.value);
                    setCatError(null);
                  }}
                  className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm"
                />
                <div className="flex gap-2">
                  <input
                    type="text"
                    aria-label="Unit label"
                    placeholder="Unit (e.g. articles)"
                    value={catUnit}
                    onChange={(e) => {
                      setCatUnit(e.target.value);
                      setCatError(null);
                    }}
                    className="flex-1 min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm"
                  />
                  <button
                    type="submit"
                    disabled={savingCat}
                    className="min-h-[44px] px-3 rounded-md bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 disabled:opacity-50 inline-flex items-center gap-1"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {savingCat ? 'Adding...' : 'Add'}
                  </button>
                </div>
                {catError && <p className="text-xs text-red-700">{catError}</p>}
              </form>
              {(dimensions?.categories ?? []).length === 0 ? (
                <p className="text-xs text-neutral-500">No operation categories configured yet.</p>
              ) : (
                <ul className="divide-y divide-neutral-200 text-xs">
                  {(dimensions?.categories ?? []).map((c) => (
                    <li key={c.id} className="py-2 flex items-center justify-between gap-2">
                      <span className="font-medium text-neutral-900">{c.name}</span>
                      <span className="font-mono text-neutral-500">{c.unit_label}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Configurable Quality Options */}
            <section className="bg-white border border-neutral-200 rounded-md p-4 space-y-4">
              <h2 className="text-sm font-semibold text-neutral-900">Quality Options</h2>
              <form
                onSubmit={(e) => void handleAddQuality(e)}
                className="space-y-2.5"
                noValidate
              >
                <input
                  type="text"
                  aria-label="Quality option label"
                  placeholder="Label (e.g. Needs Fact-Check)"
                  value={qualLabel}
                  onChange={(e) => {
                    setQualLabel(e.target.value);
                    setQualError(null);
                  }}
                  className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm"
                />
                <input
                  type="text"
                  aria-label="Quality option code"
                  placeholder="Code (e.g. needs_fact_check)"
                  value={qualCode}
                  onChange={(e) => {
                    setQualCode(e.target.value);
                    setQualError(null);
                  }}
                  className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm font-mono"
                />
                <div className="flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs text-neutral-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={qualException}
                      onChange={(e) => setQualException(e.target.checked)}
                      className="h-4 w-4 accent-neutral-900"
                    />
                    Exception flag
                  </label>
                  <button
                    type="submit"
                    disabled={savingQual}
                    className="min-h-[44px] px-3 rounded-md bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 disabled:opacity-50 inline-flex items-center gap-1"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {savingQual ? 'Adding...' : 'Add'}
                  </button>
                </div>
                {qualError && <p className="text-xs text-red-700">{qualError}</p>}
              </form>
              {(dimensions?.qualityOptions ?? []).length === 0 ? (
                <p className="text-xs text-neutral-500">No quality options configured yet.</p>
              ) : (
                <ul className="divide-y divide-neutral-200 text-xs">
                  {(dimensions?.qualityOptions ?? []).map((q) => (
                    <li key={q.id} className="py-2 flex items-center justify-between gap-2">
                      <span className="font-medium text-neutral-900">{q.label}</span>
                      <span className="font-mono text-neutral-500">
                        {q.is_exception_flag ? 'Exception' : 'Standard'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          {/* Role Definitions */}
          <section className="space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-neutral-900">
                  Workspace Role Definitions
                </h2>
                <p className="text-xs text-neutral-600 mt-0.5">
                  Fine-grained JSONB permissions enforced by PostgreSQL RLS and server-side RPCs.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setRoleDisplayName('');
                  setRoleKey('');
                  setRolePermissions(EMPTY_PERMISSIONS);
                  setRoleError(null);
                  setRoleModalOpen(true);
                }}
                className="min-h-[44px] px-3.5 rounded-md border border-neutral-300 bg-white text-xs font-medium text-neutral-900 hover:bg-neutral-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Shield className="h-3.5 w-3.5" />
                Create Custom Role
              </button>
            </div>

            {activeRoles.length === 0 ? (
              <EmptyState
                title="No role definitions found"
                description="Create a custom role definition for your workspace staff."
              />
            ) : (
              <div className="border border-neutral-200 bg-white rounded-md overflow-x-auto">
                <table className="w-full text-sm text-left border-collapse">
                  <thead>
                    <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600 uppercase tracking-wide">
                      <th className="px-4 py-3">Role</th>
                      <th className="px-4 py-3">Type</th>
                      <th className="px-4 py-3">Enabled Capabilities</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-200">
                    {activeRoles.map((role) => {
                      const enabledLabels = PERMISSION_LABELS.filter(
                        (p) => role.permissions?.[p.key] === true
                      ).map((p) => p.label);

                      return (
                        <tr key={role.id} className="hover:bg-neutral-50">
                          <td className="px-4 py-3">
                            <p className="font-medium text-neutral-900">{role.display_name}</p>
                            <p className="text-xs font-mono text-neutral-500">{role.role_key}</p>
                          </td>
                          <td className="px-4 py-3 text-xs text-neutral-600 whitespace-nowrap">
                            {role.is_system_default ? 'System Default' : 'Custom Role'}
                          </td>
                          <td className="px-4 py-3 text-xs text-neutral-700">
                            {enabledLabels.length > 0
                              ? enabledLabels.join(' · ')
                              : 'Standard Floor Staff (own assignments & logs)'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      <Modal
        open={roleModalOpen}
        onClose={() => setRoleModalOpen(false)}
        title="Create Custom Role Definition"
        description="Define a workspace-scoped role with specific operational permissions."
      >
        <form onSubmit={(e) => void handleCreateCustomRole(e)} className="space-y-4" noValidate>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="custom-role-name"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Display Name <span className="text-red-700">*</span>
              </label>
              <input
                id="custom-role-name"
                type="text"
                value={roleDisplayName}
                onChange={(e) => {
                  setRoleDisplayName(e.target.value);
                  setRoleError(null);
                }}
                placeholder="e.g. Copy Desk Lead"
                className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm"
              />
            </div>

            <div>
              <label
                htmlFor="custom-role-key"
                className="block text-xs font-medium text-neutral-700 uppercase tracking-wide mb-1.5"
              >
                Role Key <span className="text-red-700">*</span>
              </label>
              <input
                id="custom-role-key"
                type="text"
                value={roleKey}
                onChange={(e) => {
                  setRoleKey(e.target.value);
                  setRoleError(null);
                }}
                placeholder="e.g. copy_desk_lead"
                className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm font-mono"
              />
            </div>
          </div>

          <fieldset className="space-y-2 border border-neutral-200 rounded-md p-3.5">
            <legend className="text-xs font-semibold text-neutral-700 px-1">Permissions</legend>
            {PERMISSION_LABELS.map((perm) => (
              <label
                key={perm.key}
                className="flex items-center gap-2.5 text-sm text-neutral-800 cursor-pointer py-1"
              >
                <input
                  type="checkbox"
                  checked={rolePermissions[perm.key]}
                  onChange={(e) =>
                    setRolePermissions((prev) => ({ ...prev, [perm.key]: e.target.checked }))
                  }
                  className="h-4 w-4 accent-neutral-900"
                />
                <span>{perm.label}</span>
              </label>
            ))}
          </fieldset>

          {roleError && <p className="text-xs text-red-700">{roleError}</p>}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setRoleModalOpen(false)}
              className="min-h-[44px] px-4 rounded-md border border-neutral-300 bg-white text-sm font-medium text-neutral-800 hover:bg-neutral-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingRole}
              className="min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 disabled:opacity-50"
            >
              {savingRole ? 'Creating...' : 'Create Role'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
