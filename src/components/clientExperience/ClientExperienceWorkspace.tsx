import { Assessments, AutomationSettings } from './ExperienceOperations';
import FeedbackAnalytics from './FeedbackAnalytics';
import { Loss, answerLabel, SATISFACTION, EXPERIENCE_VERSION } from '../../services/feedbackPortalService';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertCircle, ArrowDownToLine, ArrowRight, Check, CheckCircle2, Clock3, Copy, ExternalLink, Eye, Flag, History, Link2, Loader2, Mail, MessageSquare, Pencil, Plus, RefreshCw, Search, Settings2, ShieldCheck, Star, Trash2, TrendingUp, Users, X } from 'lucide-react';
import { ExperienceTable } from './ExperienceTable';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog';
import { FeedbackConfiguration, FeedbackInvitation, FeedbackOptions, FeedbackResponse, FeedbackWorkspace, GeneratedFeedback, FEEDBACK_TYPES, feedbackRequest } from '../../services/feedbackPortalService';
import { exportTablePdf } from '../../utils/reportExport';
import usePageTitle from '../../hooks/usePageTitle';
import './client-experience.css';

type Tab = 'overview' | 'links' | 'responses' | 'followups' | 'assessments' | 'flags' | 'analytics';
type Props = { embedded?: boolean; matterId?: string; prospectId?: string; clientName?: string; clientEmail?: string };
type DeleteTarget = { link: FeedbackInvitation; response?: FeedbackResponse };
const tabs: Array<{ id: Tab; label: string; icon: typeof Link2 }> = [{ id: 'overview', label: 'Overview', icon: TrendingUp }, { id: 'links', label: 'Feedback Links', icon: Link2 }, { id: 'responses', label: 'Responses', icon: MessageSquare }, { id: 'followups', label: 'Follow-Up Actions', icon: Flag },
  { id: 'assessments', label: 'Internal Assessments', icon: ShieldCheck },
  { id: 'flags', label: 'Red Flags', icon: AlertCircle }, { id: 'analytics', label: 'Analytics', icon: TrendingUp }];
const typeName = (id: string) => FEEDBACK_TYPES.find(type => type.id === id)?.name || id;
const time = (value?: string) => value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Kigali' }) : '—';
const yesNo = (value?: boolean | 'Maybe') => value == null ? 'Not asked' : answerLabel(value);
const dueTime = (value?: string) => value ? new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Kigali' }) + ' CAT' : '';
const badge = (value: string) => <span className={`cx-badge ${['Submitted', 'Sent', 'Reviewed', 'Resolved', 'delivered', 'sent'].includes(value) ? 'success' : ['Failed', 'Revoked', 'Expired', 'failed', 'bounced', 'complained'].includes(value) ? 'danger' : ['Follow-up', 'In progress', 'Open', 'Opened'].includes(value) ? 'warning' : ''}`}>{value}</span>;
const errorMessage = (reason: unknown) => reason instanceof Error ? reason.message : 'Unable to complete this action. Please try again.';
const blankInvitation = (days = 14) => ({ clientName: '', clientEmail: '', feedbackType: 'GENERAL_FEEDBACK', matterId: '', prospectId: '', reviewerId: '', expiryDays: days, introduction: '' });
const PAGE_SIZE = 10;

function downloadFeedback(link: FeedbackInvitation, response: FeedbackResponse) {
  return exportTablePdf({
    filename: `${link.requestNumber}_feedback`, title: `Client feedback - ${link.clientName}`,
    subtitle: `${typeName(link.feedbackType)} | Received ${dueTime(response.submittedAt)}`,
    columns: [{ label: 'Question / Field', value: (row: string[]) => row[0] }, { label: 'Response', value: (row: string[]) => row[1] }],
    rows: [
      ...(response.overallRating ? [['Overall experience', (link.nativeVersion === EXPERIENCE_VERSION ? SATISFACTION[response.overallRating - 1] + ' / ' : '') + response.overallRating + ' of 5']] : []),
      ...(response.wouldRecommend != null ? [['Would recommend', yesNo(response.wouldRecommend)], ['Would instruct again', yesNo(response.wouldInstructAgain)]] : []),
      ...(response.severity ? [['Red Flag', response.severity], ['Follow-up due', dueTime(response.followUp?.dueDate)], ['Owner', response.ownerName || 'Assigned reviewer']] : []), ...(response.primaryReasonCategory ? [['Reason', `${response.primaryReasonCategory}: ${response.primaryReasonDetail}`]] : []), ['Client comments', response.comments || 'None'], ['Review status', response.reviewStatus], ['Review notes', response.reviewNotes || 'None'], ['Follow-up resolution', response.followUp?.resolution || 'None'],
    ],
  });
}

