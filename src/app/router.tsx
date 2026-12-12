import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { AssignmentsPage } from '../features/assignments/AssignmentsPage';
import { AcceptInvitationPage } from '../features/auth/AcceptInvitationPage';
import { LoginPage } from '../features/auth/LoginPage';
import { PermissionRoute, ProtectedRoute } from '../features/auth/RouteGuards';
import { UnauthorizedPage } from '../features/auth/UnauthorizedPage';
import { WorkspaceSelectionPage } from '../features/auth/WorkspaceSelectionPage';
import { OfflineQueuePage } from '../features/offline/OfflineQueuePage';
import { PerformanceLoggingPage } from '../features/performance/PerformanceLoggingPage';
import { ReportsPage } from '../features/reports/ReportsPage';
import { StaffDashboardPage } from '../features/staff/StaffDashboardPage';
import { StaffManagementPage } from '../features/staff/StaffManagementPage';
import { SupervisorDashboardPage } from '../features/supervisor/SupervisorDashboardPage';
import { WorkspaceSettingsPage } from '../features/supervisor/WorkspaceSettingsPage';

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/accept-invitation" element={<AcceptInvitationPage />} />
      <Route
        path="/select-workspace"
        element={
          <ProtectedRoute>
            <WorkspaceSelectionPage />
          </ProtectedRoute>
        }
      />

      <Route
        element={
          <ProtectedRoute>
            <AppShell />
          </ProtectedRoute>
        }
      >
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route path="/dashboard" element={<StaffDashboardPage />} />
        <Route path="/log" element={<PerformanceLoggingPage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/offline-queue" element={<OfflineQueuePage />} />
        <Route path="/unauthorized" element={<UnauthorizedPage />} />

        <Route
          path="/supervisor"
          element={
            <PermissionRoute requireSupervisor>
              <SupervisorDashboardPage />
            </PermissionRoute>
          }
        />
        <Route
          path="/assignments"
          element={
            <PermissionRoute
              requiredAny={['can_manage_assignments', 'can_view_workspace_logs']}
            >
              <AssignmentsPage />
            </PermissionRoute>
          }
        />
        <Route
          path="/staff"
          element={
            <PermissionRoute requiredAny={['can_manage_staff', 'can_view_workspace_logs']}>
              <StaffManagementPage />
            </PermissionRoute>
          }
        />
        <Route
          path="/settings"
          element={
            <PermissionRoute requiredAny={['can_configure_workspace']}>
              <WorkspaceSettingsPage />
            </PermissionRoute>
          }
        />
      </Route>

      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
  );
}
