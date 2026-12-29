import { useEffect, useState } from 'react';
import { Eye, Pencil, Plus, Trash2, ShieldCheck } from 'lucide-react';
import { ExperienceTable } from './ExperienceTable';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../ui/dialog';
import { feedbackRequest, FeedbackConfiguration, FeedbackWorkspace, Loss, LOSS_CATEGORIES, MILESTONES, MilestoneRule } from '../../services/feedbackPortalService';

type Template = { _id: string; name: string; version: number; stages: Target[]; steps: Target[] };
type Target = { key: string; title: string };
type Settings = FeedbackConfiguration['settings'];
const blankRule: MilestoneRule = { templateId: '', scope: 'step', key: '', trigger: MILESTONES[0] };
export function AutomationSettings({ settings, change }: { settings: Settings; change: (value: Settings) => void }) {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [error, setError] = useState('');
  const [rule, setRule] = useState(blankRule);
  useEffect(() => { feedbackRequest<Template[]>('/milestones').then(setTemplates).catch(e => setError(e.message)); }, []);
  const rules = settings.milestoneRules || [];
  const template = (r: MilestoneRule) => templates.find(t => t._id === r.templateId);
  const choices = (r: MilestoneRule) => (r.scope === 'stage' ? template(r)?.stages : template(r)?.steps) || [];
  const duplicate = rules.some(r => rule.templateId === r.templateId && rule.scope === r.scope && rule.key === r.key);
  return <div className="cx-form-section">
    <h3>Automatic invitations</h3>
    <label className="cx-check"><input type="checkbox" checked={settings.quarterly !== false} onChange={e => change({ ...settings, quarterly: e.target.checked })} />Check in every 90 days on active matters</label>
    <label className="cx-check"><input type="checkbox" checked={settings.reminders !== false} onChange={e => change({ ...settings, reminders: e.target.checked })} />Remind owners before follow-ups are due</label>
    <h3>Mid-matter milestones</h3>
    <p className="cx-help">Choose the stage or Key Action that marks each milestone. Only future completions trigger invitations. Check-ins within seven days are combined.</p>
    {rules.map((r, index) => <div className="cx-rule" key={index}><div><strong>{r.trigger}</strong>
      <small>{template(r)?.name || 'Previous template'} / {choices(r).find(t => t.key === r.key)?.title || r.key}</small></div>
      <button className="cx-icon-button" type="button" aria-label={'Remove ' + r.trigger} onClick={() => change({ ...settings, milestoneRules: rules.filter((_, i) => index !== i) })}><Trash2 size={15} /></button></div>)}
    {error && <p role="alert" className="cx-error">{error}</p>}
    <div className="cx-field"><label htmlFor="cx-template">Workflow template</label>
      <select id="cx-template" value={rule.templateId} onChange={e => setRule({ ...rule, templateId: e.target.value, key: '' })}><option value="">Select template</option>
        {templates.map(t => <option key={t._id} value={t._id}>{t.name} (v{t.version})</option>)}</select></div>
    {rule.templateId && <>
      <div className="cx-form-grid"><div className="cx-field"><label htmlFor="cx-scope">Trigger on</label>
        <select id="cx-scope" value={rule.scope} onChange={e => setRule({ ...rule, scope: e.target.value as MilestoneRule['scope'], key: '' })}><option value="step">Key Action</option><option value="stage">Stage</option></select></div>
        <div className="cx-field"><label htmlFor="cx-key">Completed work</label><select id="cx-key" value={rule.key} onChange={e => setRule({ ...rule, key: e.target.value })}>
          <option value="">Select work</option>{choices(rule).map(t => <option key={t.key} value={t.key}>{t.title}</option>)}</select></div></div>
      <div className="cx-field"><label htmlFor="cx-milestone">Milestone</label><select id="cx-milestone" value={rule.trigger} onChange={e => setRule({ ...rule, trigger: e.target.value })}>{MILESTONES.map(m => <option key={m}>{m}</option>)}</select></div>
      {duplicate && <p className="cx-help">This work already has a milestone.</p>}
      <button type="button" className="cx-button secondary" disabled={!rule.key || duplicate} onClick={() => { change({ ...settings, milestoneRules: [...rules, rule] }); setRule(blankRule); }}><Plus size={15} />Add milestone</button>
    </>}
  </div>;
}

export const lossReason = (loss: Loss, data: FeedbackWorkspace) => {
  const links = new Set(data.links.filter(l => l.prospectId === loss._id && l.feedbackType === 'LOST_PROSPECT_FEEDBACK').map(l => l._id));
  return data.responses.find(r => links.has(r.feedbackRequestId));
};
function assessmentAction(loss: Loss) {
  if (loss.canEdit && loss.lossReviewStatus === 'Pending assessment') return 'Assess';
  if (loss.canEdit && loss.lossReviewStatus === 'Returned') return 'Revise';
  if (loss.canApprove && loss.lossReviewStatus === 'Awaiting approval') return 'Review';
  return 'View';
}

