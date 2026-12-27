import type { MyProductivityEarningsResponse } from '../../services/firmReportsService';
import { PRODUCTIVITY_LABELS as labels } from '../../constants/productivityLabels';
import { getProductivityScope } from '../../utils/productivityReportScope';

const money = (value: number | null | undefined) => value == null ? 'Pending' : `RWF ${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const percent = (value: number | null | undefined) => value == null ? 'Pending' : `${value}%`;

export default function ProductivityOverview({ data, view = 'earnings' }: { data: MyProductivityEarningsResponse; view?: 'earnings' | 'completedWork' | 'payments' }) {
  const summary = data.productivitySummary;
  const comparison = data.productivityReconciliation;
  const unavailable = 'Unavailable';
  const scope = getProductivityScope(data);
  const work = scope.completedSummary;
  const earnings = view === 'payments' ? scope.paymentSummary : scope.earningsSummary;
  const completedActions = work.keyActionsCompleted;
  const metrics = [
    { label: view === 'payments' ? 'Fees funded by payments' : 'Fees for completed work', value: money(earnings.totalFeeEarned), basis: view === 'payments' ? 'Client payments received in selected dates' : labels.taskDate, primary: true },
    { label: view === 'payments' ? 'Collected base funded by payments' : labels.collectedBase, value: money(earnings.totalTaskFeeCollected), basis: view === 'payments' ? labels.paymentDate : labels.taskDate },
    ...(view === 'payments' ? [
      { label: 'Funded Key Actions', value: earnings.keyActionsCompleted, basis: labels.paymentDate },
      { label: labels.pendingFees, value: earnings.pendingFeeRecords, basis: labels.paymentDate },
    ] : [
      { label: labels.keyActionsChecked, value: comparison?.selectedPeriod.keyActionsChecked ?? unavailable, basis: labels.taskDate },
      { label: labels.mattersCompleted, value: summary?.completedTasks ?? unavailable, basis: labels.taskDate },
    ]),
  ];
  const workMetrics = [
    [labels.keyActionsCompleted, completedActions],
    [labels.sectionsCompleted, comparison?.selectedPeriod.sectionsCompleted ?? unavailable],
    [labels.keyActionRecords, work.contributionRecords],
    [labels.zeroBase, work.zeroAllocationActions],
    [labels.pendingQuality, work.pendingQualityScores],
    [labels.pendingTimeliness, work.pendingTimelinessScores],
    [labels.pendingFees, earnings.pendingFeeRecords],
    [labels.averageQuality, percent(work.averageQualityScore)],
    [labels.averageTimeliness, percent(work.averageTimelinessScore)],
    [labels.missingReferences, work.missingMatterReferences],
  ];
  return <section className="fr-productivity-summary" aria-label="Productivity summary">
    <div className="fr-section-heading">
      <h2>{view === 'payments' ? 'Payments & Fees' : 'Productivity'}</h2>
      <span className="fr-scope">{data.selectedMember?.name || 'All team members'}{data.selectedMember?.role ? ` · ${data.selectedMember.role.replace(/_/g, ' ')}` : ''}</span>
    </div>
    <div className="fr-metrics">
      {metrics.map(metric => <div key={metric.label} className={`fr-metric${metric.primary ? ' fr-metric-primary' : ''}`}>
        <span className="fr-metric-label">{metric.label}</span>
        <strong>{metric.value}</strong>
        <span className="fr-metric-basis">{metric.basis}</span>
      </div>)}
    </div>
    {view !== 'payments' && <dl className="fr-work-metrics" aria-label="Work and review summary">
      {workMetrics.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>}
    {comparison && <details className="fr-comparison" aria-label="Dashboard reconciliation">
      <summary>Payment-date dashboard comparison</summary>
      <p className="fr-period">Payment-based dashboard figures can include earlier work. They are separate from earnings for work completed in the selected period.</p>
      <div className="fr-table-scroll"><table>
        <thead><tr><th scope="col">Metric</th><th scope="col">Selected period</th><th scope="col">All time</th><th scope="col">Basis</th></tr></thead>
        <tbody>
          <tr><th scope="row">{labels.feesEarned}</th><td>{money(comparison.selectedPeriod.feesEarned)}</td><td>{money(comparison.allTime.feesEarned)}</td><td>{labels.paymentDate}</td></tr>
          <tr><th scope="row">{labels.keyActionsChecked}</th><td>{comparison.selectedPeriod.keyActionsChecked}</td><td>{comparison.allTime.keyActionsChecked}</td><td>{labels.taskDate} · Current Assignments</td></tr>
          <tr><th scope="row">{labels.sectionsCompleted}</th><td>{comparison.selectedPeriod.sectionsCompleted}</td><td>{comparison.allTime.sectionsCompleted}</td><td>Final Key Action · Current Assignments</td></tr>
        </tbody>
      </table></div>
      <div className="fr-reconciliation-counts" aria-label="Contribution reconciliation">
        <span>All-Time Key Action Records <strong>{comparison.allTimeContributionRecords}</strong></span>
        <span>Selected Period <strong>{data.productivityRows?.length ?? 0}</strong></span>
        <span>Outside Selected Period <strong>{comparison.outsidePeriodContributionRecords}</strong></span>
        <span>Missing Completion Date <strong>{comparison.undatedContributionRecords}</strong></span>
        <span>{labels.pendingFees} <strong>{comparison.selectedPeriod.pendingFeeRecords}</strong></span>
      </div>
    </details>}
    <details className="fr-sources" aria-label="Calculation sources">
      <summary>Sources & calculation</summary>
      <dl>
        <div><dt>Reporting period</dt><dd>{view === 'payments'
          ? 'Client payments received within the selected dates can fund work completed earlier.'
          : 'Work completed within the selected dates is valued using current confirmed collections and recorded scores.'} Pending fees are excluded from known totals.</dd></div>
        <div><dt>Case Management</dt><dd>Key Actions, Assignment History, Case Number or Parties.</dd></div>
        <div><dt>{labels.collectedBase}</dt><dd>Contract Value × Key Action Percentage, capped by Paid invoices.</dd></div>
        <div><dt>{labels.qualityScore} & {labels.timelinessScore}</dt><dd>Case Management quality review; task scores where applicable. Timeliness: Case Workspace.</dd></div>
        <div><dt>{labels.feesEarned}</dt><dd>Collected Base × TPA × Timeliness Score × Quality Score.</dd></div>
      </dl>
    </details>
  </section>;
}
