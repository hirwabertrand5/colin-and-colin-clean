import type { MyProductivityEarningsResponse } from '../services/firmReportsService';

export type ProductivityRow = NonNullable<MyProductivityEarningsResponse['productivityRows']>[number];
const round = (value: number) => Math.round(value * 100) / 100;

/** Productivity periods select completed work, independently of dashboard payment dates. */
export function productivityDateScope(data: MyProductivityEarningsResponse) {
  const allTime = data.range.from === '0001-01-01';
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: data.productivityReconciliation?.timeZone || 'Africa/Kigali', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  return (value: string | null | undefined) => {
    if (allTime) return true;
    if (!value) return false;
    const instant = new Date(value);
    if (!Number.isFinite(instant.getTime())) return false;
    const parts = formatter.formatToParts(instant);
    const part = (type: string) => parts.find(item => item.type === type)?.value || '';
    const day = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : `${part('year')}-${part('month')}-${part('day')}`;
    return day >= data.range.from && day <= data.range.to;
  };
}

export function summarizeProductivityScope(rows: ProductivityRow[]) {
  const actions = new Map(rows.map(row => [row.caseId && row.keyActionKey ? `${row.caseId}:${row.keyActionKey}` : row.id, row]));
  const known = rows.filter(row => row.feeEarned != null);
  const average = (key: 'qualityScore' | 'timelinessScore') => {
    const scored = rows.filter(row => row[key] != null);
    return scored.length ? round(scored.reduce((sum, row) => sum + row[key]!, 0) / scored.length) : null;
  };
  return {
    totalFeeEarned: known.length ? round(known.reduce((sum, row) => sum + row.feeEarned!, 0)) : rows.length ? null : 0,
    totalTaskFeeCollected: round([...actions.values()].reduce((sum, row) => sum + (row.taskFeeCollected ?? row.taskFee ?? 0), 0)),
    keyActionsCompleted: actions.size, contributionRecords: rows.length,
    pendingFeeRecords: rows.length - known.length,
    pendingQualityScores: rows.filter(row => row.qualityScore == null).length,
    pendingTimelinessScores: rows.filter(row => row.timelinessScore == null).length,
    zeroAllocationActions: [...actions.values()].filter(row => (row.taskFeeCollected ?? row.taskFee) === 0).length,
    missingMatterReferences: [...actions.values()].filter(row => !row.matterReference).length,
    averageQualityScore: average('qualityScore'), averageTimelinessScore: average('timelinessScore'),
  };
}

export function getProductivityScope(data: MyProductivityEarningsResponse | null) {
  const includes = data ? productivityDateScope(data) : () => false;
  const completedRows = (data?.productivityRows || []).filter(row => includes(row.completedAt));
  // Preserve the earnings view's funded-work purpose, using current confirmed
  // collections for selected-period work rather than unrelated payment-period rows.
  const earningsRows = completedRows.filter(row => (row.collectedAmount ?? row.taskFeeCollected ?? row.taskFee ?? 0) > 0);
  const paymentRows = (data?.productivityEarningsRows || []).filter(row => !row.paymentDates?.length || row.paymentDates.some(date => includes(date)))
    .map(row => ({ ...row, ...(row.paymentDates ? { paymentDates: row.paymentDates.filter(date => includes(date)) } : {}) }));
  return { completedRows, earningsRows, paymentRows, paymentSummary: summarizeProductivityScope(paymentRows),
    completedSummary: summarizeProductivityScope(completedRows), earningsSummary: summarizeProductivityScope(earningsRows) };
}

/** Recheck legacy or stale export inputs while preserving search and sort order. */
export function scopedProductivityExportRows(data: MyProductivityEarningsResponse, rows: ProductivityRow[], view: 'earnings' | 'completedWork' | 'payments') {
  const scope = getProductivityScope(data);
  const allowed = new Map((view === 'payments' ? scope.paymentRows : view === 'earnings' ? scope.earningsRows : scope.completedRows).map(row => [row.id, row]));
  const includes = productivityDateScope(data);
  const seen = new Set<string>();
  return rows.flatMap(row => {
    const canonical = allowed.get(row.id);
    if (!canonical || seen.has(row.id) || (view !== 'payments' && !includes(canonical.completedAt))) return [];
    seen.add(row.id);
    return [canonical];
  });
}
