import type {
  DailyPerformanceLogRow,
  PerformanceReportResponse,
} from '../types/database';
import { getSupabaseClient } from '../lib/supabase';

export interface PerformanceReportFilters {
  workspaceId: string;
  startDate: string;
  endDate: string;
  staffProfileId?: string | null;
  departmentId?: string | null;
  categoryId?: string | null;
}

export async function fetchPerformanceReport(
  filters: PerformanceReportFilters
): Promise<PerformanceReportResponse> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('get_performance_report', {
    p_workspace_id: filters.workspaceId,
    p_start_date: filters.startDate,
    p_end_date: filters.endDate,
    p_staff_profile_id: filters.staffProfileId || null,
    p_department_id: filters.departmentId || null,
    p_category_id: filters.categoryId || null,
  });

  if (error) throw error;
  return data as PerformanceReportResponse;
}

export async function fetchBlockerLogsForPeriod(
  filters: PerformanceReportFilters
): Promise<DailyPerformanceLogRow[]> {
  const supabase = getSupabaseClient();
  let query = supabase
    .from('daily_performance_logs')
    .select('*')
    .eq('workspace_id', filters.workspaceId)
    .is('deleted_at', null)
    .gte('log_date', filters.startDate)
    .lte('log_date', filters.endDate)
    .not('blocker_exception_notes', 'is', null)
    .order('log_date', { ascending: false })
    .order('entry_seq', { ascending: false })
    .limit(100);

  if (filters.staffProfileId) {
    query = query.eq('staff_profile_id', filters.staffProfileId);
  }
  if (filters.categoryId) {
    query = query.eq('category_id', filters.categoryId);
  }

  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as DailyPerformanceLogRow[];
}
