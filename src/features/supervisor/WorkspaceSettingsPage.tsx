import type { FormEvent } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import type { WorkspaceDimensions } from '../../types/domain';
import { ErrorAlert, TableSkeleton } from '../../components/DataStates';
import { useActiveMembership } from '../../hooks/useActiveMembership';
import {
  createDepartment,
  createOperationCategory,
  createQualityOption,
  fetchWorkspaceDimensions,
  updateWorkspaceSettings,
} from '../../services/workspaceService';
import { useAuthStore } from '../../stores/authStore';
import { useToastStore } from '../../stores/toastStore';
import { parseAppError } from '../../utils/errors';

export function WorkspaceSettingsPage() {
  const { membership, userId, workspaceId } = useActiveMembership();
  const refreshContext = useAuthStore((s) => s.refreshContext);
  const addToast = useToastStore((s) => s.addToast);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dimensions, setDimensions] = useState<WorkspaceDimensions | null>(null);

  const [wsName, setWsName] = useState(membership?.workspace.name ?? '');
  const [wsTimezone, setWsTimezone] = useState(membership?.workspace.timezone ?? 'UTC');
  const [savingWs, setSavingWs] = useState(false);

  const [deptName, setDeptName] = useState('');
  const [deptCode, setDeptCode] = useState('');
  const [catName, setCatName] = useState('');
  const [catUnit, setCatUnit] = useState('');
  const [qualCode, setQualCode] = useState('');
  const [qualLabel, setQualLabel] = useState('');
  const [qualException, setQualException] = useState(false);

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
    setSavingWs(true);
    try {
      await updateWorkspaceSettings(workspaceId, membership.workspace.version, {
        name: wsName.trim(),
        timezone: wsTimezone.trim(),
      });
      await refreshContext();
      addToast({ variant: 'success', title: 'Workspace configuration updated' });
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
    if (!workspaceId || !deptName.trim() || !deptCode.trim()) return;
    try {
      await createDepartment(workspaceId, { name: deptName, code: deptCode });
      setDeptName('');
      setDeptCode('');
      addToast({ variant: 'success', title: 'Department created' });
      await loadDimensions();
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Unable to create department',
        description: parseAppError(err).message,
      });
    }
  };

  const handleAddCategory = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspaceId || !catName.trim() || !catUnit.trim()) return;
    try {
      await createOperationCategory(workspaceId, { name: catName, unit_label: catUnit });
      setCatName('');
      setCatUnit('');
      addToast({ variant: 'success', title: 'Operation category created' });
      await loadDimensions();
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Unable to create category',
        description: parseAppError(err).message,
      });
    }
  };

  const handleAddQuality = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspaceId || !qualCode.trim() || !qualLabel.trim()) return;
    try {
      await createQualityOption(workspaceId, {
        code: qualCode,
        label: qualLabel,
        is_exception_flag: qualException,
        sort_order: ((dimensions?.qualityOptions.length ?? 0) + 1) * 10,
      });
      setQualCode('');
      setQualLabel('');
      setQualException(false);
      addToast({ variant: 'success', title: 'Quality option created' });
      await loadDimensions();
    } catch (err) {
      addToast({
        variant: 'error',
        title: 'Unable to create quality option',
        description: parseAppError(err).message,
      });
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-neutral-900">
          Workspace Configuration
        </h1>
        <p className="text-sm text-neutral-600 mt-0.5">
          Manage workspace timezone, departments, operation categories, and configurable quality
          options. Requires <span className="font-mono">can_configure_workspace</span>.
        </p>
      </div>

      {error && <ErrorAlert message={error} onRetry={() => void loadDimensions()} />}

      {/* General Workspace Settings */}
      <section className="bg-white border border-neutral-200 rounded-md p-5">
        <h2 className="text-base font-semibold text-neutral-900 mb-4">General Settings</h2>
        <form
          onSubmit={(e) => void handleSaveWorkspace(e)}
          className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end"
        >
          <div>
            <label htmlFor="ws-name" className="block text-xs font-medium text-neutral-700 mb-1.5">
              Workspace Name
            </label>
            <input
              id="ws-name"
              type="text"
              value={wsName}
              onChange={(e) => setWsName(e.target.value)}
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
              onChange={(e) => setWsTimezone(e.target.value)}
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
      </section>

      {loading ? (
        <TableSkeleton rows={4} columns={3} />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Departments */}
          <section className="bg-white border border-neutral-200 rounded-md p-4 space-y-4">
            <h2 className="text-sm font-semibold text-neutral-900">Departments</h2>
            <form onSubmit={(e) => void handleAddDepartment(e)} className="space-y-2.5">
              <input
                type="text"
                placeholder="Department name"
                value={deptName}
                onChange={(e) => setDeptName(e.target.value)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="Code (e.g. DESK)"
                  value={deptCode}
                  onChange={(e) => setDeptCode(e.target.value)}
                  className="flex-1 min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm font-mono"
                />
                <button
                  type="submit"
                  className="min-h-[44px] px-3 rounded-md bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 inline-flex items-center gap-1"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </button>
              </div>
            </form>
            <ul className="divide-y divide-neutral-200 text-xs">
              {(dimensions?.departments ?? []).map((d) => (
                <li key={d.id} className="py-2 flex items-center justify-between">
                  <span className="font-medium text-neutral-900">{d.name}</span>
                  <span className="font-mono text-neutral-500">{d.code}</span>
                </li>
              ))}
            </ul>
          </section>

          {/* Operation Categories */}
          <section className="bg-white border border-neutral-200 rounded-md p-4 space-y-4">
            <h2 className="text-sm font-semibold text-neutral-900">Operation Categories</h2>
            <form onSubmit={(e) => void handleAddCategory(e)} className="space-y-2.5">
              <input
                type="text"
                placeholder="Category name (e.g. Articles Published)"
                value={catName}
                onChange={(e) => setCatName(e.target.value)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="Unit (e.g. articles)"
                  value={catUnit}
                  onChange={(e) => setCatUnit(e.target.value)}
                  className="flex-1 min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm"
                />
                <button
                  type="submit"
                  className="min-h-[44px] px-3 rounded-md bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 inline-flex items-center gap-1"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </button>
              </div>
            </form>
            <ul className="divide-y divide-neutral-200 text-xs">
              {(dimensions?.categories ?? []).map((c) => (
                <li key={c.id} className="py-2 flex items-center justify-between">
                  <span className="font-medium text-neutral-900">{c.name}</span>
                  <span className="font-mono text-neutral-500">{c.unit_label}</span>
                </li>
              ))}
            </ul>
          </section>

          {/* Configurable Quality Options */}
          <section className="bg-white border border-neutral-200 rounded-md p-4 space-y-4">
            <h2 className="text-sm font-semibold text-neutral-900">Quality Options</h2>
            <form onSubmit={(e) => void handleAddQuality(e)} className="space-y-2.5">
              <input
                type="text"
                placeholder="Label (e.g. Needs Fact-Check)"
                value={qualLabel}
                onChange={(e) => setQualLabel(e.target.value)}
                className="w-full min-h-[44px] rounded-md border border-neutral-300 px-3 text-sm"
              />
              <input
                type="text"
                placeholder="Code (e.g. needs_fact_check)"
                value={qualCode}
                onChange={(e) => setQualCode(e.target.value)}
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
                  className="min-h-[44px] px-3 rounded-md bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 inline-flex items-center gap-1"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </button>
              </div>
            </form>
            <ul className="divide-y divide-neutral-200 text-xs">
              {(dimensions?.qualityOptions ?? []).map((q) => (
                <li key={q.id} className="py-2 flex items-center justify-between">
                  <span className="font-medium text-neutral-900">{q.label}</span>
                  <span className="font-mono text-neutral-500">
                    {q.is_exception_flag ? 'Exception' : 'Standard'}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </div>
  );
}
