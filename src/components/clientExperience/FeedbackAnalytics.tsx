import { useState } from 'react';
import { FeedbackWorkspace, FEEDBACK_TYPES, Loss } from '../../services/feedbackPortalService';
import { exportTableExcel, exportTablePdf } from '../../utils/reportExport';
import { lossReason } from './ExperienceOperations';

const percent = (count: number, total: number) => total ? Math.round(100 * count / total) + '% (' + count + '/' + total + ')' : 'No data';
const day = (value?: string) => value ? new Date(+new Date(value) + 7200000).toISOString().slice(0, 10) : '';
const choices = (values: (string | undefined)[]) => Array.from(new Set(values.filter(Boolean))).sort().map(x => <option key={x}>{x}</option>);
const group = (values: string[]) => {
  const counts = new Map<string, number>();
  values.forEach(v => counts.set(v, (counts.get(v) || 0) + 1));
  return [...counts].sort((a,b) => b[1] - a[1]);
};

export default function FeedbackAnalytics({ data, losses }: { data: FeedbackWorkspace; losses: Loss[] }) {
  const [filter, set] = useState({ from: '', to: '', partner: '', associate: '', matterType: '', type: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const bind = (key: keyof typeof filter) => ({ value: filter[key], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => set({ ...filter, [key]: e.target.value }) });
  const match = (row: { partner?: string; associate?: string; matterType?: string }, when?: string) =>
    (!filter.partner || row.partner === filter.partner) && (!filter.associate || row.associate === filter.associate) &&
    (!filter.matterType || row.matterType === filter.matterType) && (!filter.from || day(when) >= filter.from) && (!filter.to || day(when) <= filter.to);
  const links = new Map(data.links.map(l => [l._id, l]));
  const rows = data.responses.filter(r => {
    const link = links.get(r.feedbackRequestId);
    return link && (!filter.type || link.feedbackType === filter.type) && match(link, r.submittedAt);
  });
  const lost = filter.type && filter.type !== 'LOST_PROSPECT_FEEDBACK' ? [] : losses.filter(l => match(l, l.stageCompletedAt));
  const approved = lost.filter(l => l.lossReviewStatus === 'Approved' && l.review);
  const ratings = rows.filter(r => r.overallRating);
  const flags = rows.filter(r => r.severity);
  const done = flags.filter(f => f.followUp?.status === 'Resolved');
  const delayed = flags.filter(f => f.followUp?.status !== 'Resolved' && Date.parse(f.followUp?.dueDate || '') < Date.now());
  const yes = (key: 'wouldRecommend' | 'wouldInstructAgain') => percent(rows.filter(r => r[key] === true).length, rows.filter(r => r[key] != null).length);
  const months = [...new Set(ratings.map(r => day(r.submittedAt).slice(0,7)))].sort().reverse();
  const summary = [
    ['Responses', String(rows.length)], ['Satisfied or very satisfied (4-5)', percent(ratings.filter(r => r.overallRating! >= 4).length, ratings.length)],
    ['Would recommend / Yes', yes('wouldRecommend')], ['Would instruct again / Yes', yes('wouldInstructAgain')],
    ['Red Flags / open', String(flags.length - done.length)], ['Red Flags / overdue', String(delayed.length)],
    ['Red Flags / resolved', percent(done.length, flags.length)],
    ['Resolved within 24 hours', percent(done.filter(f => Date.parse(f.followUp?.resolvedAt || '') <= Date.parse(f.followUp?.dueDate || '')).length, done.length)],
    ['Lost prospects / pending approval', String(lost.filter(l => l.lossReviewStatus === 'Awaiting approval').length)],
    ['Avoidable losses / approved', percent(approved.filter(l => l.review?.avoidable).length, approved.length)],
    ['Estimated fees lost / approved', approved.some(l => typeof l.estimatedFeeValue === 'number') ? 'RWF ' + approved.reduce((total,l) => total + (l.estimatedFeeValue || 0), 0).toLocaleString('en-US') : 'No estimate'],
  ];
  const trend = months.map(month => {
    const entries = ratings.filter(r => day(r.submittedAt).startsWith(month));
    return [month, (entries.reduce((sum,r) => sum + r.overallRating!, 0) / entries.length).toFixed(2) + ' / 5 (' + entries.length + ')'];
  });
  const reasons = group(rows.filter(r => r.primaryReasonDetail).map(r => r.primaryReasonDetail!)).map(([reason, count]) => [reason, String(count)]);
  const comparison = group(approved.map(l => (lossReason(l, data)?.primaryReasonDetail || 'No reply') + ' / ' + l.review!.category)).map(([label, count]) => [label, String(count)]);
  const sections = [{ heading: 'Results', values: summary }, { heading: 'Monthly satisfaction', values: trend },
    { heading: 'Reasons given by prospects', values: reasons }, { heading: 'Client reason / approved internal reason', values: comparison }];
  const invalid = !!(filter.from && filter.to && filter.to < filter.from);
  const download = async (pdf: boolean) => {
    setBusy(true); setError('');
    const report = { filename: 'client-experience', title: 'Client Experience',
      subtitle: [filter.from || 'Beginning', filter.to || 'Today', filter.partner, filter.associate, filter.matterType, FEEDBACK_TYPES.find(t => t.id === filter.type)?.name].filter(Boolean).join(' / '),
      columns: ['Section', 'Measure', 'Result'].map((label, i) => ({ label, value: (row: string[]) => row[i] })),
      rows: sections.flatMap(s => s.values.map(v => [s.heading, ...v])) };
    try { if (pdf) await exportTablePdf(report); else await exportTableExcel(report); }
    catch { setError('The report could not be exported. Please try again.'); }
    finally { setBusy(false); }
  };
  return <div className="cx-card"><div className="cx-card-heading"><h2>Client Experience analytics</h2>
    <div className="cx-toolbar-actions">{['PDF', 'Excel'].map(type => <button className="cx-button secondary" disabled={invalid || busy} key={type} onClick={() => void download(type === 'PDF')}>{type}</button>)}</div></div>
    <div className="cx-analytics">
      <div className="cx-analysis-filters">
        <label>From<input type="date" {...bind('from')} /></label><label>To<input type="date" {...bind('to')} /></label>
        <label>Partner<select {...bind('partner')}><option value="">All partners</option>{choices([...data.links, ...losses].map(l => l.partner))}</select></label>
        <label>Associate<select {...bind('associate')}><option value="">All associates</option>{choices([...data.links, ...losses].map(l => l.associate))}</select></label>
        <label>Matter type<select {...bind('matterType')}><option value="">All matter types</option>{choices(data.links.map(l => l.matterType))}</select></label>
        <label>Feedback type<select {...bind('type')}><option value="">All questionnaires</option>{FEEDBACK_TYPES.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
      </div>
      <p className="cx-help">Dates use Kigali time. Responses use the submission date. Losses use the Non-Converted date. Yes rates include Maybe in the total.</p>
      {error && <div className="cx-error">{error}</div>}
      {invalid ? <div className="cx-error">The end date must be on or after the start date.</div> :
        <div className="cx-breakdown">{sections.map(({ heading, values }) => <section key={heading}><h3>{heading}</h3>
          {!values.length && <p className="cx-help">No matching records</p>}
          {values.map(([label, result]) => <div className="cx-rule" key={label}><span>{label}</span><strong>{result}</strong></div>)}</section>)}</div>}
    </div>
  </div>;
}
