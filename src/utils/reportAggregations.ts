import type {
  PerformanceReportResponse,
  ReportAssignmentRow,
} from '../types/database';

export interface StaffReportSummaryRow {
  staff_profile_id: string;
  staff_display_name: string;
  assignments_count: number;
  logged_assignments_count: number;
  unlogged_assignments_count: number;
  period_effective_target_total: number;
  period_completed_total: number;
  period_logs_count: number;
  completion_percentage: number | null;
}

export interface DepartmentReportSummaryRow {
  department_id: string;
  department_name: string;
  assignments_count: number;
  logged_assignments_count: number;
  unlogged_assignments_count: number;
  period_effective_target_total: number;
  period_completed_total: number;
  period_logs_count: number;
  completion_percentage: number | null;
}

function safePercent(completed: number, target: number): number | null {
  if (target <= 0) return null;
  return Math.round((completed / target) * 10000) / 100;
}

/**
 * Aggregates assignment rows from `get_performance_report` by staff member
 * without ever duplicating assignment targets (each `work_assignment_id` appears
 * at most once in `report.assignments`).
 */
export function aggregateAssignmentsByStaff(
  assignments: ReportAssignmentRow[]
): StaffReportSummaryRow[] {
  const map = new Map<string, StaffReportSummaryRow>();
  const seenAssignments = new Set<string>();

  for (const row of assignments) {
    if (seenAssignments.has(row.work_assignment_id)) continue;
    seenAssignments.add(row.work_assignment_id);

    const existing = map.get(row.staff_profile_id) ?? {
      staff_profile_id: row.staff_profile_id,
      staff_display_name: row.staff_display_name,
      assignments_count: 0,
      logged_assignments_count: 0,
      unlogged_assignments_count: 0,
      period_effective_target_total: 0,
      period_completed_total: 0,
      period_logs_count: 0,
      completion_percentage: null,
    };

    existing.assignments_count += 1;
    if (row.period_logs_count > 0) {
      existing.logged_assignments_count += 1;
    } else {
      existing.unlogged_assignments_count += 1;
    }
    existing.period_effective_target_total += Number(row.period_effective_target) || 0;
    existing.period_completed_total += Number(row.period_completed_quantity) || 0;
    existing.period_logs_count += Number(row.period_logs_count) || 0;
    existing.completion_percentage = safePercent(
      existing.period_completed_total,
      existing.period_effective_target_total
    );

    map.set(row.staff_profile_id, existing);
  }

  return Array.from(map.values()).sort((a, b) =>
    a.staff_display_name.localeCompare(b.staff_display_name)
  );
}

/**
 * Aggregates assignment rows from `get_performance_report` by department
 * without ever duplicating assignment targets.
 */
export function aggregateAssignmentsByDepartment(
  assignments: ReportAssignmentRow[]
): DepartmentReportSummaryRow[] {
  const map = new Map<string, DepartmentReportSummaryRow>();
  const seenAssignments = new Set<string>();

  for (const row of assignments) {
    if (seenAssignments.has(row.work_assignment_id)) continue;
    seenAssignments.add(row.work_assignment_id);

    const existing = map.get(row.department_id) ?? {
      department_id: row.department_id,
      department_name: row.department_name,
      assignments_count: 0,
      logged_assignments_count: 0,
      unlogged_assignments_count: 0,
      period_effective_target_total: 0,
      period_completed_total: 0,
      period_logs_count: 0,
      completion_percentage: null,
    };

    existing.assignments_count += 1;
    if (row.period_logs_count > 0) {
      existing.logged_assignments_count += 1;
    } else {
      existing.unlogged_assignments_count += 1;
    }
    existing.period_effective_target_total += Number(row.period_effective_target) || 0;
    existing.period_completed_total += Number(row.period_completed_quantity) || 0;
    existing.period_logs_count += Number(row.period_logs_count) || 0;
    existing.completion_percentage = safePercent(
      existing.period_completed_total,
      existing.period_effective_target_total
    );

    map.set(row.department_id, existing);
  }

  return Array.from(map.values()).sort((a, b) =>
    a.department_name.localeCompare(b.department_name)
  );
}

export function buildAssignmentReportCsvRows(
  report: PerformanceReportResponse
): { headers: string[]; rows: unknown[][] } {
  const headers = [
    'Assignment ID',
    'Title',
    'Staff',
    'Department',
    'Category',
    'Unit',
    'Scheduled Date',
    'Due Date',
    'Period Effective Status',
    'Current Status',
    'Period Effective Target',
    'Period Revision #',
    'Current Assignment Target',
    'Latest Log Target Snapshot',
    'Period Completed Qty',
    'Period Logs Count',
    'Period Completion %',
  ];

  const rows = report.assignments.map((a) => [
    a.work_assignment_id,
    a.title,
    a.staff_display_name,
    a.department_name,
    a.category_name,
    a.unit_label,
    a.scheduled_date,
    a.due_date ?? '',
    a.period_effective_status,
    a.assignment_status,
    a.period_effective_target,
    a.period_effective_revision_no,
    a.current_assignment_target,
    a.latest_log_target_snapshot ?? '',
    a.period_completed_quantity,
    a.period_logs_count,
    a.period_completion_percentage ?? 'N/A',
  ]);

  return { headers, rows };
}
