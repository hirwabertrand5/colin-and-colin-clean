import { baseMemberName } from '../utils/workflowPercentages';
import { computeStepTimelinessScore } from '../utils/caseEarnedFees';
import { isWithinReportRange, resolveOptionalReportRange } from '../utils/reportRange';

export const PERFORMANCE_WEIGHTS = { quality: 30, timeliness: 30, delivery: 20, operations: 10, earnings: 10 };
export type PerformanceWork = {
  id: string; type: 'Key action' | 'Independent task'; title: string; reference: string;
  completedAt: string; caseId: string | null; taskId: string | null;
  quality: number | null; timeliness: number | null; fees: number | null; counted: boolean;
};
export type PerformanceRow = {
  id: string; name: string; role: string; isActive: boolean;
  rank: number | null; score: number | null; coverage: number; provisional: boolean;
  quality: number | null; timeliness: number | null; qualitySamples: number; timelinessSamples: number;
  completed: number; keyActions: number; independentTasks: number; documents: number; prospects: number;
  clientReports: number; operations: number; fees: number | null; pendingFees: number;
  factors: Record<keyof typeof PERFORMANCE_WEIGHTS, number | null>; work: PerformanceWork[];
};
const round = (v: number) => Math.round(v * 100) / 100;
const score = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? v : null;
const average = (values: number[]) => values.length ? round(values.reduce((a, b) => a + b, 0) / values.length) : null;

/** Resolve only a stable id or an unambiguous exact name. Never guess from a first name. */
export function staffIdentityResolver(users: any[]) {
  const byId = new Map(users.map(user => [String(user._id), user]));
  const byName = new Map<string, any[]>();
  for (const user of users) {
    const key = baseMemberName(user.name);
    byName.set(key, [...(byName.get(key) || []), user]);
  }
  return (id: unknown, name?: unknown): string | null => {
    if (id && byId.has(String(id))) return String(id);
    const matches = byName.get(baseMemberName(name)) || [];
    return matches.length === 1 ? String(matches[0]._id) : null;
  };
}

/** Pure calculation: financial rows are supplied by the existing shared earnings engine. */
export function buildStaffPerformance({ users, keyActions, independentTasks, operations, period, comparison = 'role' }: any) {
  const resolve = staffIdentityResolver(users);
  const rows: PerformanceRow[] = users.map((user: any) => ({
    id: String(user._id), name: user.name, role: user.role, isActive: user.isActive !== false,
    rank: null, score: null, coverage: 0, provisional: true, quality: null, timeliness: null,
    qualitySamples: 0, timelinessSamples: 0, completed: 0, keyActions: 0, independentTasks: 0,
    documents: 0, prospects: 0, clientReports: 0, operations: 0, fees: null, pendingFees: 0,
    factors: { quality: null, timeliness: null, delivery: null, operations: null, earnings: null }, work: [],
  }));
  const byId = new Map(rows.map(row => [row.id, row]));
  const seen = new Set<string>();
  const samples = new Map<string, Map<string, { quality: number | null; timeliness: number | null }>>();
  let unattributed = 0, undated = 0;
  for (const item of keyActions) {
    if (!item.completedAt) { undated++; continue; }
    if (!isWithinReportRange(item.completedAt, period)) continue;
    const id = resolve(item.staffId, item.staff);
    const row = id ? byId.get(id) : null;
    if (!row) { unattributed++; continue; }
    // A person can hold several assignment roles on one action. Fees remain additive; output counts once.
    const unit = `${row.id}:${item.caseId}:${item.keyActionKey}`;
    const counted = !seen.has(unit); seen.add(unit);
    if (counted) { row.keyActions++; row.completed++; }
    if (item.feeEarned == null) row.pendingFees++;
    else row.fees = round((row.fees || 0) + Math.max(0, Number(item.feeEarned) || 0));
    const group = samples.get(row.id) || new Map();
    group.set(`${item.caseId}:${item.assignmentRole}${item.qualitySource === 'Key Action quality review' ? ':' + item.keyActionKey : ''}`, { quality: score(item.qualityScore), timeliness: score(item.timelinessScore) });
    samples.set(row.id, group);
    row.work.push({ id: item.id, type: 'Key action', title: item.task, reference: item.matter || 'Matter',
      completedAt: item.completedAt, caseId: item.caseId, taskId: null,
      quality: score(item.qualityScore), timeliness: score(item.timelinessScore), fees: item.feeEarned ?? null, counted });
  }
  for (const task of independentTasks) {
    if (!task.completedAt || !isWithinReportRange(task.completedAt, period)) continue;
    let name = task.assignee, historic = false;
    const handovers = [...(task.assignmentHistory || [])].filter((entry: any) => entry.role === 'Assignee')
      .sort((a: any, b: any) => +new Date(b.reassignedAt) - +new Date(a.reassignedAt));
    for (const entry of handovers) if (+new Date(entry.reassignedAt) > +new Date(task.completedAt)) { name = entry.previousAssignee; historic = true; }
    const id = resolve(historic ? null : task.assigneeUserId, name);
    const row = id ? byId.get(id) : null;
    if (!row) { unattributed++; continue; }
    // Delegated case work is already included in the shared Key Action rows.
    const duplicate = task.caseRole && (task.keyActionKeys || []).some((key: string) => seen.has(`${row.id}:${task.relatedMatterId}:${key}`));
    row.independentTasks++;
    if (!duplicate) row.completed++;
    const window = resolveOptionalReportRange({ range: 'custom', from: task.startDate, to: task.dueDate });
    const timely = window && !('error' in window) ? computeStepTimelinessScore({ status: 'completed', startAt: window.from, dueAt: window.to, completedAt: task.completedAt }) : null;
    if (!duplicate) {
      const group = samples.get(row.id) || new Map();
      group.set(`task:${task._id}`, { quality: null, timeliness: timely }); samples.set(row.id, group);
    }
    row.work.push({ id: String(task._id), type: 'Independent task', title: task.title, reference: task.taskNumber,
      completedAt: new Date(task.completedAt).toISOString(), caseId: task.relatedMatterId ? String(task.relatedMatterId) : null,
      taskId: String(task._id), quality: null, timeliness: timely, fees: null, counted: !duplicate });
  }
  for (const output of operations) {
    const id = resolve(output.userId, output.name);
    const row = id ? byId.get(id) : null;
    if (!row) { unattributed += output.count; continue; }
    if (output.type === 'documents') row.documents += output.count;
    if (output.type === 'prospects') row.prospects += output.count;
    if (output.type === 'clientReports') row.clientReports += output.count;
  }
  for (const row of rows) {
    const group = [...(samples.get(row.id)?.values() || [])];
    const quality = group.flatMap(item => item.quality == null ? [] : [item.quality]);
    const timely = group.flatMap(item => item.timeliness == null ? [] : [item.timeliness]);
    row.quality = average(quality); row.timeliness = average(timely);
    row.qualitySamples = quality.length; row.timelinessSamples = timely.length;
    row.operations = row.documents + row.prospects + row.clientReports;
    row.work.sort((a, b) => b.completedAt.localeCompare(a.completedAt) || a.id.localeCompare(b.id));
  }
  return { rows: rankStaffPerformance(rows, comparison), diagnostics: { unattributed, undated }, weights: PERFORMANCE_WEIGHTS };
}

