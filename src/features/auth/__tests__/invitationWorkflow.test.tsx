import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@supabase/supabase-js';
import type { RolePermissions } from '../../../types/database';
import { useAuthStore } from '../../../stores/authStore';
import { EMPTY_PERMISSIONS } from '../../../utils/permissions';
import { AcceptInvitationPage } from '../AcceptInvitationPage';
import { StaffManagementPage } from '../../staff/StaffManagementPage';

vi.mock('../../../services/invitationService', () => ({
  previewStaffInvitation: vi.fn(),
  acceptStaffInvitation: vi.fn(),
  fetchWorkspaceInvitations: vi.fn(),
  createStaffInvitation: vi.fn(),
  revokeStaffInvitation: vi.fn(),
}));

vi.mock('../../../services/staffService', () => ({
  fetchStaffDirectory: vi.fn(),
  createUnlinkedStaffProfile: vi.fn(),
  updateStaffProfile: vi.fn(),
  softDeleteStaffProfile: vi.fn(),
}));

vi.mock('../../../services/workspaceService', () => ({
  fetchWorkspaceDimensions: vi.fn(),
}));

import {
  acceptStaffInvitation,
  createStaffInvitation,
  fetchWorkspaceInvitations,
  previewStaffInvitation,
  revokeStaffInvitation,
} from '../../../services/invitationService';
import { fetchStaffDirectory } from '../../../services/staffService';
import { fetchWorkspaceDimensions } from '../../../services/workspaceService';

const SUPERVISOR_PERMISSIONS: RolePermissions = {
  ...EMPTY_PERMISSIONS,
  can_view_workspace_logs: true,
  can_manage_workspace_logs: true,
  can_manage_assignments: true,
  can_resolve_quarantine: true,
  can_manage_staff: true,
  can_export_reports: true,
  can_configure_workspace: false,
};

const ADMIN_PERMISSIONS: RolePermissions = {
  ...SUPERVISOR_PERMISSIONS,
  can_configure_workspace: true,
};

function makeFakeSession(userId: string, email: string): Session {
  return {
    access_token: 'test-jwt',
    refresh_token: 'test-refresh',
    token_type: 'bearer',
    expires_in: 3600,
    user: {
      id: userId,
      email,
      app_metadata: {},
      user_metadata: {},
      aud: 'authenticated',
      created_at: '2026-01-01T00:00:00Z',
    },
  } as Session;
}

