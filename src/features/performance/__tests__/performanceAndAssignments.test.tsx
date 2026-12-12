import type { Session } from '@supabase/supabase-js';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AssignmentsPage } from '../../assignments/AssignmentsPage';
import { PerformanceLoggingPage } from '../PerformanceLoggingPage';
import { useAuthStore } from '../../../stores/authStore';
import { useOfflineStore } from '../../../stores/offlineStore';
import { EMPTY_PERMISSIONS } from '../../../utils/permissions';

const submitCreateMock = vi.fn();
const fetchHistoryMock = vi.fn();

vi.mock('../../../services/workspaceService', () => ({
  fetchWorkspaceDimensions: vi.fn().mockResolvedValue({
    departments: [
      {
        id: 'dept-1',
        workspace_id: 'ws-1',
        name: 'Breaking News',
        code: 'BRK',
        is_active: true,
        version: 1,
        created_at: '',
        updated_at: '',
        deleted_at: null,
      },
    ],
    categories: [
      {
        id: 'cat-1',
        workspace_id: 'ws-1',
        name: 'Articles Published',
        unit_label: 'articles',
        is_active: true,
        version: 1,
        created_at: '',
        updated_at: '',
        deleted_at: null,
      },
    ],
    qualityOptions: [
      {
        id: 'qual-1',
        workspace_id: 'ws-1',
        code: 'standard',
        label: 'Standard',
        is_exception_flag: false,
        sort_order: 10,
        is_active: true,
        version: 1,
        created_at: '',
        updated_at: '',
        deleted_at: null,
      },
    ],
    roles: [],
    staff: [
      {
        id: 'sp-1',
        workspace_id: 'ws-1',
        profile_id: 'user-1',
        department_id: 'dept-1',
        role_definition_id: 'role-sup',
        employee_code: 'E-01',
        display_name: 'Alex Reporter',
        employment_status: 'active',
        version: 1,
        created_at: '',
        updated_at: '',
        deleted_at: null,
      },
    ],
  }),
}));

vi.mock('../../../services/assignmentService', () => ({
  fetchWorkAssignments: vi.fn().mockResolvedValue([
    {
      id: 'assign-1',
      workspace_id: 'ws-1',
      department_id: 'dept-1',
      assigned_staff_id: 'sp-1',
      category_id: 'cat-1',
      assigned_by_profile_id: 'user-sup',
      title: 'Morning Breaking Coverage',
      description: 'Live blog coverage',
      target_quantity: 12,
      scheduled_date: '2026-06-10',
      due_date: '2026-06-10',
      assignment_status: 'in_progress',
      version: 2,
      created_at: '2026-01-01T08:00:00Z',
      updated_at: '2026-06-10T09:00:00Z',
      deleted_at: null,
    },
  ]),
  fetchAssignmentHistory: (...args: unknown[]) => fetchHistoryMock(...args),
  createWorkAssignment: vi.fn(),
  updateWorkAssignment: vi.fn(),
  softDeleteWorkAssignment: vi.fn(),
}));

vi.mock('../../../services/performanceService', () => ({
  fetchPerformanceLogs: vi.fn().mockResolvedValue([]),
  submitPerformanceLogCreate: (...args: unknown[]) => submitCreateMock(...args),
  submitPerformanceLogUpdate: vi.fn(),
  softDeletePerformanceLog: vi.fn(),
}));