/** Normalize cached measurements without recalculating earnings or copying work histories. */
export function rankStaffPerformance(measurements: PerformanceRow[], comparison = 'role') {
  const rows = measurements.map(row => ({ ...row, rank: null as number | null, score: null as number | null, coverage: 0 }));
  const maxima = new Map<string, { work: number; operations: number; fees: number }>();
  for (const row of rows) {
    const key = comparison === 'all' ? '*' : row.role;
    const group = maxima.get(key) || { work: 0, operations: 0, fees: 0 };
    group.work = Math.max(group.work, row.completed);
    group.operations = Math.max(group.operations, row.operations);
    if (!row.pendingFees) group.fees = Math.max(group.fees, row.fees || 0);
    maxima.set(key, group);
  }
  // Normalize against the entire comparison population, before any display/search/member filter.
  for (const row of rows) {
    const group = maxima.get(comparison === 'all' ? '*' : row.role)!;
    const maxWork = group.work, maxOps = group.operations, maxFees = group.fees;
    row.factors = { quality: row.quality, timeliness: row.timeliness,
      delivery: maxWork ? round(row.completed / maxWork * 100) : null,
      operations: maxOps ? round(row.operations / maxOps * 100) : null,
      earnings: maxFees && row.fees != null && !row.pendingFees ? round(row.fees / maxFees * 100) : null };
    let weighted = 0;
    for (const key of Object.keys(PERFORMANCE_WEIGHTS) as Array<keyof typeof PERFORMANCE_WEIGHTS>) {
      const value = row.factors[key];
      if (value != null) { row.coverage += PERFORMANCE_WEIGHTS[key]; weighted += value * PERFORMANCE_WEIGHTS[key]; }
    }
    row.provisional = row.coverage < 100 || row.qualitySamples + row.timelinessSamples < 3;
    // Unreviewed activity alone is not evidence of a user's performance.
    if (row.completed > 0 && row.coverage >= 50 && (row.quality != null || row.timeliness != null)) row.score = round(weighted / row.coverage);
  }
  const ranked = rows.filter(row => row.score != null).sort((a, b) => b.score! - a.score! || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  for (const [index, row] of ranked.entries()) row.rank = index && ranked[index - 1]?.score === row.score ? ranked[index - 1]!.rank : index + 1;
  return rows;
}
