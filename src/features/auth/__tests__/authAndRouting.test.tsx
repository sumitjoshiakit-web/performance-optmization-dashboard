import type { Session } from '@supabase/supabase-js';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../../../app/router';
import { useAuthStore } from '../../../stores/authStore';
import { useOfflineStore } from '../../../stores/offlineStore';
import type { WorkspaceMembership } from '../../../types/domain';
import { EMPTY_PERMISSIONS } from '../../../utils/permissions';

vi.mock('../../../services/assignmentService', () => ({
  fetchCurrentAssignmentProgress: vi.fn().mockResolvedValue([]),
  fetchWorkAssignments: vi.fn().mockResolvedValue([]),
  updateOwnAssignmentStatus: vi.fn(),
  fetchAssignmentHistory: vi.fn().mockResolvedValue({ targetHistory: [], statusHistory: [] }),
  createWorkAssignment: vi.fn(),
  updateWorkAssignment: vi.fn(),
  softDeleteWorkAssignment: vi.fn(),
}));

vi.mock('../../../services/performanceService', () => ({
  fetchPerformanceLogs: vi.fn().mockResolvedValue([]),
  submitPerformanceLogCreate: vi.fn(),
  submitPerformanceLogUpdate: vi.fn(),
  softDeletePerformanceLog: vi.fn(),
}));

vi.mock('../../../services/workspaceService', () => ({
  fetchWorkspaceDimensions: vi.fn().mockResolvedValue({
    departments: [],
    categories: [],
    qualityOptions: [],
    roles: [],
    staff: [],
  }),
  fetchRecentAuditEvents: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../../services/reportService', () => ({
  fetchPerformanceReport: vi.fn().mockResolvedValue({
    workspace_id: 'ws-1',
    workspace_timezone: 'UTC',
    start_date: '2026-06-01',
    end_date: '2026-06-01',
    period_end_ts: '2026-06-01T23:59:59Z',
    in_period_assignments_count: 0,
    logged_assignments_count: 0,
    unlogged_assignments_count: 0,
    total_logs_count: 0,
    adhoc_logs_count: 0,
    assignment_target_total: 0,
    adhoc_target_total: 0,
    combined_target_total: null,
    total_completed_quantity: 0,
    completion_percentage: null,
    total_duration_minutes: null,
    duration_logged_count: 0,
    duration_missing_count: 0,
    exception_flagged_count: 0,
    quality_breakdown: [],
    assignments: [],
  }),
  fetchBlockerLogsForPeriod: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../../services/quarantineService', () => ({
  fetchQuarantinedSubmissions: vi.fn().mockResolvedValue([]),
  resolveQuarantinedSubmission: vi.fn(),
}));

const fakeSession = {
  access_token: 'token',
  refresh_token: 'refresh',
  token_type: 'bearer',
  expires_in: 3600,
  user: { id: 'user-1', email: 'staff@newsroom.test' },
} as unknown as Session;

function makeMembership(isSupervisor: boolean): WorkspaceMembership {
  return {
    workspace: {
      id: 'ws-1',
      name: 'Metro Daily Desk',
      slug: 'metro-daily',
      timezone: 'America/New_York',
      version: 1,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      deleted_at: null,
    },
    staffProfile: {
      id: 'sp-1',
      workspace_id: 'ws-1',
      profile_id: 'user-1',
      department_id: 'dept-1',
      role_definition_id: isSupervisor ? 'role-sup' : 'role-staff',
      employee_code: 'E-01',
      display_name: isSupervisor ? 'Sam Supervisor' : 'Alex Reporter',
      employment_status: 'active',
      version: 1,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      deleted_at: null,
    },
    roleDefinition: {
      id: isSupervisor ? 'role-sup' : 'role-staff',
      workspace_id: 'ws-1',
      role_key: isSupervisor ? 'floor_supervisor' : 'floor_staff',
      display_name: isSupervisor ? 'Floor Supervisor' : 'Floor Staff',
      permissions: isSupervisor
        ? {
            ...EMPTY_PERMISSIONS,
            can_view_workspace_logs: true,
            can_manage_workspace_logs: true,
            can_manage_assignments: true,
            can_resolve_quarantine: true,
            can_manage_staff: true,
            can_export_reports: true,
          }
        : EMPTY_PERMISSIONS,
      is_system_default: true,
      version: 1,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      deleted_at: null,
    },
    permissions: isSupervisor
      ? {
          ...EMPTY_PERMISSIONS,
          can_view_workspace_logs: true,
          can_manage_workspace_logs: true,
          can_manage_assignments: true,
          can_resolve_quarantine: true,
          can_manage_staff: true,
          can_export_reports: true,
        }
      : EMPTY_PERMISSIONS,
  };
}

describe('Authentication, protected routes, role-based navigation, and logout safety', () => {
  beforeEach(() => {
    useAuthStore.setState({
      initialized: true,
      loading: false,
      error: null,
      session: null,
      profile: null,
      memberships: [],
      activeWorkspaceId: null,
    });
    useOfflineStore.setState({
      isOnline: true,
      isSyncing: false,
      items: [],
      totalUserUnsyncedCount: 0,
    });
  });

  it('redirects unauthenticated users from protected routes to /login', () => {
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(screen.getByText('Staff Performance Management')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument();
  });

  it('blocks floor staff from supervisor routes and hides supervisor navigation links', async () => {
    const staffMembership = makeMembership(false);
    useAuthStore.setState({
      initialized: true,
      loading: false,
      session: fakeSession,
      profile: {
        id: 'user-1',
        email: 'staff@newsroom.test',
        full_name: 'Alex Reporter',
        default_workspace_id: 'ws-1',
        version: 1,
        created_at: '',
        updated_at: '',
      },
      memberships: [staffMembership],
      activeWorkspaceId: 'ws-1',
    });

    render(
      <MemoryRouter initialEntries={['/supervisor']}>
        <AppRoutes />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Access Restricted')).toBeInTheDocument();
    });
    expect(screen.queryByRole('link', { name: 'Supervisor Overview' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Staff Directory' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Staff Dashboard' })).toBeInTheDocument();
  });

  it('shows supervisor navigation and warns before logout when unsynced offline items exist', async () => {
    const supMembership = makeMembership(true);
    const signOutSpy = vi.fn().mockResolvedValue(undefined);
    useAuthStore.setState({
      initialized: true,
      loading: false,
      session: fakeSession,
      profile: {
        id: 'user-1',
        email: 'sup@newsroom.test',
        full_name: 'Sam Supervisor',
        default_workspace_id: 'ws-1',
        version: 1,
        created_at: '',
        updated_at: '',
      },
      memberships: [supMembership],
      activeWorkspaceId: 'ws-1',
      signOut: signOutSpy,
    });
    useOfflineStore.setState({
      totalUserUnsyncedCount: 2,
      refreshQueue: vi.fn().mockResolvedValue(undefined),
      syncNow: vi.fn().mockResolvedValue({
        processed: 0,
        committed: 0,
        deduplicated: 0,
        conflicts: 0,
        quarantined: 0,
        failed: 0,
        skipped: 0,
      }),
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/supervisor']}>
        <AppRoutes />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Supervisor Operations Overview')).toBeInTheDocument();
    });

    expect(screen.getByRole('link', { name: 'Staff Directory' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Work Assignments' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /sign out/i }));
    expect(screen.getByText('Unsynced offline items remain')).toBeInTheDocument();
    expect(signOutSpy).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /stay signed in/i }));
    expect(signOutSpy).not.toHaveBeenCalled();
  });
});