describe('Performance logging workflow and assignment target history', () => {
  beforeEach(() => {
    submitCreateMock.mockReset();
    fetchHistoryMock.mockReset();

    useAuthStore.setState({
      initialized: true,
      loading: false,
      session: { user: { id: 'user-1', email: 'alex@newsroom.test' } } as unknown as Session,
      profile: {
        id: 'user-1',
        email: 'alex@newsroom.test',
        full_name: 'Alex Reporter',
        default_workspace_id: 'ws-1',
        version: 1,
        created_at: '',
        updated_at: '',
      },
      memberships: [
        {
          workspace: {
            id: 'ws-1',
            name: 'Metro Daily Desk',
            slug: 'metro-daily',
            timezone: 'UTC',
            version: 1,
            created_at: '',
            updated_at: '',
            deleted_at: null,
          },
          staffProfile: {
            id: 'sp-1',
            workspace_id: 'ws-1',
            profile_id: 'user-1',
            department_id: 'dept-1',
            role_definition_id: 'role-sup',
            employee_code: 'E-01',
            display_name: 'Alex Reporter',
            employment_status: 'active',
            version: 1,
            created_at: '',
            updated_at: '',
            deleted_at: null,
          },
          roleDefinition: {
            id: 'role-sup',
            workspace_id: 'ws-1',
            role_key: 'floor_supervisor',
            display_name: 'Floor Supervisor',
            permissions: {
              ...EMPTY_PERMISSIONS,
              can_manage_assignments: true,
              can_view_workspace_logs: true,
            },
            is_system_default: true,
            version: 1,
            created_at: '',
            updated_at: '',
            deleted_at: null,
          },
          permissions: {
            ...EMPTY_PERMISSIONS,
            can_manage_assignments: true,
            can_view_workspace_logs: true,
          },
        },
      ],
      activeWorkspaceId: 'ws-1',
    });

    useOfflineStore.setState({
      isOnline: true,
      isSyncing: false,
      items: [],
      refreshQueue: vi.fn().mockResolvedValue(undefined),
    });
  });

  it('submits a performance log linked to an assignment with nullable duration preserved as null and logs analytics once', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    submitCreateMock.mockResolvedValue({
      mode: 'online',
      response: { status: 'committed', entity_type: 'daily_performance_logs', entity_id: 'log-1', version: 1, record: {} },
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <PerformanceLoggingPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/work assignment/i)).toBeInTheDocument();
    });

    await user.selectOptions(screen.getByLabelText(/work assignment/i), 'assign-1');
    await user.type(screen.getByLabelText(/completed quantity/i), '9');
    await user.click(screen.getByRole('button', { name: /save performance log/i }));

    await waitFor(() => {
      expect(submitCreateMock).toHaveBeenCalledTimes(1);
    });

    const callArg = submitCreateMock.mock.calls[0][0];
    expect(callArg.payload.work_assignment_id).toBe('assign-1');
    expect(callArg.payload.completed_quantity).toBe(9);
    expect(callArg.payload.work_duration_minutes).toBeNull();
    expect(callArg.payload.client_observed_target_quantity).toBe(12);
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith(
      '[Analytics] User interacted with Performance Optimization'
    );
    logSpy.mockRestore();
  });

  it('does not log analytics ping when performance log submission fails', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    submitCreateMock.mockRejectedValue(new Error('future_log_date_not_allowed'));

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <PerformanceLoggingPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/work assignment/i)).toBeInTheDocument();
    });

    await user.type(screen.getByLabelText(/completed quantity/i), '4');
    await user.click(screen.getByRole('button', { name: /save performance log/i }));

    await waitFor(() => {
      expect(submitCreateMock).toHaveBeenCalledTimes(1);
    });

    expect(logSpy).not.toHaveBeenCalledWith(
      '[Analytics] User interacted with Performance Optimization'
    );
    logSpy.mockRestore();
  });

  it('displays immutable target and status revision history in AssignmentsPage', async () => {
    fetchHistoryMock.mockResolvedValue({
      targetHistory: [
        {
          id: 'th-2',
          history_seq: 2,
          workspace_id: 'ws-1',
          work_assignment_id: 'assign-1',
          revision_no: 2,
          target_quantity: 12,
          effective_from: '2026-06-10T09:00:00Z',
          changed_by_profile_id: 'user-sup',
          change_reason: 'Expanded election breaking desk quota',
          created_at: '2026-06-10T09:00:00Z',
        },
        {
          id: 'th-1',
          history_seq: 1,
          workspace_id: 'ws-1',
          work_assignment_id: 'assign-1',
          revision_no: 1,
          target_quantity: 8,
          effective_from: '2026-06-10T06:00:00Z',
          changed_by_profile_id: 'user-sup',
          change_reason: 'Initial target',
          created_at: '2026-06-10T06:00:00Z',
        },
      ],
      statusHistory: [
        {
          id: 'sh-1',
          history_seq: 1,
          workspace_id: 'ws-1',
          work_assignment_id: 'assign-1',
          revision_no: 1,
          assignment_status: 'assigned',
          effective_from: '2026-06-10T06:00:00Z',
          changed_by_profile_id: 'user-sup',
          change_reason: 'Initial assignment',
          created_at: '2026-06-10T06:00:00Z',
        },
      ],
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <AssignmentsPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Morning Breaking Coverage')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /history/i }));

    await waitFor(() => {
      expect(screen.getByText('Expanded election breaking desk quota')).toBeInTheDocument();
    });
    expect(screen.getByText('Initial target')).toBeInTheDocument();
  });
});