export function Assessments({ losses, data, refresh }: { losses: Loss[]; data: FeedbackWorkspace; refresh: () => Promise<void> }) {
  const [selected, select] = useState<Loss>();
  const [status, filter] = useState('Pending');
  const [query, search] = useState('');
  const rows = losses.filter(l => (status === 'All' || (status === 'Pending' ? l.lossReviewStatus !== 'Approved' : l.lossReviewStatus === status)) &&
    [l.clientName, l.prospectNo, l.partner, l.associate].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="cx-card">
    <div className="cx-card-heading"><h2>Internal Assessments</h2><span className="cx-count">{rows.length} records</span></div>
    <div className="cx-filters"><label><input type="search" aria-label="Search assessments" placeholder="Search prospect or team member" value={query} onChange={e => search(e.target.value)} /></label>
      <select aria-label="Assessment status" value={status} onChange={e => filter(e.target.value)}>{['Pending', 'Pending assessment', 'Awaiting approval', 'Returned', 'Approved', 'All'].map(s => <option key={s} value={s}>{s === 'Pending' ? 'All pending' : s}</option>)}</select></div>
    {!rows.length ? <div className="cx-empty"><ShieldCheck /><h3>No matching assessments</h3></div> :
      <ExperienceTable label="Internal Assessments" rows={rows}
        headings={['Prospect', 'Responsible team', 'Client reason', 'Internal assessment', 'Status']}
        actions={loss => {
          const action = assessmentAction(loss);
          const Icon = action === 'Review' ? ShieldCheck : action === 'View' ? Eye : Pencil;
          return <button type="button" className="cx-row-button" onClick={() => select(loss)}>
            <Icon size={15} aria-hidden="true" />{action}
          </button>;
        }}>
        {loss => <>
          <td><button type="button" className="cx-record-button" onClick={() => select(loss)}>{loss.clientName}</button><small>{loss.prospectNo}</small></td>
          <td>{loss.partner}<small>{loss.associate}</small></td>
          <td>{lossReason(loss, data)?.primaryReasonDetail || 'No reply'}</td>
          <td>{loss.review?.category || 'Pending'}</td>
          <td><span className={`cx-badge ${loss.lossReviewStatus === 'Approved' ? 'success' : loss.lossReviewStatus === 'Returned' ? 'danger' : 'warning'}`}>{loss.lossReviewStatus}</span></td>
        </>}
      </ExperienceTable>}
    {selected && <LossDialog loss={selected} data={data} close={() => select(undefined)} refresh={refresh} />}
  </div>;
}

function LossDialog({ loss, data, close, refresh }: { loss: Loss; data: FeedbackWorkspace; close: () => void; refresh: () => Promise<void> }) {
  const review = loss.review;
  const client = lossReason(loss, data);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const mode = assessmentAction(loss);
  const editable = mode === 'Assess' || mode === 'Revise';
  const deciding = mode === 'Review';
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const action = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement)?.value;
    const fields = new FormData(e.currentTarget);
    if (action === 'return' && !String(fields.get('note') || '').trim()) return setError('Explain what needs correction.');
    setBusy(true); setError('');
    try {
      await feedbackRequest('/assessments/' + loss._id, 'PUT', { action, revision: review?.revision || 0,
        category: fields.get('category'), probability: Number(fields.get('probability')), avoidable: fields.get('avoidable') === 'Yes',
        improvement: fields.get('improvement'), note: fields.get('note') });
      await refresh(); close();
    } catch (err: any) { setError(err.message); setBusy(false); }
  };
  return <Dialog open onOpenChange={open => { if (!busy && !open) close(); }}><DialogContent className="cx-dialog" overlayClassName="cx-overlay">
    <DialogHeader className="cx-dialog-heading"><div><DialogTitle>{loss.clientName}</DialogTitle><DialogDescription>{loss.prospectNo} / {loss.lossReviewStatus} / Internal only</DialogDescription></div></DialogHeader>
    <form onSubmit={submit} className="cx-dialog-body">
      <div className="cx-client-comment"><h3 className="cx-section-label">Client feedback</h3><p>{client?.primaryReasonDetail || 'No reply. The assessment can proceed.'}</p>{client?.comments && <p>{client.comments}</p>}</div>
      {review?.decisionNote && <div className="cx-warning">{review.decidedBy} / {review.decisionNote}</div>}
      <fieldset disabled={!editable || busy} className="cx-form-section">
        <div className="cx-field"><label htmlFor="loss-category">Internal reason</label><select id="loss-category" name="category" required defaultValue={review?.category || ''}><option value="">Choose category</option>{LOSS_CATEGORIES.map(c => <option key={c}>{c}</option>)}</select></div>
        <div className="cx-form-grid"><div className="cx-field"><label htmlFor="avoidable">Was this loss avoidable?</label><select id="avoidable" name="avoidable" required defaultValue={review ? review.avoidable ? 'Yes' : 'No' : ''}><option value="">Choose</option><option>Yes</option><option>No</option></select></div>
          <div className="cx-field"><label htmlFor="probability">Estimated conversion probability (%)</label><input id="probability" name="probability" required type="number" min="0" max="100" step="any" defaultValue={review?.probability} /></div></div>
        <div className="cx-field"><label htmlFor="improvement">What should the firm improve?</label><textarea id="improvement" name="improvement" required rows={3} maxLength={3000} defaultValue={review?.improvement} /></div>
      </fieldset>
      {review?.history.map((event, i) => <p className="cx-help" key={i}>{event.action} / {event.actor} / {new Date(event.at).toLocaleString('en-GB')}{event.note && ' - ' + event.note}</p>)}
      {deciding && <div className="cx-field"><label htmlFor="decision-note">Partner note</label><textarea name="note" id="decision-note" maxLength={3000} placeholder="Required when returning for correction" /></div>}
      {error && <div className="cx-error" role="alert">{error}</div>}
      <footer className="cx-dialog-footer"><button type="button" className="cx-button secondary" disabled={busy} onClick={close}>Close</button>
        {editable && <button className="cx-button" disabled={busy} value="submit">Submit for approval</button>}
        {deciding && <><button className="cx-button secondary" disabled={busy} value="return">Return for correction</button><button className="cx-button" disabled={busy} value="approve">Approve and close</button></>}
      </footer>
    </form></DialogContent></Dialog>;
}