describe('Phase 3 Staff Invitation & Onboarding Workflows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      initialized: true,
      loading: false,
      error: null,
      session: null,
      profile: null,
      memberships: [],
      activeWorkspaceId: null,
    });
  });

  it('prompts unauthenticated invitee to sign in while preserving invitation token link', () => {
    render(
      <MemoryRouter initialEntries={['/accept-invitation?token=tok_secure_12345678901234567890']}>
        <Routes>
          <Route path="/accept-invitation" element={<AcceptInvitationPage />} />
          <Route path="/login" element={<div>Login Screen</div>} />
        </Routes>
      </MemoryRouter>
    );

    expect(screen.getByText('Sign in required to verify email')).toBeInTheDocument();
    const signInLink = screen.getByRole('link', { name: /Sign In to Continue/i });
    expect(signInLink).toHaveAttribute('href', '/login');
    expect(previewStaffInvitation).not.toHaveBeenCalled();
  });

  it('verifies authenticated invitee preview and binds account on explicit acceptance', async () => {
    const refreshSpy = vi.fn().mockResolvedValue(undefined);
    const selectWsSpy = vi.fn().mockResolvedValue(undefined);

    useAuthStore.setState({
      initialized: true,
      loading: false,
      session: makeFakeSession('user-staff-1', 'reporter@newsroom.example'),
      refreshContext: refreshSpy,
      selectWorkspace: selectWsSpy,
    });

    vi.mocked(previewStaffInvitation).mockResolvedValue({
      invitation_id: 'inv-1',
      workspace_id: 'ws-1',
      workspace_name: 'Metro Daily Desk',
      workspace_timezone: 'America/New_York',
      staff_profile_id: 'sp-1',
      staff_display_name: 'Nadia Patel',
      employee_code: 'ED-204',
      department_name: 'Editorial',
      role_display_name: 'Floor Staff',
      invited_email: 'reporter@newsroom.example',
      expires_at: '2026-12-31T23:59:59Z',
    });

    vi.mocked(acceptStaffInvitation).mockResolvedValue({
      status: 'accepted',
      invitation_id: 'inv-1',
      workspace_id: 'ws-1',
      workspace_name: 'Metro Daily Desk',
      staff_profile_id: 'sp-1',
      role_display_name: 'Floor Staff',
    });

    render(
      <MemoryRouter initialEntries={['/accept-invitation?token=tok_secure_12345678901234567890']}>
        <Routes>
          <Route path="/accept-invitation" element={<AcceptInvitationPage />} />
          <Route path="/dashboard" element={<div>Workspace Dashboard</div>} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Metro Daily Desk')).toBeInTheDocument();
    });
    expect(screen.getByText('Nadia Patel')).toBeInTheDocument();
    expect(screen.getByText('ED-204')).toBeInTheDocument();
    expect(screen.getByText('Floor Staff')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Accept Invitation & Bind Account/i }));

    await waitFor(() => {
      expect(acceptStaffInvitation).toHaveBeenCalledWith('tok_secure_12345678901234567890');
      expect(refreshSpy).toHaveBeenCalled();
      expect(selectWsSpy).toHaveBeenCalledWith('ws-1', true);
      expect(screen.getByText('Workspace Dashboard')).toBeInTheDocument();
    });
  });

  it('displays clear error when signed-in email does not match invitation email or token is replayed', async () => {
    useAuthStore.setState({
      initialized: true,
      loading: false,
      session: makeFakeSession('user-other', 'wrong.user@newsroom.example'),
    });

    vi.mocked(previewStaffInvitation).mockRejectedValueOnce(new Error('invitation_email_mismatch'));

    const { unmount } = render(
      <MemoryRouter initialEntries={['/accept-invitation?token=tok_secure_12345678901234567890']}>
        <Routes>
          <Route path="/accept-invitation" element={<AcceptInvitationPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(
        screen.getByText(/Your signed-in email does not match the email address/i)
      ).toBeInTheDocument();
    });
    unmount();

    vi.mocked(previewStaffInvitation).mockRejectedValueOnce(
      new Error('invitation_already_accepted')
    );

    render(
      <MemoryRouter initialEntries={['/accept-invitation?token=tok_replayed_12345678901234567890']}>
        <Routes>
          <Route path="/accept-invitation" element={<AcceptInvitationPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(
        screen.getByText(/This invitation has already been accepted and cannot be reused/i)
      ).toBeInTheDocument();
    });
  });

  it('allows supervisor to invite unlinked floor staff, blocks admin escalation, and supports audited revocation', async () => {
    useAuthStore.setState({
      initialized: true,
      loading: false,
      session: makeFakeSession('user-sup', 'supervisor@newsroom.example'),
      activeWorkspaceId: 'ws-1',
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
            id: 'sp-sup',
            workspace_id: 'ws-1',
            profile_id: 'user-sup',
            department_id: 'dept-1',
            role_definition_id: 'role-sup',
            employee_code: 'SUP-01',
            display_name: 'Floor Supervisor',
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
            permissions: SUPERVISOR_PERMISSIONS,
            is_system_default: true,
            version: 1,
            created_at: '',
            updated_at: '',
            deleted_at: null,
          },
          permissions: SUPERVISOR_PERMISSIONS,
        },
      ],
    });

    const unlinkedStaff = {
      id: 'sp-new',
      workspace_id: 'ws-1',
      profile_id: null,
      department_id: 'dept-1',
      role_definition_id: 'role-staff',
      employee_code: 'ED-205',
      display_name: 'Liam Chen',
      employment_status: 'active' as const,
      version: 1,
      created_at: '',
      updated_at: '',
      deleted_at: null,
    };

    const unlinkedAdmin = {
      id: 'sp-admin-unlinked',
      workspace_id: 'ws-1',
      profile_id: null,
      department_id: 'dept-1',
      role_definition_id: 'role-admin',
      employee_code: 'ADM-02',
      display_name: 'Executive Admin',
      employment_status: 'active' as const,
      version: 1,
      created_at: '',
      updated_at: '',
      deleted_at: null,
    };

    vi.mocked(fetchWorkspaceDimensions).mockResolvedValue({
      departments: [
        {
          id: 'dept-1',
          workspace_id: 'ws-1',
          name: 'Editorial',
          code: 'ED',
          is_active: true,
          version: 1,
          created_at: '',
          updated_at: '',
          deleted_at: null,
        },
      ],
      categories: [],
      qualityOptions: [],
      roles: [
        {
          id: 'role-staff',
          workspace_id: 'ws-1',
          role_key: 'floor_staff',
          display_name: 'Floor Staff',
          permissions: EMPTY_PERMISSIONS,
          is_system_default: true,
          version: 1,
          created_at: '',
          updated_at: '',
          deleted_at: null,
        },
        {
          id: 'role-admin',
          workspace_id: 'ws-1',
          role_key: 'workspace_admin',
          display_name: 'Workspace Administrator',
          permissions: ADMIN_PERMISSIONS,
          is_system_default: true,
          version: 1,
          created_at: '',
          updated_at: '',
          deleted_at: null,
        },
      ],
      staff: [unlinkedStaff, unlinkedAdmin],
    });

    vi.mocked(fetchStaffDirectory).mockResolvedValue([unlinkedStaff, unlinkedAdmin]);

    const pendingInvitationRow = {
      id: 'inv-99',
      workspace_id: 'ws-1',
      staff_profile_id: 'sp-new',
      invited_email: 'liam.chen@newsroom.example',
      status: 'pending' as const,
      expires_at: '2027-01-01T00:00:00Z',
      invited_by_profile_id: 'user-sup',
      accepted_by_profile_id: null,
      accepted_at: null,
      revoked_by_profile_id: null,
      revoked_at: null,
      revoke_reason: null,
      version: 1,
      created_at: '2026-06-10T10:00:00Z',
      updated_at: '2026-06-10T10:00:00Z',
    };

    vi.mocked(fetchWorkspaceInvitations)
      .mockResolvedValueOnce([])
      .mockResolvedValue([pendingInvitationRow]);

    vi.mocked(createStaffInvitation).mockResolvedValue({
      status: 'created',
      invitation: {
        id: 'inv-99',
        workspace_id: 'ws-1',
        staff_profile_id: 'sp-new',
        invited_email: 'liam.chen@newsroom.example',
        status: 'pending',
        expires_at: '2027-01-01T00:00:00Z',
        invited_by_profile_id: 'user-sup',
        version: 1,
        created_at: '2026-06-10T10:00:00Z',
      },
      accept_url: 'http://localhost:3000/accept-invitation?token=tok_once_xyz',
      email_delivery: 'auth_invite_sent',
    });

    vi.mocked(revokeStaffInvitation).mockResolvedValue({
      status: 'revoked',
      invitation_id: 'inv-99',
      version: 2,
    });

    render(
      <MemoryRouter>
        <StaffManagementPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Liam Chen')).toBeInTheDocument();
      expect(screen.getByText('Executive Admin')).toBeInTheDocument();
    });

    // Higher-privileged unlinked admin profile is protected from supervisor actions
    expect(screen.getByText('Protected')).toBeInTheDocument();

    // Open Invite modal for unlinked Floor Staff
    fireEvent.click(screen.getByRole('button', { name: /^Invite$/i }));
    fireEvent.change(screen.getByLabelText(/Corporate Email Address/i), {
      target: { value: 'liam.chen@newsroom.example' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Create Invitation/i }));

    await waitFor(() => {
      expect(createStaffInvitation).toHaveBeenCalledWith({
        workspaceId: 'ws-1',
        staffProfileId: 'sp-new',
        invitedEmail: 'liam.chen@newsroom.example',
        expiresInHours: 72,
      });
      expect(screen.getByDisplayValue('http://localhost:3000/accept-invitation?token=tok_once_xyz')).toBeInTheDocument();
    });

    // Close modal and revoke the pending invitation with audit reason
    fireEvent.click(screen.getByRole('button', { name: /^Done$/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Revoke$/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /^Revoke$/i }));
    fireEvent.change(screen.getByLabelText(/Revocation reason/i), {
      target: { value: 'Wrong corporate email entered' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Revoke Invitation/i }));

    await waitFor(() => {
      expect(revokeStaffInvitation).toHaveBeenCalledWith({
        workspaceId: 'ws-1',
        invitationId: 'inv-99',
        reason: 'Wrong corporate email entered',
      });
    });
  });
});
