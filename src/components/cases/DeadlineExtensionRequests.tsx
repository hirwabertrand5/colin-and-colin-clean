import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog';
import { applyApprovedDeadlineExtension, decideDeadlineExtension, listDeadlineExtensions, sendDeadlineExtension, EXTENSION_RISK_STATEMENT, type DeadlineExtensionRequest } from '../../services/deadlineExtensionService';
import type { WorkflowInstance } from '../../services/workflowInstanceService';
import { formatWorkDateTime } from '../../utils/workflowDeadline';
import './deadline-extension-requests.css';

const inputClass = 'mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100';
const buttonClass = 'rounded-md border border-gray-300 px-3 py-2 text-sm font-medium disabled:cursor-wait disabled:opacity-50 dark:border-gray-600';
const primaryClass = `${buttonClass} bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900`;

export function useDeadlineExtensions(caseId: string, enabled: boolean) {
  const [items, setItems] = useState<DeadlineExtensionRequest[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    if (!enabled) return;
    const current = ++revision.current;
    setLoading(true);
    try { const data = await listDeadlineExtensions(caseId); if (revision.current === current) { setItems(data); setError(''); } }
    catch (failure: any) { if (revision.current === current) setError(failure.message); }
    finally { if (revision.current === current) setLoading(false); }
  }, [caseId, enabled]);
  useEffect(() => {
    setItems([]); void refresh();
    const focus = () => void refresh();
    window.addEventListener('focus', focus);
    const timer = enabled ? window.setInterval(focus, 30000) : undefined;
    return () => { revision.current++; window.removeEventListener('focus', focus); window.clearInterval(timer); };
  }, [refresh]);
  const update = (item: DeadlineExtensionRequest) => {
    revision.current++; setLoading(false);
    setItems(current => [item, ...current.filter(existing => existing._id !== item._id)]); setError('');
  };
  return { items, error, loading, refresh, update };
}

function Summary({ item, deadlineLabel = 'Current deadline' }: { item: Pick<DeadlineExtensionRequest, 'caseNo' | 'matterName' | 'stepTitle' | 'previousDueAt'>; deadlineLabel?: string }) {
  return <dl className="grid gap-3 rounded-md bg-gray-50 p-4 text-sm dark:bg-gray-900">
    <div><dt className="font-semibold">Matter</dt><dd className="mt-1 break-words">{item.caseNo} · {item.matterName}</dd></div>
    <div><dt className="font-semibold">Task for extension</dt><dd className="mt-1 break-words">{item.stepTitle}</dd></div>
    <div><dt className="font-semibold">{deadlineLabel}</dt><dd className="mt-1">{formatWorkDateTime(item.previousDueAt)}</dd></div>
  </dl>;
}

export function RequestDeadlineExtensionDialog({ caseId, caseNo, matterName, step, onClose, onSent }: {
  caseId: string; caseNo: string; matterName: string; step: WorkflowInstance['steps'][number];
  onClose: () => void; onSent: (item: DeadlineExtensionRequest) => void;
}) {
  const [reason, setReason] = useState(''), [date, setDate] = useState('');
  const [confirmed, setConfirmed] = useState(false), [saving, setSaving] = useState(false), [error, setError] = useState('');
  return <Dialog open onOpenChange={open => { if (!open && !saving) onClose(); }}><DialogContent className="deadline-extension-dialog" overlayClassName="deadline-extension-overlay" onEscapeKeyDown={event => { if (saving) event.preventDefault(); }} onPointerDownOutside={event => { if (saving) event.preventDefault(); }}>
    <DialogTitle>Request for extension of time</DialogTitle>
    <DialogDescription>The Managing Director, Managing Partner or Executive Assistant will review your request. Your deadline changes after approval is applied.</DialogDescription>
    <form className="space-y-4" onSubmit={async event => {
      event.preventDefault(); if (saving) return;
      const next = new Date(date);
      if (!Number.isFinite(+next) || +next <= Date.now() || (step.dueAt && +next <= Date.parse(step.dueAt))) { setError('Choose a future date and time later than the current deadline.'); return; }
      setSaving(true); setError('');
      try { const item = await sendDeadlineExtension(caseId, step.stepKey, { reason: reason.trim(), newDueAt: next.toISOString(), riskConfirmed: confirmed }); onSent(item); toast.success('Extension request sent for approval.'); onClose(); }
      catch (failure: any) { setError(failure.message); }
      finally { setSaving(false); }
    }}>
      <Summary item={{ caseNo, matterName, stepTitle: step.title, previousDueAt: step.dueAt || '' }} />
      <label className="block text-sm font-semibold">Reason<textarea className={inputClass} value={reason} onChange={event => setReason(event.target.value)} rows={3} required maxLength={4000} disabled={saving} placeholder="Explain why additional time is needed." /></label>
      <label className="block text-sm font-semibold">Timeline — proposed date and time<input type="datetime-local" className={inputClass} value={date} onChange={event => setDate(event.target.value)} required disabled={saving} /></label>
      <fieldset className="rounded-md border border-gray-200 p-4 dark:border-gray-600"><legend className="px-1 text-sm font-semibold">Risk assessment</legend><label className="deadline-extension-risk text-sm leading-6"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} required disabled={saving} /><span>{EXTENSION_RISK_STATEMENT}</span></label></fieldset>
      <p className="text-xs text-gray-500 dark:text-gray-400">This request covers only this Key Action. Other Key Action deadlines will stay as scheduled.</p>
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      <div className="deadline-extension-actions justify-end"><button type="button" className={buttonClass} disabled={saving} onClick={onClose}>Cancel</button><button className={primaryClass} disabled={saving || !reason.trim() || !date || !confirmed}>{saving ? 'Sending…' : 'Confirm and send request'}</button></div>
    </form>
  </DialogContent></Dialog>;
}