export default function ClientExperienceWorkspace(props: Props) {
  const [params, setParams] = useSearchParams();
  const contextMatter = props.matterId || (!props.embedded ? params.get('matterId') || '' : '');
  const contextProspect = props.prospectId || (!props.embedded ? params.get('prospectId') || '' : '');
  const initialTab = (!props.embedded && params.get('tab')) || 'overview';
  const [tab, setTab] = useState<Tab>(tabs.some(tab => tab.id === initialTab) ? initialTab as Tab : 'overview');
  const [configuration, setConfiguration] = useState<FeedbackConfiguration | null>(null);
  const [losses, setLosses] = useState<Loss[]>([]);
  const [data, setData] = useState<FeedbackWorkspace | null>(null);
  const [options, setOptions] = useState<FeedbackOptions>({ matters: [], staff: [], prospects: [] });
  const [optionsLoading, setOptionsLoading] = useState(false);
  const [optionsError, setOptionsError] = useState('');
  const [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [search, setSearch] = useState(''), [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [showGenerate, setShowGenerate] = useState(false), [showSettings, setShowSettings] = useState(false);
  const [invitation, setInvitation] = useState(blankInvitation());
  const [generated, setGenerated] = useState<GeneratedFeedback | null>(null);
  const secrets = useRef<Record<string, { token: string; url: string; tokenVersion?: number }>>({});
  const [generationError, setGenerationError] = useState('');
  const [compose, setCompose] = useState({ subject: 'We value your feedback — Colin & Colin', message: '' });
  const [selectedResponseId, setSelectedResponseId] = useState(!props.embedded ? params.get('response') || '' : '');
  const [selectedLinkId, setSelectedLinkId] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [copied, setCopied] = useState(false);
  const requestVersion = useRef(0), actionPending = useRef(false), initialized = useRef(false);
  usePageTitle(props.embedded ? 'Matter workspace' : 'Client Experience');
  const load = async (workspaceOnly = false) => {
    const request = ++requestVersion.current;
    setLoading(true); setError('');
    try {
      const filter = new URLSearchParams();
      if (contextMatter) filter.set('matterId', contextMatter);
      if (contextProspect) filter.set('prospectId', contextProspect);
      const query = filter.size ? '?' + filter : '';
      const [assessments, config, workspace] = await Promise.all([
        workspaceOnly ? losses : feedbackRequest<Loss[]>('/assessments' + query),
        workspaceOnly ? configuration : feedbackRequest<FeedbackConfiguration>('/configuration'),
        feedbackRequest<FeedbackWorkspace>('/workspace' + query),
      ]);
      if (request !== requestVersion.current) return;
      setConfiguration(config); setData(workspace); setLosses(assessments);
    } catch (reason) { if (request === requestVersion.current) setError(errorMessage(reason)); }
    finally { if (request === requestVersion.current) setLoading(false); }
  };
  const loadOptions = async () => {
    setOptionsLoading(true); setOptionsError('');
    try { const result = await feedbackRequest<FeedbackOptions>('/options'); setOptions(result); return result; }
    catch (reason) { setOptionsError(errorMessage(reason)); return null; }
    finally { setOptionsLoading(false); }
  };
  useEffect(() => { secrets.current = {}; setData(null); setDeleteTarget(null); void load(); return () => { requestVersion.current++; }; }, [contextMatter, contextProspect]);
  useEffect(() => {
    if (props.embedded) return;
    const requested = params.get('tab');
    if (requested && tabs.some(tab => tab.id === requested)) setTab(requested as Tab);
    setSelectedResponseId(params.get('response') || '');
  }, [params, props.embedded]);
  useEffect(() => { setPage(1); }, [tab, status, search]);
  const openGenerate = async () => {
    setGenerated(null); setGenerationError(''); setCopied(false);
    setCompose({ subject: 'We value your feedback — Colin & Colin', message: '' });
    setInvitation({ ...blankInvitation(configuration?.settings.defaultExpiryDays), clientName: props.clientName || '', clientEmail: props.clientEmail || '', matterId: contextMatter, prospectId: contextProspect, feedbackType: contextProspect ? 'LOST_PROSPECT_FEEDBACK' : 'GENERAL_FEEDBACK' });
    setShowGenerate(true);
    const choices = options.staff.length ? options : await loadOptions();
    const matter = choices?.matters.find(matter => matter._id === contextMatter), prospect = choices?.prospects.find(prospect => prospect._id === contextProspect);
    if (matter || prospect) setInvitation(value => ({ ...value, clientName: value.clientName || matter?.clientName || prospect?.clientName || '', clientEmail: value.clientEmail || matter?.clientEmail || prospect?.contact?.email || '' }));
  };
  const deleteRecord = () => {
    if (!deleteTarget) return;
    const { link, response } = deleteTarget;
    void act('delete', async () => {
      if (response) await feedbackRequest(`/responses/${response._id}`, 'DELETE', { revision: response.revision });
      else await feedbackRequest(`/links/${link._id}`, 'DELETE', { tokenVersion: link.tokenVersion });
      delete secrets.current[link._id];
      if (generated?.link._id === link._id) setGenerated(null);
      setDeleteTarget(null);
      toast.success(response ? 'Response and feedback link deleted.' : 'Feedback link deleted.');
      await load(true);
    }).catch(async reason => {
      if ([403, 404, 409].includes(reason?.status)) {
        setDeleteTarget(null);
        toast.error(errorMessage(reason));
        await load(true);
      }
    });
  };
  const deleteButton = (link: FeedbackInvitation, response?: FeedbackResponse) => {
    if (!(response || link).canDelete) return null;
    const label = response ? 'Delete response' : 'Delete link';
    return <button type="button" className="cx-row-button danger" aria-label={label} title={label}
      disabled={!!busy || loading} onClick={() => { setError(''); setDeleteTarget({ link, response }); }}>
      <Trash2 size={15} aria-hidden="true" />
    </button>;
  };
  useEffect(() => {
    if (!props.embedded && params.get('generate') === '1' && configuration && !initialized.current) { initialized.current = true; void openGenerate(); }
  }, [configuration, params]);
  const chooseTab = (next: Tab) => {
    setTab(next); setStatus(''); setSearch('');
    if (!props.embedded) setParams(current => { const value = new URLSearchParams(current); value.set('tab', next); value.delete('response'); value.delete('generate'); return value; });
  };
  const act = async (key: string, work: () => Promise<void>, modal = false) => {
    if (actionPending.current) return;
    actionPending.current = true; setBusy(key); if (modal) setGenerationError(''); else setError('');
    try { await work(); }
    catch (reason) { if (modal) setGenerationError(errorMessage(reason)); else setError(errorMessage(reason)); throw reason; }
    finally { actionPending.current = false; setBusy(''); }
  };
  const generate = (event: React.FormEvent) => {
    event.preventDefault();
    void act('generate', async () => {
      const result = await feedbackRequest<GeneratedFeedback>('/links', 'POST', invitation);
      secrets.current[result.link._id] = { token: result.token, url: result.url, tokenVersion: result.link.tokenVersion }; setGenerated(result); setCopied(false);
      setCompose(value => ({ ...value, message: invitation.introduction }));
      await load();
    }, true).catch(() => {});
  };
  const copy = async (url: string, onFailure?: () => void) => {
    try { await navigator.clipboard.writeText(url); setCopied(true); toast.success('Feedback link copied.'); }
    catch { onFailure?.(); setGenerationError('Your browser could not copy the link. Select the address and copy it manually.'); }
  };
  const send = () => {
    if (!generated) return;
    void act('send', async () => {
      const result = await feedbackRequest<{ sent: boolean; link: FeedbackInvitation; message?: string }>(`/links/${generated.link._id}/send`, 'POST', { token: generated.token, ...compose });
      setGenerated({ ...generated, link: result.link });
      await load();
      if (!result.sent) throw new Error(result.message || 'The invitation could not be sent. You can still copy its link.');
      toast.success('Feedback invitation emailed.');
    }, true).catch(() => {});
  };
  const regenerate = (link: FeedbackInvitation) => {
    if (!window.confirm('Generate a replacement feedback link? The previous link will stop working and any saved draft will be cleared.')) return;
    void act(`regenerate-${link._id}`, async () => {
      const result = await feedbackRequest<GeneratedFeedback>(`/links/${link._id}/regenerate`, 'POST', {});
      secrets.current[link._id] = { token: result.token, url: result.url, tokenVersion: result.link.tokenVersion }; setGenerated(result); setCompose({ subject: 'We value your feedback — Colin & Colin', message: link.introduction || '' }); setGenerationError(''); setCopied(false); setShowGenerate(true); await load();
    }).catch(() => {});
  };
  const revoke = (link: FeedbackInvitation) => {
    if (!window.confirm('Revoke this invitation? The client will no longer be able to open or submit it.')) return;
    void act(`revoke-${link._id}`, async () => { await feedbackRequest(`/links/${link._id}/revoke`, 'POST', {}); delete secrets.current[link._id]; await load(); toast.success('Invitation revoked.'); }).catch(() => {});
  };
  const openResponse = (response: FeedbackResponse) => {
    setSelectedResponseId(response._id);
    if (!options.staff.length) void loadOptions();
    if (!props.embedded) setParams(current => { const value = new URLSearchParams(current); value.set('response', response._id); return value; });
  };
  const closeResponse = () => {
    setSelectedResponseId('');
    if (!props.embedded) setParams(current => { const value = new URLSearchParams(current); value.delete('response'); return value; });
  };
  useEffect(() => { if (selectedResponseId && !options.staff.length && !optionsLoading) void loadOptions(); }, [selectedResponseId]);
  const linksById = useMemo(() => new Map(data?.links.map(link => [link._id, link]) || []), [data]);
  const selectedResponse = data?.responses.find(response => response._id === selectedResponseId);
  const selectedLink = data?.links.find(link => link._id === selectedLinkId);
  const searchMatch = (link?: FeedbackInvitation) => !search || `${link?.clientName} ${link?.clientEmail} ${link?.requestNumber} ${link?.matterLabel} ${typeName(link?.feedbackType || '')}`.toLowerCase().includes(search.toLowerCase());
  const visibleLinks = (data?.links || []).filter(link => searchMatch(link) && (!status || link.linkStatus === status || link.emailStatus === status));
  const actions = tab === 'followups' || tab === 'flags';
  const openFlags = data?.responses.filter(r => r.severity && r.followUp?.status !== 'Resolved') || [];
  const waiting = losses.filter(l => l.lossReviewStatus !== 'Approved');
  const visibleResponses = (data?.responses || []).filter(response => searchMatch(linksById.get(response.feedbackRequestId)) && (!status || (actions ? response.followUp?.status : response.reviewStatus) === status) && (!actions || response.followUp?.required) && (tab !== 'flags' || !!response.severity));
  const count = tab === 'links' ? visibleLinks.length : visibleResponses.length;
  const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
  const currentPage = Math.min(page, pages);
  const offset = (currentPage - 1) * PAGE_SIZE;
  const rows = <T,>(items: T[]) => items.slice(offset, offset + PAGE_SIZE);
  const responsesByLink = useMemo(() => new Map(data?.responses.map(response => [response.feedbackRequestId, response]) || []), [data]);

  const linkActions = (link: FeedbackInvitation) => {
    const response = responsesByLink.get(link._id);
    const submitted = link.linkStatus === 'Submitted' || !!response;
    const active = !submitted && !['Expired', 'Revoked'].includes(link.linkStatus) && Date.parse(link.expiresAt) > Date.now();
    const secret = secrets.current[link._id];
    const canShare = active && secret && secret.tokenVersion === link.tokenVersion;
    const locked = !!busy || link.emailStatus === 'Sending';
    const openSharing = () => {
      if (!canShare) return;
      setGenerated({ link, token: secret.token, url: secret.url });
      setCompose({ subject: 'We value your feedback — Colin & Colin', message: link.introduction || '' });
      setGenerationError(''); setCopied(false); setShowGenerate(true);
    };
    const showActivityLabel = !response && !canShare;
    return <>
      {response && <button type="button" className="cx-row-button" onClick={() => openResponse(response)}>
        <Eye size={15} aria-hidden="true" />View response
      </button>}
      {canShare && <>
        <button type="button" className="cx-row-button" disabled={locked} onClick={openSharing}>
          {link.clientEmail ? <><Mail size={15} aria-hidden="true" />{link.emailStatus === 'Sent' ? 'Remind' : 'Email'}</> : <><Link2 size={15} aria-hidden="true" />Share</>}
        </button>
        <button type="button" className="cx-row-button" aria-label="Copy link" title="Copy link" disabled={locked}
          onClick={() => void copy(secret.url, openSharing)}><Copy size={15} /></button>
      </>}
      <button type="button" className="cx-row-button" onClick={() => setSelectedLinkId(link._id)}
        aria-label={showActivityLabel ? undefined : 'View activity'} title="View activity">
        <History size={15} aria-hidden="true" />{showActivityLabel && 'Activity'}
      </button>
      {!submitted && <>
        <button type="button" className="cx-row-button" aria-label="Regenerate link" title="Regenerate link"
          disabled={locked} onClick={() => regenerate(link)}><RefreshCw size={15} /></button>
        {active && <button type="button" className="cx-row-button danger" aria-label="Revoke link" title="Revoke link"
          disabled={locked} onClick={() => revoke(link)}><X size={16} /></button>}
        {deleteButton(link)}
      </>}
    </>;
  };

  const reviewTable = (responses: FeedbackResponse[]) => <ExperienceTable
    label={tab === 'overview' ? 'Recent feedback' : tabs.find(item => item.id === tab)!.label}
    rows={responses} offset={tab === 'overview' ? 0 : offset}
    headings={['Client', 'Questionnaire', 'Experience', actions ? 'Owner / due date' : 'Received', actions ? 'Status' : 'Review']}
    actions={response => {
      const link = linksById.get(response.feedbackRequestId);
      if (!link) return <span className="cx-help">Unavailable</span>;
      const resolved = (actions ? response.followUp?.status : response.reviewStatus) === 'Resolved';
      const label = resolved ? 'View' : tab === 'flags' ? 'Review flag' : tab === 'followups' ? 'Follow up' : 'Review';
      const Icon = resolved ? Eye : tab === 'flags' ? Flag : Pencil;
      const key = 'pdf-' + response._id;
      return <>
        <button type="button" className="cx-row-button" onClick={() => openResponse(response)}>
          <Icon size={15} aria-hidden="true" />{label}
        </button>
        <button type="button" className="cx-row-button" title="Download PDF" aria-label="Download PDF" disabled={!!busy}
          onClick={() => void act(key, () => downloadFeedback(link, response)).catch(() => {})}>
          {busy === key ? <Loader2 size={15} className="cx-spin" /> : <ArrowDownToLine size={15} />}
        </button>
        {deleteButton(link, response)}
      </>;
    }}>
    {response => {
      const link = linksById.get(response.feedbackRequestId);
      return <>
        <td><button type="button" className="cx-record-button" disabled={!link} onClick={() => openResponse(response)}>{link?.clientName || 'Client'}</button>
          {link?.matterLabel && <small>{link.matterLabel}</small>}</td>
        <td>{typeName(link?.feedbackType || '')}</td>
        <td>{response.overallRating ? <span className="cx-rating-value"><Star size={15} />{response.overallRating}<small>/ 5</small></span> : response.primaryReasonCategory || '—'}
          <small>{response.wouldRecommend != null ? `Recommend: ${yesNo(response.wouldRecommend)}` : response.primaryReasonDetail}</small></td>
        <td>{actions ? <>{response.ownerName || options.staff.find(user => user._id === response.followUp?.assignedTo)?.name || 'Assigned reviewer'}
          <small className={response.followUp?.status !== 'Resolved' && new Date(response.followUp?.dueDate || 0).getTime() < Date.now() ? 'cx-overdue' : ''}>Due {dueTime(response.followUp?.dueDate)}</small>
        </> : dueTime(response.submittedAt)}</td>
        <td>{response.severity && <small className="cx-overdue">{response.severity} Red Flag</small>}
          {badge(actions ? response.followUp?.status || 'Open' : response.reviewStatus)}</td>
      </>;
    }}
  </ExperienceTable>;
  return <section className={`cx-workspace${props.embedded ? ' cx-embedded' : ''}`}>
    <header className="cx-workspace-header"><h1>Client Experience</h1><div className="cx-toolbar-actions"><button className="cx-icon-button" title="Refresh client experience" aria-label="Refresh client experience" disabled={loading || !!busy} onClick={() => void load()}><RefreshCw size={17} className={loading ? 'cx-spin' : ''} /></button>{configuration?.canConfigure && <button className="cx-button secondary" onClick={() => setShowSettings(true)}><Settings2 size={16} /><span>Settings</span></button>}<button className="cx-button" disabled={!configuration || !!busy} onClick={() => void openGenerate()}><Plus size={17} />Generate Feedback Link</button></div></header>
    {error && !deleteTarget && <div className="cx-error" role="alert"><AlertCircle size={18} /><span>{error}</span><button onClick={() => void load()}>Retry</button></div>}
    {loading && !data ? <div className="cx-loading" role="status"><Loader2 size={23} className="cx-spin" />Loading client experience…</div> : data ? <>
      <div className="cx-metrics">{[
        { label: 'Awaiting a response', value: data.metrics.awaitingResponse, icon: Link2 },
        { label: 'Overall experience', value: data.metrics.averageRating === null ? '—' : `${data.metrics.averageRating.toFixed(1)} / 5`, icon: Star },
        { label: 'Response rate', value: data.metrics.responseRate === null ? '—' : `${Math.round(data.metrics.responseRate)}%`, icon: MessageSquare },
        { label: 'Open follow-ups', value: data.metrics.openFollowUps, icon: Flag },
      ].map(metric => <div className="cx-metric" key={metric.label}><div><span>{metric.label}</span><metric.icon size={18} /></div><strong>{metric.value}</strong></div>)}</div>
      <nav className="cx-tabs" aria-label="Client experience views">{tabs.filter(item => !contextMatter || item.id !== 'assessments').map(item => <button key={item.id} aria-current={tab === item.id ? 'page' : undefined} className={tab === item.id ? 'active' : ''} onClick={() => chooseTab(item.id)}><item.icon size={16} />{item.label}{item.id === 'flags' && !!openFlags.length && <span>{openFlags.length}</span>}{item.id === 'assessments' && !!waiting.length && <span>{waiting.length}</span>}{item.id === 'responses' && data.metrics.awaitingReview > 0 && <span>{data.metrics.awaitingReview}</span>}</button>)}</nav>
      {tab === 'overview' && <div className="cx-summary-actions">
        {!contextMatter && <button onClick={() => chooseTab('assessments')}><ShieldCheck size={16} />{waiting.length} pending assessments / {waiting.filter(l => l.lossReviewStatus === 'Awaiting approval').length} awaiting approval</button>}
        <button onClick={() => chooseTab('flags')}><Flag size={16} />{openFlags.length} open Red Flags / {openFlags.filter(r => Date.parse(r.followUp?.dueDate || '') < Date.now()).length} overdue</button>
      </div>}
      {tab === 'assessments' ? <Assessments losses={losses} data={data} refresh={load} /> :
       tab === 'analytics' ? <FeedbackAnalytics data={data} losses={losses} /> :
       tab === 'overview' ? <div className="cx-card"><div className="cx-card-heading"><h2>Recent feedback</h2><button className="cx-text-button" onClick={() => chooseTab('responses')}>All responses <ArrowRight size={14} /></button></div>{data.responses.length ? reviewTable(data.responses.slice(0, 5)) : <div className="cx-empty"><MessageSquare size={31} /><h3>No feedback received yet</h3><button className="cx-button" onClick={() => void openGenerate()}><Link2 size={16} />Generate Feedback Link</button></div>}</div> : <div className="cx-card"><div className="cx-card-heading"><div><h2>{tabs.find(item => item.id === tab)?.label}</h2></div><span className="cx-count">{count} records</span></div><div className="cx-filters"><label><Search size={16} /><input type="search" placeholder="Search client, email, or matter…" value={search} onChange={event => setSearch(event.target.value)} aria-label="Search feedback" /></label><select aria-label="Filter feedback status" value={status} onChange={event => setStatus(event.target.value)}><option value="">All statuses</option>{(tab === 'links' ? ['Created', 'Opened', 'In progress', 'Submitted', 'Expired', 'Revoked', 'Failed'] : actions ? ['Open', 'In progress', 'Resolved'] : ['New', 'Reviewed', 'Follow-up', 'Resolved']).map(value => <option key={value}>{value}</option>)}</select></div>
        {!count ? <div className="cx-empty"><MessageSquare size={30} /><h3>{search || status ? 'No matching feedback' : tab === 'links' ? 'No feedback invitations yet' : actions ? 'No follow-up actions to show' : 'No responses received yet'}</h3>{tab === 'links' && <button className="cx-button" onClick={() => void openGenerate()}><Plus size={16} />Generate Feedback Link</button>}</div> : tab === 'links' ?
          <ExperienceTable label="Feedback Links" rows={rows(visibleLinks)} offset={offset}
            headings={['Client', 'Questionnaire', 'Link status', 'Email', 'Expires']} actions={linkActions}>
            {link => <>
              <td><button type="button" className="cx-record-button" onClick={() => setSelectedLinkId(link._id)}>{link.clientName}</button>
                <small>{link.clientEmail || 'Shared directly'}{link.matterLabel ? ` · ${link.matterLabel}` : ''}</small></td>
              <td>{typeName(link.feedbackType)}<small>{link.triggerReason}</small></td>
              <td>{badge(link.linkStatus)}</td>
              <td>{badge(link.sharedAt ? 'Shared manually' : link.emailStatus || 'Not sent')}{link.emailError && <small className="cx-overdue">{link.emailError}</small>}</td>
              <td>{time(link.expiresAt)}</td>
            </>}
          </ExperienceTable> : reviewTable(rows(visibleResponses))}
        {count > 0 && <footer className="cx-pagination"><span>Showing {offset + 1}–{Math.min(offset + PAGE_SIZE, count)} of {count}</span><div><button disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Previous</button><span>{currentPage} / {pages}</span><button disabled={currentPage === pages} onClick={() => setPage(currentPage + 1)}>Next</button></div></footer>}
      </div>}
    </> : !loading && <div className="cx-empty"><AlertCircle size={32} /><p>Client experience could not load.</p><button className="cx-button" onClick={() => void load()}>Try again</button></div>}
    {deleteTarget && <DeleteFeedbackDialog target={deleteTarget} busy={busy === 'delete'} error={error}
      onCancel={() => { setDeleteTarget(null); setError(''); }} onConfirm={deleteRecord} />}
    <Dialog open={showGenerate} onOpenChange={open => { if (!busy) setShowGenerate(open); }}><DialogContent className="cx-dialog cx-invitation-dialog" overlayClassName="cx-overlay"><DialogHeader className="cx-dialog-heading"><span className="cx-dialog-icon">{generated ? <CheckCircle2 size={24} /> : <Link2 size={24} />}</span><div><DialogTitle>{generated ? 'Your feedback invitation is ready' : 'Generate Feedback Link'}</DialogTitle><DialogDescription className="cx-sr">{generated ? 'Share the feedback link.' : 'Choose the client and questionnaire.'}</DialogDescription></div></DialogHeader><div className="cx-dialog-body">
      {generationError && <div role="alert" className="cx-error"><AlertCircle size={17} />{generationError}</div>}
      {generated ? <><p className="cx-invitation-context">{generated.link.clientName} · {typeName(generated.link.feedbackType)}</p><label className="cx-label" htmlFor="cx-generated-url">Client feedback link</label><div className="cx-copy-box"><input id="cx-generated-url" readOnly value={generated.url} onFocus={event => event.target.select()} /><button className="cx-button" onClick={() => void copy(generated.url)}>{copied ? <Check size={16} /> : <Copy size={16} />}{copied ? 'Copied' : 'Copy link'}</button></div><div className="cx-invite-meta"><span><Clock3 size={14} />Expires {time(generated.link.expiresAt)}</span></div>{configuration?.canConfigure && generated.link.matterId && generated.link.feedbackType === 'MATTER_COMPLETION_FEEDBACK' && !generated.link.sharedAt && !generated.link.sentAt &&
        <button className="cx-button secondary" type="button" disabled={!!busy} onClick={() => {
          if (!window.confirm('Confirm you have shared this link directly with the recipient. This allows the matter to close.')) return;
          void act('shared', async () => {
            const link = await feedbackRequest<FeedbackInvitation>('/links/' + generated.link._id + '/shared', 'POST', {});
            setGenerated({ ...generated, link }); await load(); toast.success('Manual delivery recorded.');
          }, true).catch(() => {});
        }}>Confirm manual delivery</button>}
        {generated.link.clientEmail ? <div className="cx-compose"><div className="cx-compose-heading"><Mail size={18} /><div><strong>Email the invitation</strong><small>{generated.link.clientEmail}</small></div>{badge(generated.link.emailStatus)}</div><div className="cx-field"><label htmlFor="cx-subject">Subject</label><input id="cx-subject" maxLength={200} disabled={!!busy} value={compose.subject} onChange={event => setCompose(value => ({ ...value, subject: event.target.value }))} /></div><div className="cx-field"><label htmlFor="cx-message">Message</label><textarea id="cx-message" rows={3} maxLength={5000} disabled={!!busy} placeholder="A personal note for your client…" value={compose.message} onChange={event => setCompose(value => ({ ...value, message: event.target.value }))} /></div>{!configuration?.email.configured && <div className="cx-warning">{configuration?.email.message} You can still copy and share this link.</div>}<button className="cx-button" disabled={!!busy || !configuration?.email.configured} onClick={send}>{busy === 'send' ? <Loader2 size={16} className="cx-spin" /> : <Mail size={16} />}{busy === 'send' ? 'Sending…' : generated.link.emailStatus === 'Sent' ? 'Send reminder' : 'Send via email'}</button></div> : null}<a className="cx-text-button" href={generated.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={15} />Open client form</a><p className="cx-help">Copy this link before closing. Regenerate it later if needed.</p><footer className="cx-dialog-footer"><button className="cx-text-button" disabled={!!busy} onClick={() => void openGenerate()}><Plus size={15} />Create another</button><button className="cx-button" disabled={!!busy} onClick={() => { setShowGenerate(false); chooseTab('links'); }}>Done <Check size={16} /></button></footer></> : <form onSubmit={generate}><div className="cx-form-section"><h3><Users size={17} />Client & questionnaire</h3><div className="cx-form-grid"><div className="cx-field"><label htmlFor="cx-client">Client or organization <span>*</span></label><input id="cx-client" required maxLength={300} autoComplete="off" value={invitation.clientName} disabled={!!busy} onChange={event => setInvitation(value => ({ ...value, clientName: event.target.value }))} placeholder="Client or company name" /></div><div className="cx-field"><label htmlFor="cx-email">Client email <small>Optional</small></label><input id="cx-email" type="email" maxLength={254} value={invitation.clientEmail} disabled={!!busy} onChange={event => setInvitation(value => ({ ...value, clientEmail: event.target.value }))} placeholder="client@example.com" /><small>Leave blank to copy and share the link yourself.</small></div><div className="cx-field cx-field-wide"><label htmlFor="cx-questionnaire">Feedback questionnaire</label><select id="cx-questionnaire" value={invitation.feedbackType} disabled={!!busy} onChange={event => setInvitation(value => ({ ...value, feedbackType: event.target.value }))}>{FEEDBACK_TYPES.map(type => <option key={type.id} value={type.id}>{type.name}</option>)}</select></div></div></div><div className="cx-form-section"><h3><Link2 size={17} />Context & ownership</h3>{optionsLoading && <p role="status" className="cx-help"><Loader2 size={14} className="cx-spin" />Loading matters and reviewers…</p>}{optionsError && <div className="cx-warning" role="alert">{optionsError}<button type="button" onClick={() => void loadOptions()}>Retry options</button></div>}<div className="cx-form-grid"><div className="cx-field"><label htmlFor="cx-matter">Related matter <small>Optional</small></label><select id="cx-matter" disabled={!!busy || optionsLoading || !!contextProspect || !!contextMatter} value={invitation.matterId} onChange={event => { const matter = options.matters.find(matter => matter._id === event.target.value); setInvitation(value => ({ ...value, matterId: event.target.value, prospectId: '', clientName: matter?.clientName || value.clientName, clientEmail: matter?.clientEmail || value.clientEmail })); }}><option value="">General client experience</option>{options.matters.map(matter => <option key={matter._id} value={matter._id}>{matter.caseNo} · {matter.clientName}</option>)}</select></div>{!contextMatter && <div className="cx-field"><label htmlFor="cx-prospect">Related prospect <small>Optional</small></label><select id="cx-prospect" disabled={!!busy || optionsLoading || !!contextProspect} value={invitation.prospectId} onChange={event => { const prospect = options.prospects.find(prospect => prospect._id === event.target.value); setInvitation(value => ({ ...value, prospectId: event.target.value, matterId: '', clientName: prospect?.clientName || value.clientName, clientEmail: prospect?.contact?.email || value.clientEmail, feedbackType: prospect ? 'LOST_PROSPECT_FEEDBACK' : value.feedbackType })); }}><option value="">No prospect link</option>{options.prospects.map(prospect => <option key={prospect._id} value={prospect._id}>{prospect.prospectNo} · {prospect.clientName}</option>)}</select></div>}<div className="cx-field"><label htmlFor="cx-reviewer">Responsible reviewer</label><select id="cx-reviewer" value={invitation.reviewerId} disabled={!!busy || optionsLoading} onChange={event => setInvitation(value => ({ ...value, reviewerId: event.target.value }))}><option value="">Assign to me</option>{options.staff.map(user => <option key={user._id} value={user._id}>{user.name}</option>)}</select></div><div className="cx-field"><label htmlFor="cx-expiry">Link validity (days)</label><input id="cx-expiry" type="number" required min={1} max={30} step={1} value={invitation.expiryDays} disabled={!!busy} onChange={event => setInvitation(value => ({ ...value, expiryDays: Number(event.target.value) }))} /></div></div></div><div className="cx-field"><label htmlFor="cx-introduction">Personal introduction <small>Optional</small></label><textarea id="cx-introduction" rows={3} maxLength={2000} value={invitation.introduction} disabled={!!busy} onChange={event => setInvitation(value => ({ ...value, introduction: event.target.value }))} placeholder="A short note to welcome your client’s feedback…" /></div><footer className="cx-dialog-footer"><button className="cx-button" type="submit" disabled={!!busy}>{busy === 'generate' ? <Loader2 size={16} className="cx-spin" /> : <Link2 size={16} />}{busy === 'generate' ? 'Generating…' : 'Generate secure link'}</button></footer></form>}
    </div></DialogContent></Dialog>
    {selectedResponse && linksById.get(selectedResponse.feedbackRequestId) && <FeedbackReviewDialog response={selectedResponse} link={linksById.get(selectedResponse.feedbackRequestId)!} options={options} optionsError={optionsError} onReloadOptions={() => void loadOptions()} deliveries={data?.deliveries.filter(delivery => delivery.feedbackRequestId === selectedResponse.feedbackRequestId) || []} onClose={closeResponse} onSaved={async () => { await load(); toast.success('Feedback review saved.'); }} />}
    <Dialog open={!!selectedLink} onOpenChange={open => { if (!open) setSelectedLinkId(''); }}><DialogContent className="cx-dialog" overlayClassName="cx-overlay"><DialogHeader className="cx-dialog-heading"><div><DialogTitle>{selectedLink?.clientName}</DialogTitle><DialogDescription>{selectedLink && typeName(selectedLink.feedbackType)}</DialogDescription></div></DialogHeader><div className="cx-dialog-body"><div className="cx-invite-meta">{selectedLink && badge(selectedLink.linkStatus)}{selectedLink && badge(selectedLink.emailStatus)}<span>Expires {time(selectedLink?.expiresAt)}</span></div><ol className="cx-activity">{selectedLink?.activity?.map((item, index) => <li key={index}><span /><div><strong>{item.action}</strong><small>{item.actor} · {new Date(item.at).toLocaleString('en-GB', { timeZone: 'Africa/Kigali' })}</small>{item.detail && <p>{item.detail}</p>}</div></li>)}</ol></div></DialogContent></Dialog>
    {configuration && <FeedbackSettingsDialog open={showSettings} configuration={configuration} onClose={() => setShowSettings(false)} onSaved={async () => { setShowSettings(false); await load(); toast.success('Client experience settings saved.'); }} />}
  </section>;
}

function DeleteFeedbackDialog({ target, busy, error, onCancel, onConfirm }: {
  target: DeleteTarget; busy: boolean; error: string; onCancel: () => void; onConfirm: () => void;
}) {
  const { link, response } = target;
  const label = response ? 'Delete response' : 'Delete link';
  return <Dialog open onOpenChange={open => { if (!open && !busy) onCancel(); }}>
    <DialogContent className="cx-dialog cx-delete-dialog" overlayClassName="cx-overlay">
      <DialogHeader className="cx-dialog-heading">
        <span className="cx-dialog-icon"><Trash2 size={20} aria-hidden="true" /></span>
        <div><DialogTitle>{label}?</DialogTitle>
          <DialogDescription>{link.clientName} · {typeName(link.feedbackType)}{link.matterLabel && ` · ${link.matterLabel}`}</DialogDescription>
        </div>
      </DialogHeader>
      <div className="cx-dialog-body">
        <p>{response
          ? `This will remove the response received on ${dueTime(response.submittedAt)} and its link from Client Experience and reports. The client can no longer open the link.`
          : `This will remove the invitation created on ${dueTime(link.createdAt)}. The link will stop working and any saved draft will be cleared.`}</p>
        {response?.followUp?.required && <p>This also removes the resolved follow-up{response.severity ? ' and red flag' : ''} from this workspace. Completed tasks and complaint records are kept.</p>}
        {error && <div className="cx-error" role="alert">{error}</div>}
        <footer className="cx-dialog-footer">
          <button type="button" className="cx-button secondary" disabled={busy} onClick={onCancel}>Cancel</button>
          <button type="button" className="cx-button cx-delete-confirm" disabled={busy} onClick={onConfirm}>
            {busy ? <Loader2 size={16} className="cx-spin" /> : <Trash2 size={16} aria-hidden="true" />}
            {busy ? 'Deleting…' : label}
          </button>
        </footer>
      </div>
    </DialogContent>
  </Dialog>;
}


function FeedbackSettingsDialog({ open, configuration, onClose, onSaved }: { open: boolean; configuration: FeedbackConfiguration; onClose: () => void; onSaved: () => Promise<void> }) {
  const [settings, setSettings] = useState(configuration.settings), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => { if (open) { setSettings(configuration.settings); setError(''); } }, [open, configuration]);
  const save = async (event: React.FormEvent) => { event.preventDefault(); if (busy) return; setBusy(true); setError(''); try { await feedbackRequest('/configuration', 'PUT', settings); await onSaved(); } catch (reason) { setError(errorMessage(reason)); } finally { setBusy(false); } };
  return <Dialog open={open} onOpenChange={value => { if (!value && !busy) onClose(); }}><DialogContent className="cx-dialog" overlayClassName="cx-overlay"><DialogHeader className="cx-dialog-heading"><div><DialogTitle>Feedback settings</DialogTitle><DialogDescription>Receiving email and defaults for this feature.</DialogDescription></div></DialogHeader><form className="cx-dialog-body" onSubmit={save}><div className="cx-field"><label htmlFor="cx-receiving-email">Feedback receiving email</label><input id="cx-receiving-email" type="email" required maxLength={254} value={settings.notificationEmail} disabled={busy} onChange={event => setSettings(value => ({ ...value, notificationEmail: event.target.value }))} /><small>New feedback summaries are sent to this address.</small></div><div className="cx-form-grid"><div className="cx-field"><label htmlFor="cx-default-days">Default link validity (days)</label><input id="cx-default-days" type="number" required min={1} max={30} value={settings.defaultExpiryDays} disabled={busy} onChange={event => setSettings(value => ({ ...value, defaultExpiryDays: Number(event.target.value) }))} /></div><div className="cx-field"><label htmlFor="cx-low-rating">Follow up on ratings at or below</label><select id="cx-low-rating" value={settings.lowRatingThreshold} disabled={busy} onChange={event => setSettings(value => ({ ...value, lowRatingThreshold: Number(event.target.value) }))}>{[1, 2, 3, 4].map(value => <option key={value} value={value}>{value} / 5</option>)}</select></div></div><p className="cx-help">A rating of 1 or 2 or a No recommendation always creates a Red Flag due within 24 hours. Other concerns create ordinary follow-ups.</p><AutomationSettings settings={settings} change={setSettings} />{error && <div role="alert" className="cx-error">{error}</div>}<footer className="cx-dialog-footer"><button type="button" className="cx-button secondary" disabled={busy} onClick={onClose}>Cancel</button><button className="cx-button" disabled={busy}>{busy ? <Loader2 size={16} className="cx-spin" /> : <Check size={16} />}Save settings</button></footer></form></DialogContent></Dialog>;
}

function FeedbackReviewDialog({ response, link, options, optionsError, onReloadOptions, deliveries, onClose, onSaved }: { response: FeedbackResponse; link: FeedbackInvitation; options: FeedbackOptions; optionsError: string; onReloadOptions: () => void; deliveries: FeedbackWorkspace['deliveries']; onClose: () => void; onSaved: () => Promise<void> }) {
  const [review, setReview] = useState({ reviewStatus: 'Reviewed', reviewNotes: '', recordComplaint: false, followUp: { assignedTo: '', dueDate: '', status: 'Open', resolution: '' } });
  const [busy, setBusy] = useState(''), [error, setError] = useState('');
  useEffect(() => { setReview({ reviewStatus: response.reviewStatus === 'New' ? 'Reviewed' : response.reviewStatus, reviewNotes: response.reviewNotes || '', recordComplaint: !!response.complaintId, followUp: { assignedTo: response.followUp?.assignedTo || link.reviewerId || '', dueDate: response.followUp?.dueDate?.slice(0, 10) || '', status: response.followUp?.status || 'Open', resolution: response.followUp?.resolution || '' } }); setError(''); }, [response._id, response.revision]);
  const save = async (event: React.FormEvent) => { event.preventDefault(); if (busy) return; setBusy('save'); setError(''); try { await feedbackRequest(`/responses/${response._id}/review`, 'PUT', { ...review, revision: response.revision }); await onSaved(); } catch (reason) { setError(errorMessage(reason)); } finally { setBusy(''); } };
  const download = async () => {
    setBusy('pdf'); setError('');
    try { await downloadFeedback(link, response); }
    catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(''); }
  };
  const retry = async () => { setBusy('retry'); setError(''); try { await feedbackRequest(`/links/${link._id}/retry-notifications`, 'POST', {}); await onSaved(); } catch (reason) { setError(errorMessage(reason)); } finally { setBusy(''); } };
  const followup = response.followUp?.required || review.reviewStatus === 'Follow-up';
  return <Dialog open onOpenChange={value => { if (!value && !busy) onClose(); }}><DialogContent className="cx-dialog cx-review-dialog" overlayClassName="cx-overlay"><DialogHeader className="cx-dialog-heading"><span className="cx-dialog-icon"><MessageSquare size={23} /></span><div><DialogTitle>{link.clientName}</DialogTitle><DialogDescription>{typeName(link.feedbackType)} · {dueTime(response.submittedAt)}</DialogDescription></div></DialogHeader><div className="cx-dialog-body"><div className="cx-response-toolbar">{badge(response.reviewStatus)}<button className="cx-button secondary" disabled={!!busy} onClick={() => void download()}>{busy === 'pdf' ? <Loader2 size={15} className="cx-spin" /> : <ArrowDownToLine size={15} />}Download PDF</button></div><div className="cx-response-answers">{response.overallRating ? <div className="cx-response-rating"><Star size={27} /><strong>{response.overallRating}<small>/ 5</small></strong><span>{link.nativeVersion === EXPERIENCE_VERSION ? SATISFACTION[response.overallRating - 1] : 'Overall experience'}</span></div> : <div className="cx-response-reason"><small>Primary reason</small><strong>{response.primaryReasonCategory}</strong><p>{response.primaryReasonDetail}</p></div>}<div><dl>{response.wouldRecommend != null && <><dt>Would recommend</dt><dd>{yesNo(response.wouldRecommend)}</dd><dt>Would instruct again</dt><dd>{yesNo(response.wouldInstructAgain)}</dd></>}<dt>Related matter / prospect</dt><dd>{link.matterLabel || 'General feedback'}</dd></dl></div></div><div className="cx-client-comment"><h3 className="cx-section-label">Client comments</h3><p>{response.comments || 'No additional comments.'}</p></div>
    <form onSubmit={save}><div className="cx-form-section"><h3><ShieldCheck size={17} />Internal review</h3><div className="cx-field"><label htmlFor="cx-review-status">Review status</label><select id="cx-review-status" value={review.reviewStatus} disabled={!!busy} onChange={event => setReview(value => ({ ...value, reviewStatus: event.target.value }))}><option>Reviewed</option><option>Follow-up</option><option>Resolved</option></select></div><div className="cx-field"><label htmlFor="cx-review-notes">Review notes</label><textarea id="cx-review-notes" rows={3} maxLength={5000} value={review.reviewNotes} disabled={!!busy} onChange={event => setReview(value => ({ ...value, reviewNotes: event.target.value }))} placeholder="Record your assessment and next steps…" /></div><label className="cx-check"><input type="checkbox" disabled={!!busy || !!response.complaintId} checked={review.recordComplaint} onChange={event => setReview(value => ({ ...value, recordComplaint: event.target.checked }))} /><span>{response.complaintId ? 'Recorded in the complaints register' : 'Also record this concern in the complaints register'}</span></label></div>
    {followup && <div className="cx-form-section"><h3><Flag size={17} />Follow-up action</h3>{optionsError && <div className="cx-warning">{optionsError}<button type="button" onClick={onReloadOptions}>Reload reviewers</button></div>}<div className="cx-form-grid"><div className="cx-field"><label htmlFor="cx-follow-owner">Action owner</label><select id="cx-follow-owner" required value={review.followUp.assignedTo} disabled={!!busy} onChange={event => setReview(value => ({ ...value, followUp: { ...value.followUp, assignedTo: event.target.value } }))}><option value="">Select owner</option>{options.staff.map(user => <option key={user._id} value={user._id}>{user.name}</option>)}</select></div><div className="cx-field">{response.severity ? <><strong>{response.severity} Red Flag</strong><p>Due {dueTime(response.followUp?.dueDate)}</p></> : <><label htmlFor="cx-follow-due">Due date</label><input id="cx-follow-due" required type="date" value={review.followUp.dueDate} disabled={!!busy} onChange={event => setReview(value => ({ ...value, followUp: { ...value.followUp, dueDate: event.target.value } }))} /></>}</div><div className="cx-field"><label htmlFor="cx-follow-status">Action status</label><select id="cx-follow-status" value={review.followUp.status} disabled={!!busy} onChange={event => setReview(value => ({ ...value, followUp: { ...value.followUp, status: event.target.value }, ...(event.target.value === 'Resolved' ? { reviewStatus: 'Resolved' } : { reviewStatus: 'Follow-up' }) }))}><option>Open</option><option>In progress</option><option>Resolved</option></select></div></div><div className="cx-field"><label htmlFor="cx-resolution">Action taken / resolution</label><textarea id="cx-resolution" rows={3} maxLength={5000} required={review.reviewStatus === 'Resolved'} value={review.followUp.resolution} disabled={!!busy} onChange={event => setReview(value => ({ ...value, followUp: { ...value.followUp, resolution: event.target.value } }))} placeholder="What was done, and what was the outcome?" /></div></div>}
    {deliveries.length > 0 && <details className="cx-delivery-details"><summary>Email notifications</summary>{deliveries.map(delivery => <div key={delivery._id}><span>{delivery.to}<small>{delivery.lastError}</small></span>{badge(delivery.status)}</div>)}{deliveries.some(delivery => delivery.status === 'failed') && <button type="button" className="cx-text-button" disabled={!!busy} onClick={() => void retry()}><RefreshCw size={14} />Retry failed notifications</button>}</details>}
    {error && <div className="cx-error" role="alert">{error}</div>}<footer className="cx-dialog-footer"><button className="cx-button secondary" type="button" onClick={onClose} disabled={!!busy}>Close</button><button className="cx-button" disabled={!!busy}>{busy === 'save' ? <Loader2 size={16} className="cx-spin" /> : <Check size={16} />}{busy === 'save' ? 'Saving…' : 'Save review'}</button></footer></form></div></DialogContent></Dialog>;
}
