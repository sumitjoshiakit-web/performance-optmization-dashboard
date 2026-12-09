import { describe, expect, it } from 'vitest';
import type { PerformanceReportResponse, ReportAssignmentRow } from '../../types/database';
import { buildSafeCsv, sanitizeCsvCell } from '../csv';
import {
  aggregateAssignmentsByDepartment,
  aggregateAssignmentsByStaff,
  buildAssignmentReportCsvRows,
} from '../reportAggregations';

describe('CSV formula-injection sanitization and RFC 4180 quoting', () => {
  it('neutralizes formula trigger characters at the start of cells', () => {
    expect(sanitizeCsvCell('=CMD("calc")')).toBe(`'=CMD(""calc"")`.startsWith('"') ? sanitizeCsvCell('=CMD("calc")') : `"'=CMD(""calc"")"`);
    expect(sanitizeCsvCell('=1+1')).toBe("'=1+1");
    expect(sanitizeCsvCell('+SUM(A1:A5)')).toBe("'+SUM(A1:A5)");
    expect(sanitizeCsvCell('-2+3')).toBe("'-2+3");
    expect(sanitizeCsvCell('@HYPERLINK("http://evil")')).toBe(`"'@HYPERLINK(""http://evil"")"`);
    expect(sanitizeCsvCell('\t=1+1')).toBe("'\t=1+1");
    expect(sanitizeCsvCell('  =1+1')).toBe("'  =1+1");
  });

  it('quotes fields with commas, quotes, or newlines properly', () => {
    expect(sanitizeCsvCell('Morning Desk, Edition A')).toBe('"Morning Desk, Edition A"');
    expect(sanitizeCsvCell('Quoted "Headline"')).toBe('"Quoted ""Headline"""');
    expect(sanitizeCsvCell('Line 1\nLine 2')).toBe('"Line 1\nLine 2"');
    expect(sanitizeCsvCell(null)).toBe('');
    expect(sanitizeCsvCell(undefined)).toBe('');
  });

  it('builds CRLF-delimited safe CSV documents', () => {
    const csv = buildSafeCsv(['Title', 'Notes'], [['Breaking Desk', '=HYPERLINK("x")']]);
    expect(csv).toBe('Title,Notes\r\nBreaking Desk,"\'=HYPERLINK(""x"")"');
  });
});

describe('Report aggregations preserving Scheduled + Logged Accountability', () => {
  const sampleAssignments: ReportAssignmentRow[] = [
    {
      work_assignment_id: 'assign-1',
      title: 'Morning Desk',
      is_archived: false,
      assignment_status: 'in_progress',
      period_effective_status: 'in_progress',
      scheduled_date: '2026-06-01',
      due_date: '2026-06-01',
      staff_profile_id: 'staff-1',
      staff_display_name: 'Alice Reporter',
      department_id: 'dept-1',
      department_name: 'Breaking News',
      category_id: 'cat-1',
      category_name: 'Articles',
      unit_label: 'articles',
      period_effective_target: 10,
      period_effective_revision_no: 1,
      current_assignment_target: 15,
      latest_log_target_snapshot: 10,
      period_completed_quantity: 8,
      period_logs_count: 2,
      period_completion_percentage: 80,
    },
    {
      work_assignment_id: 'assign-2',
      title: 'Unlogged Scheduled Brief',
      is_archived: false,
      assignment_status: 'assigned',
      period_effective_status: 'assigned',
      scheduled_date: '2026-06-02',
      due_date: '2026-06-02',
      staff_profile_id: 'staff-1',
      staff_display_name: 'Alice Reporter',
      department_id: 'dept-1',
      department_name: 'Breaking News',
      category_id: 'cat-1',
      category_name: 'Articles',
      unit_label: 'articles',
      period_effective_target: 10,
      period_effective_revision_no: 1,
      current_assignment_target: 10,
      latest_log_target_snapshot: null,
      period_completed_quantity: 0,
      period_logs_count: 0,
      period_completion_percentage: 0,
    },
    {
      work_assignment_id: 'assign-3',
      title: 'Zero Target Special',
      is_archived: false,
      assignment_status: 'assigned',
      period_effective_status: 'assigned',
      scheduled_date: '2026-06-02',
      due_date: null,
      staff_profile_id: 'staff-2',
      staff_display_name: 'Bob Editor',
      department_id: 'dept-2',
      department_name: 'Copy Desk',
      category_id: 'cat-2',
      category_name: 'Edits',
      unit_label: 'edits',
      period_effective_target: 0,
      period_effective_revision_no: 1,
      current_assignment_target: 0,
      latest_log_target_snapshot: null,
      period_completed_quantity: 3,
      period_logs_count: 1,
      period_completion_percentage: null,
    },
  ];

  it('aggregates by staff using period_effective_target without duplicating targets and keeps NULL % when target is 0', () => {
    // Pass duplicate work_assignment_id deliberately to confirm deduplication safety
    const rows = aggregateAssignmentsByStaff([...sampleAssignments, sampleAssignments[0]]);
    expect(rows).toHaveLength(2);

    const alice = rows.find((r) => r.staff_profile_id === 'staff-1')!;
    expect(alice.assignments_count).toBe(2);
    expect(alice.logged_assignments_count).toBe(1);
    expect(alice.unlogged_assignments_count).toBe(1);
    expect(alice.period_effective_target_total).toBe(20);
    expect(alice.period_completed_total).toBe(8);
    expect(alice.completion_percentage).toBe(40);

    const bob = rows.find((r) => r.staff_profile_id === 'staff-2')!;
    expect(bob.period_effective_target_total).toBe(0);
    expect(bob.completion_percentage).toBeNull();
  });

  it('aggregates by department accurately', () => {
    const depts = aggregateAssignmentsByDepartment(sampleAssignments);
    expect(depts).toHaveLength(2);
    expect(depts[0].department_name).toBe('Breaking News');
    expect(depts[0].period_effective_target_total).toBe(20);
    expect(depts[0].period_completed_total).toBe(8);
    expect(depts[1].department_name).toBe('Copy Desk');
    expect(depts[1].completion_percentage).toBeNull();
  });

  it('keeps period_effective_target, current_assignment_target, and latest_log_target_snapshot distinct in CSV export', () => {
    const mockReport: PerformanceReportResponse = {
      workspace_id: 'ws-1',
      workspace_timezone: 'UTC',
      start_date: '2026-06-01',
      end_date: '2026-06-07',
      period_end_ts: '2026-06-07T23:59:59.999999Z',
      in_period_assignments_count: 3,
      logged_assignments_count: 2,
      unlogged_assignments_count: 1,
      total_logs_count: 3,
      adhoc_logs_count: 0,
      assignment_target_total: 20,
      adhoc_target_total: 0,
      combined_target_total: 20,
      total_completed_quantity: 11,
      completion_percentage: 55,
      total_duration_minutes: 90,
      duration_logged_count: 2,
      duration_missing_count: 1,
      exception_flagged_count: 0,
      quality_breakdown: [],
      assignments: sampleAssignments,
    };

    const { headers, rows } = buildAssignmentReportCsvRows(mockReport);
    expect(headers).toContain('Period Effective Target');
    expect(headers).toContain('Current Assignment Target');
    expect(headers).toContain('Latest Log Target Snapshot');
    expect(rows[0][10]).toBe(10); // period_effective_target
    expect(rows[0][12]).toBe(15); // current_assignment_target
    expect(rows[0][13]).toBe(10); // latest_log_target_snapshot
    expect(rows[2][16]).toBe('N/A'); // NULL completion percentage
  });
});