export function DeadlineExtensionRequests({ items, error, loading, manager, userId, disabled, onRetry, onUpdated, onWorkflowChanged }: {
  items: DeadlineExtensionRequest[]; error: string; loading: boolean; manager: boolean; userId: string; disabled: boolean;
  onRetry: () => void; onUpdated: (item: DeadlineExtensionRequest) => void; onWorkflowChanged: (workflow: WorkflowInstance) => void;
}) {
  const [selectedId, setSelectedId] = useState(''), [confirmed, setConfirmed] = useState(false), [note, setNote] = useState('');
  const [saving, setSaving] = useState(''), [failure, setFailure] = useState('');
  const [params, setParams] = useSearchParams(), opened = useRef('');
  const selected = items.find(item => item._id === selectedId);
  const close = () => {
    setSelectedId('');
    if (params.has('deadlineRequest')) { const next = new URLSearchParams(params); next.delete('deadlineRequest'); setParams(next, { replace: true }); }
  };
  const open = (item: DeadlineExtensionRequest) => { setSelectedId(item._id); setConfirmed(false); setNote(''); setFailure(''); };
  useEffect(() => {
    const id = params.get('deadlineRequest') || '';
    if (!id) { opened.current = ''; return; }
    const item = items.find(item => item._id === id);
    if (item && opened.current !== id) { opened.current = id; open(item); }
  }, [items, params]);
  const change = async (item: DeadlineExtensionRequest, decision: 'apply' | 'grant' | 'reject' | 'use') => {
    if (saving || disabled) return;
    setSaving(item._id); setFailure('');
    try {
      const result = decision === 'use' ? await applyApprovedDeadlineExtension(item) : await decideDeadlineExtension(item, { decision, reason: note.trim(), riskConfirmed: confirmed });
      onUpdated(result.request);
      if (result.request.status === 'applied') onWorkflowChanged(result.workflow);
      close();
      toast.success(decision === 'use' || decision === 'apply' ? 'Approved deadline applied.' : decision === 'grant' ? 'Requester notified. One-use access approved.' : 'Request rejected. Requester notified.');
    } catch (error: any) { setFailure(error.message); }
    finally { setSaving(''); }
  };
  const active = items.filter(item => item.active && !item.isStale), history = items.filter(item => !item.active || item.isStale);
  const row = (item: DeadlineExtensionRequest) => <div key={item._id} className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 py-3 text-sm dark:border-gray-700">
    <div className="min-w-0"><p className="font-medium break-words">{item.stepTitle}</p><p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{manager ? `${item.requesterName} · ` : ''}{item.isStale ? 'Needs a new request' : item.status === 'approved' ? 'Approved — ready to apply' : item.status === 'pending' ? 'Awaiting approval' : item.status === 'applied' ? 'Deadline applied' : item.status === 'rejected' ? 'Rejected' : 'Superseded'} · {formatWorkDateTime(item.proposedDueAt)}</p></div>
    <button type="button" className={buttonClass} onClick={() => open(item)}>{manager && item.status === 'pending' && !item.isStale ? 'Review request' : 'View request'}</button>
  </div>;
  if (!items.length && !error) return null;
  return <section aria-label="Deadline extension requests" className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
    <div className="flex items-center justify-between gap-2"><h3 className="font-semibold">Deadline extension requests{active.length ? ` (${active.length})` : ''}</h3><button type="button" className="text-xs underline" disabled={loading} onClick={onRetry}>Refresh requests</button></div>
    {error && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">{error} <button type="button" className="underline" onClick={onRetry}>Retry</button></p>}
    {active.map(row)}
    {history.length > 0 && <details className="mt-2"><summary className="cursor-pointer text-sm text-gray-500 dark:text-gray-400">Request history ({history.length})</summary>{history.map(row)}</details>}
    <Dialog open={Boolean(selected)} onOpenChange={value => { if (!value && !saving) close(); }}><DialogContent className="deadline-extension-dialog" overlayClassName="deadline-extension-overlay" onEscapeKeyDown={event => { if (saving) event.preventDefault(); }} onPointerDownOutside={event => { if (saving) event.preventDefault(); }}>
      <DialogTitle>Request for extension of time</DialogTitle><DialogDescription>Review the proposed timeline and risk assessment before deciding.</DialogDescription>
      {selected && <div className="space-y-4">
        <Summary item={selected} deadlineLabel="Deadline when requested" />
        <p className="text-sm"><strong>Status:</strong> {selected.isStale ? 'New request needed' : selected.status === 'approved' ? 'Approved — ready to apply' : selected.status === 'pending' ? 'Awaiting approval' : selected.status === 'applied' ? 'Deadline applied' : selected.status === 'rejected' ? 'Rejected' : 'Superseded'}</p>
        <dl className="space-y-3 text-sm"><div><dt className="font-semibold">Requested by</dt><dd>{selected.requesterName} · {formatWorkDateTime(selected.createdAt)}</dd></div><div><dt className="font-semibold">Reason</dt><dd className="whitespace-pre-wrap break-words">{selected.reason}</dd></div><div><dt className="font-semibold">Timeline</dt><dd>{formatWorkDateTime(selected.proposedDueAt)}</dd></div><div><dt className="font-semibold">Risk assessment</dt><dd className="mt-1 leading-6">{selected.riskStatement}</dd></div></dl>
        {selected.decidedByName && <p className="text-sm">Decision by {selected.decidedByName} · {formatWorkDateTime(selected.decidedAt)}{selected.decisionReason ? ` · ${selected.decisionReason}` : ''}</p>}
        {selected.appliedAt && <p className="text-sm">Applied by {selected.appliedByName} · {formatWorkDateTime(selected.appliedAt)}</p>}
        {selected.isStale && <p role="status" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">This proposal is no longer current. The deadline or workflow changed, the action completed, or the proposed date passed. Submit a new request if an extension is still needed.</p>}
        {manager && selected.status === 'pending' && <>
          <label className="deadline-extension-risk text-sm"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} disabled={Boolean(saving)} /><span>I confirm the risk assessment and approve the proposed timeline for this Key Action.</span></label>
          <label className="block text-sm">Decision note <span className="text-gray-500">(required for rejection)</span><textarea className={inputClass} value={note} onChange={event => setNote(event.target.value)} rows={2} maxLength={4000} disabled={Boolean(saving)} /></label>
          <p className="text-xs text-gray-500 dark:text-gray-400">Apply now changes this Key Action immediately. Allow requester gives them one-use access to apply the exact approved date.</p>
          <div className="deadline-extension-actions"><button className={primaryClass} disabled={Boolean(saving) || disabled || !confirmed || selected.isStale} onClick={() => void change(selected, 'apply')}>{saving ? 'Saving…' : 'Approve and apply now'}</button><button className={buttonClass} disabled={Boolean(saving) || disabled || !confirmed || selected.isStale} onClick={() => void change(selected, 'grant')}>Approve — allow requester</button><button className={`${buttonClass} text-red-700 dark:text-red-300`} disabled={Boolean(saving) || disabled || !note.trim()} onClick={() => void change(selected, 'reject')}>Reject request</button></div>
        </>}
        {selected.status === 'approved' && selected.requesterId === userId && !selected.isStale && <button className={primaryClass} disabled={Boolean(saving) || disabled} onClick={() => void change(selected, 'use')}>{saving ? 'Applying…' : 'Apply approved extension'}</button>}
        {failure && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{failure}</p>}
      </div>}
    </DialogContent></Dialog>
  </section>;
}
