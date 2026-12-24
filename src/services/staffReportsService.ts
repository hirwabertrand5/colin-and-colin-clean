import { API_URL } from './apiConfig';
import type { FirmReportRange } from './firmReportsService';

export type StaffReportFilters = { range: FirmReportRange; from?: string; to?: string; teamMemberId?: string };
export type ActivityRow = {
  id: string; staffId: string | null; staff: string; role: string | null;
  automated: boolean;
  category: string; action: string; message: string; detail: string; createdAt: string;
  caseId: string | null; matter: string | null; independentTaskId: string | null;
};
export type ActivityReport = { rows: ActivityRow[]; total: number; page: number; pageSize: number;
  categories: string[]; actions: string[]; roles: string[];
  range: { from: string; to: string; cutoff: string; timeZone: string }; trackingStartedAt: string | null };
export type PerformanceWork = {
  id: string; type: 'Key action' | 'Independent task'; title: string; reference: string;
  completedAt: string; caseId: string | null; taskId: string | null;
  quality: number | null; timeliness: number | null; fees: number | null; counted: boolean;
};
export type PerformanceRow = {
  id: string; name: string; role: string; isActive: boolean; rank: number | null; score: number | null;
  coverage: number; provisional: boolean; quality: number | null; timeliness: number | null;
  qualitySamples: number; timelinessSamples: number; completed: number; keyActions: number; independentTasks: number;
  documents: number; prospects: number; clientReports: number; operations: number; fees: number | null; pendingFees: number;
  factors: Record<string, number | null>; work?: PerformanceWork[];
};
export type PerformanceReport = { rows: PerformanceRow[]; totalUsers: number; rankedUsers: number; roles: string[];
  weights: Record<string, number>; diagnostics: { unattributed: number; undated: number }; asOf: string;
  comparison: string; range: { from: string | null; to: string | null; timeZone: string } };

export async function getStaffReport<T>(kind: 'activity' | 'performance', params: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
  const response = await fetch(`${API_URL}/reports/staff-${kind}?${query}`, {
    headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` }, cache: 'no-store', signal,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || 'Unable to load staff report.');
  return result;
}
