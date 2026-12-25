import ContributionBadge from '../ui/ContributionBadge';
import { useEffect, useMemo, useRef, useState } from 'react';
import { OptimisticMutationQueue } from '../../utils/optimisticMutationQueue';
import { CalendarPlus, Pencil, Plus, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  getWorkflowForCase,
  completeWorkflowStep,
  reopenWorkflowStep,
  amendWorkflowStepDeadline,
  revokeWorkflowStepDeadlineAmendment,
  getCaseEarnedFees,
  addWorkflowStep,
  updateWorkflowStep,
  deleteWorkflowStep,
  CaseEarnedFees,
  WorkflowInstance,
  DeadlineAmendmentMode,
} from '../../services/workflowInstanceService';
import { getWorkflowTemplateById, WorkflowTemplate } from '../../services/workflowService';
import {
  formatDeadlineDateTime,
  getUrgencyClass,
  getKeyActionDeadlineClock,
  formatWorkDateTime,
  isStepWorkDone,
  toDateTimeLocalValue,
} from '../../utils/workflowDeadline';
import { orderWorkflowSteps } from '../../utils/workflowOrder';
import { formatWorkflowMoney as formatMoney } from '../../utils/workflowFormat';
import { canAmendMatterDeadlines } from '../../services/deadlineExtensionService';
import { DeadlineExtensionRequests, RequestDeadlineExtensionDialog, useDeadlineExtensions } from './DeadlineExtensionRequests';

type Props = {
  caseId: string;
  canCompleteSteps: boolean;
  canToggleActions: boolean;
  canUpload: boolean;
  onWorkflowChanged?: (workflow?: WorkflowInstance) => void | Promise<void>;
  currentUserName?: string;
  currentUserEmail?: string;
  currentUserRole?: string;
  currentUserId?: string;
  matterName?: string;
  caseNo?: string;
  /** Kept for backwards-compatible callers; ticking stays in the Overview. */
  onOpenCaseManagement?: (stepKey?: string) => void;
};

export default function CaseWorkflowTab({ caseId, canCompleteSteps, canToggleActions, canUpload, onWorkflowChanged, currentUserName, currentUserEmail, currentUserRole, currentUserId, matterName, caseNo, onOpenCaseManagement }: Props) {
  void canUpload;
  void canToggleActions;
  void onOpenCaseManagement;
  const [wf, setWf] = useState<WorkflowInstance | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [busyKey, setBusyKey] = useState<string>('');
  const [pendingKeys, setPendingKeys] = useState<Set<string>>(new Set());
  const [template, setTemplate] = useState<WorkflowTemplate | null>(null);
  const [earned, setEarned] = useState<CaseEarnedFees | null>(null);
  const earnedRequest = useRef(0);
  const workflowRequest = useRef(0);

  const canAmendDeadlines = canAmendMatterDeadlines(currentUserRole);
  const extensions = useDeadlineExtensions(caseId, canCompleteSteps || canAmendDeadlines);
  const [requestOpenFor, setRequestOpenFor] = useState('');
  const [amendOpenFor, setAmendOpenFor] = useState<string>('');
  const [amendDate, setAmendDate] = useState<string>('');
  const [amendReason, setAmendReason] = useState<string>('');
  const [amendMode, setAmendMode] = useState<DeadlineAmendmentMode>('standard');
  const [revokeReason, setRevokeReason] = useState<string>('');

  // ---- Case Key Actions (edited on this matter only) ----
  // `addOpenFor` holds the stageKey of the stage whose "Add Key Action" form is
  // open; `editOpenFor` holds the stepKey of the Key Action being edited.
  // Edits and deletes apply to THIS case only and never touch the template.
  const [addOpenFor, setAddOpenFor] = useState<string>('');
  const [addTitle, setAddTitle] = useState<string>('');
  const [addPosition, setAddPosition] = useState<string>('');
  const [addPercentage, setAddPercentage] = useState<string>('');
  const [editOpenFor, setEditOpenFor] = useState<string>('');
  const [editTitle, setEditTitle] = useState<string>('');
  const [editStage, setEditStage] = useState<string>('');
  const [editPosition, setEditPosition] = useState<string>('');
  const [editPercentage, setEditPercentage] = useState<string>('');
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string>('');
  const workflowChanged = useRef(onWorkflowChanged);
  workflowChanged.current = onWorkflowChanged;
  const refreshEarnedRef = useRef<(() => Promise<void>) | null>(null);
  const mutationQueue = useRef<OptimisticMutationQueue<WorkflowInstance> | null>(null);
  const createMutationQueue = () => new OptimisticMutationQueue<WorkflowInstance>({
    change: (workflow, keys) => { setWf(workflow); setBusyKey(keys[0] || ''); setPendingKeys(new Set(keys)); },
    settled: workflow => { void workflowChanged.current?.(workflow); void refreshEarnedRef.current?.(); },
    failed: message => setErr(message),
  });
  if (!mutationQueue.current) mutationQueue.current = createMutationQueue();

  useEffect(() => {
    if (!pendingKeys.size && !busyKey) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [pendingKeys.size, busyKey]);

  const load = async () => {
    const request = ++workflowRequest.current;
    setLoading(true);
    setErr('');
    try {
      const data = await getWorkflowForCase(caseId);
      if (request !== workflowRequest.current) return;
      if (data) mutationQueue.current?.reset(data);
      setWf(data);
      void refreshEarned();
      if (data?.templateId) {
        try {
          const t = await getWorkflowTemplateById(String(data.templateId));
          if (request === workflowRequest.current) setTemplate(t);
        } catch {
          if (request === workflowRequest.current) setTemplate(null);
        }
      } else {
        setTemplate(null);
      }
    } catch (e: any) {
      if (request !== workflowRequest.current) return;
      setErr(e.message || 'Failed to load workflow');
      setWf(null);
      setTemplate(null);
    } finally {
      if (request === workflowRequest.current) setLoading(false);
    }
  };

  const refreshEarned = async () => {
    const request = ++earnedRequest.current;
    try {
      const data = await getCaseEarnedFees(caseId);
      if (request === earnedRequest.current) setEarned(data);
    } catch {
      // Earned-fee projection is best-effort; never block the workflow tab on it.
    }
  };
  refreshEarnedRef.current = refreshEarned;

  // Queued saves are safe to combine. Only the older, direct edit/revoke
  // requests need to finish before another mutation can be enqueued.
  const directSavePending = busyKey.startsWith('edit:') || busyKey.startsWith('revoke:');

  const notifyWorkflowChanged = (workflow?: WorkflowInstance) => {
    void onWorkflowChanged?.(workflow);
    void refreshEarned();
  };

  // Stage metadata from the template — used as a fallback so percentages / titles
  // render even for workflow instances created before percentages existed.
  const stageMetaByKey = useMemo(() => {
    const map = new Map<string, { title?: string; percentage?: number }>();
    for (const stage of template?.stages || []) {
      map.set(String(stage.key || ''), {
        title: stage.title || stage.name,
        percentage: stage.percentage,
      });
    }
    return map;
  }, [template]);

  const stageTitleOf = (step: { stageKey?: string; stageTitle?: string }): string => {
    if (step.stageTitle) return step.stageTitle;
    // Never fall back to the raw stage key (e.g. "BR2_INTAKE_KYC") in the UI.
    return stageMetaByKey.get(String(step.stageKey || ''))?.title || 'Stage';
  };
  const keyActionValues = useMemo(() => {
    const values = new Map<string, NonNullable<CaseEarnedFees['keyActions']>[number]>();
    for (const action of earned?.keyActions || []) if (!values.has(String(action.key))) values.set(String(action.key), action);
    return values;
  }, [earned?.keyActions]);
  const keyActionValueOf = (stepKey: string) => keyActionValues.get(String(stepKey));

  useEffect(() => {
    if (!mutationQueue.current) mutationQueue.current = createMutationQueue();
    load();
    return () => {
      workflowRequest.current++; earnedRequest.current++;
      mutationQueue.current?.detach({
        settled: workflow => { if (location.pathname === `/cases/${caseId}`) void workflowChanged.current?.(workflow); },
        failed: message => toast.error(message),
      });
      mutationQueue.current = null;
    };
    // eslint-disable-next-line
  }, [caseId]);

  const onCompleteStep = (stepKey: string) => {
    if (!canCompleteSteps || !wf || directSavePending || stepKey.startsWith('pending:')) return;
    setErr('');
    const doneAt = new Date().toISOString();
    mutationQueue.current?.enqueue({
      key: `complete:${stepKey}`,
      apply: current => ({ ...current, steps: current.steps.map(step => step.stepKey === stepKey
        ? { ...step, status: 'Done', doneAt: step.doneAt || doneAt, completedAt: undefined } : step) }),
      save: () => completeWorkflowStep(caseId, stepKey),
    });
  };

  const onReopenStep = (stepKey: string) => {
    if (!canCompleteSteps || !wf || directSavePending || stepKey.startsWith('pending:')) return;
    setErr('');
    mutationQueue.current?.enqueue({
      key: `complete:${stepKey}`,
      apply: current => ({ ...current, status: 'Active', currentStepKey: stepKey,
        steps: current.steps.map(step => step.stepKey === stepKey
          ? { ...step, status: 'In Progress', doneAt: undefined, completedAt: undefined, submittedAt: undefined, reviewedAt: undefined, carriedWork: undefined } : step) }),
      save: () => reopenWorkflowStep(caseId, stepKey),
    });
  };

  const onAmendDeadline = (stepKey: string) => {
    if (!canAmendDeadlines || !wf || directSavePending || stepKey.startsWith('pending:')) return;
    const step = wf.steps.find(item => item.stepKey === stepKey);
    const selected = new Date(amendDate);
    if (!step?.dueAt || !amendDate || !Number.isFinite(selected.getTime())) { setErr('Please choose a valid deadline.'); return; }
    const newDueAt = selected.toISOString(), reason = amendReason, mode = amendMode;
    const selectedDate = amendDate;
    setErr(''); setAmendOpenFor(''); setAmendDate(''); setAmendReason(''); setAmendMode('standard');
    mutationQueue.current?.enqueue({
      key: `amend:${stepKey}`,
      apply: current => {
        const ordered = orderWorkflowSteps(current.steps, template);
        const index = ordered.findIndex(item => item.stepKey === stepKey);
        const target = ordered[index];
        if (!target?.dueAt) return current;
        const delta = Date.parse(newDueAt) - Date.parse(target.dueAt);
        const downstream = new Set(ordered.slice(index + 1).map(item => item.stepKey));
        return { ...current, steps: current.steps.map(item => {
          if (item.stepKey === stepKey) return { ...item, dueAt: newDueAt, extensionHistory: [...(item.extensionHistory || []), {
            previousDueAt: item.dueAt!, newDueAt, days: Math.round(delta / 86400000 * 100) / 100,
            reason, grantedBy: currentUserName || 'You', grantedAt: new Date().toISOString(), mode,
          }] };
          const fixed = (item.extensionHistory || []).some(record => record.revoked !== true && record.mode === 'fixed');
          if (mode === 'fixed' || !downstream.has(item.stepKey) || fixed) return item;
          return { ...item, ...(item.startAt ? { startAt: new Date(Date.parse(item.startAt) + delta).toISOString() } : {}),
            ...(item.dueAt ? { dueAt: new Date(Date.parse(item.dueAt) + delta).toISOString() } : {}) };
        }) };
      },
      save: () => amendWorkflowStepDeadline(caseId, stepKey, newDueAt, reason, mode),
      onFailure: () => { setAmendOpenFor(stepKey); setAmendDate(selectedDate); setAmendReason(reason); setAmendMode(mode); },
    });
  };

  const onRevokeAmendment = async (stepKey: string, recordIndex: number) => {
    if (!canAmendDeadlines || busyKey) return;
    try {
      setBusyKey(`revoke:${stepKey}:${recordIndex}`);
      setErr('');
      const updated = await revokeWorkflowStepDeadlineAmendment(caseId, stepKey, recordIndex, revokeReason);
      mutationQueue.current?.reset(updated);
      setWf(updated);
      notifyWorkflowChanged(updated);
      setRevokeReason('');
    } catch (e: any) {
      setErr(e.message || 'Failed to revoke amendment');
    } finally {
      setBusyKey('');
    }
  };

  // ---- Case Key Action handlers ----
  // These add/edit/delete a Key Action on THIS matter only; the workflow
  // template is never touched. After each mutation we re-sync the instance and
  // earned fees so the checklist, progress and values stay consistent.
  // An edited Key Action keeps the normal lifecycle (tick / complete, reopen,
  // amend deadline) exactly like any other Key Action.
  const resetAddForm = () => {
    setAddOpenFor('');
    setAddTitle('');
    setAddPosition('');
    setAddPercentage('');
  };

  const openAddForm = (stageKey: string) => {
    setEditOpenFor('');
    setConfirmDeleteKey('');
    setAddOpenFor((current) => (current === stageKey ? '' : stageKey));
    setAddTitle('');
    setAddPosition('');
    setAddPercentage('');
  };

  const parsePercentageInput = (raw: string): number | undefined => {
    const cleaned = raw.trim().replace(/%$/, '').trim();
    if (!/^\d+(\.\d+)?$/.test(cleaned)) return undefined;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : undefined;
  };

  const onSubmitAdd = async (stageKey: string) => {
    if (!canCompleteSteps) return;
    const title = addTitle.trim();
    if (!title) {
      setErr('Enter a title for the new Key Action.');
      return;
    }
    // Percentage is mandatory: it drives progress, fees earned and contract value.
    const percentage = parsePercentageInput(addPercentage);
    if (percentage === undefined || percentage <= 0 || percentage > 100) {
      setErr('Enter a Key Action percentage above 0% (max 100%). It is mandatory.');
      return;
    }
    const position = addPosition.trim() === '' ? undefined : Number(addPosition);
    if (position !== undefined && (!Number.isInteger(position) || position < 1)) {
      setErr('Position must be a whole number of 1 or more.');
      return;
    }
    if (!wf || directSavePending) return;
    const stage = wf.steps.filter(step => step.stageKey === stageKey).sort((a, b) => a.order - b.order);
    const insertAt = position === undefined ? stage.length : Math.min(stage.length, position - 1);
    const before = stage[insertAt - 1], after = stage[insertAt];
    const order = before && after ? (before.order + after.order) / 2 : before ? before.order + 1 : after ? after.order - 1 : 1;
    const first = stage[0];
    const pendingStep: WorkflowInstance['steps'][number] = {
      stepKey: `pending:${crypto.randomUUID()}`, title, stageKey, percentage, order, customOrder: order, custom: true,
      status: 'Not Started', stageTitle: first?.stageTitle || stageMetaByKey.get(stageKey)?.title,
      stageOrder: first?.stageOrder, stagePercentage: first?.stagePercentage || stageMetaByKey.get(stageKey)?.percentage,
      startAt: first?.startAt, dueAt: first?.dueAt, slaMinutes: first?.slaMinutes, slaText: first?.slaText, actions: [], outputs: [],
    };
    const originalPosition = addPosition, originalPercentage = addPercentage;
    setErr(''); resetAddForm();
    mutationQueue.current?.enqueue({
      key: `add:${pendingStep.stepKey}`,
      apply: current => ({ ...current, steps: [...current.steps, pendingStep] }),
      save: () => addWorkflowStep(caseId, { title, stageKey, percentage, ...(position !== undefined ? { position: position - 1 } : {}) }),
      onFailure: () => { setAddOpenFor(stageKey); setAddTitle(title); setAddPosition(originalPosition); setAddPercentage(originalPercentage); },
    });
  };

  const openEditForm = (step: WorkflowInstance['steps'][number]) => {
    setAddOpenFor('');
    setConfirmDeleteKey('');
    setEditOpenFor(step.stepKey);
    setEditTitle(step.title || '');
    setEditStage(String(step.stageKey || ''));
    setEditPercentage(
      typeof step.percentage === 'number' && Number.isFinite(step.percentage) ? String(step.percentage) : ''
    );
    // Pre-fill the current 1-based position within its stage. Every step in a
    // stage shares the same stageOrder, so ordering by `order` gives the
    // within-stage sequence.
    const stageKey = String(step.stageKey || '');
    const withinStage =
      (wf?.steps || [])
        .filter((s) => String(s.stageKey || '') === stageKey)
        .sort((a, b) => a.order - b.order)
        .findIndex((s) => s.stepKey === step.stepKey) + 1;
    setEditPosition(withinStage > 0 ? String(withinStage) : '');
  };

  const resetEditForm = () => {
    setEditOpenFor('');
    setEditTitle('');
    setEditStage('');
    setEditPosition('');
    setEditPercentage('');
  };

  const onSubmitEdit = async (stepKey: string, originalStageKey: string) => {
    if (!canCompleteSteps || busyKey) return;
    const title = editTitle.trim();
    if (!title) {
      setErr('Enter a title for this Key Action.');
      return;
    }
    // Percentage stays mandatory so the lifecycle never loses this action's weight.
    const percentage = parsePercentageInput(editPercentage);
    if (percentage === undefined || percentage <= 0 || percentage > 100) {
      setErr('Enter a Key Action percentage above 0% (max 100%). It is mandatory.');
      return;
    }
    const position = editPosition.trim() === '' ? undefined : Number(editPosition);
    if (position !== undefined && (!Number.isInteger(position) || position < 1)) {
      setErr('Position must be a whole number of 1 or more.');
      return;
    }
    try {
      setBusyKey(`edit:${stepKey}`);
      setErr('');
      const targetStage = editStage.trim() || originalStageKey;
      const updated = await updateWorkflowStep(caseId, stepKey, {
        title,
        stageKey: targetStage,
        percentage,
        ...(position !== undefined ? { position: position - 1 } : {}),
      });
      mutationQueue.current?.reset(updated);
      setWf(updated);
      notifyWorkflowChanged(updated);
      resetEditForm();
    } catch (e: any) {
      setErr(e.message || 'Failed to update Key Action.');
    } finally {
      setBusyKey('');
    }
  };

  const onConfirmDelete = (stepKey: string) => {
    if (!canCompleteSteps || !wf || directSavePending || stepKey.startsWith('pending:')) return;
    setErr(''); setConfirmDeleteKey('');
    if (editOpenFor === stepKey) resetEditForm();
    mutationQueue.current?.enqueue({
      key: `delete:${stepKey}`,
      apply: current => ({ ...current, steps: current.steps.filter(step => step.stepKey !== stepKey) }),
      save: () => deleteWorkflowStep(caseId, stepKey),
    });
  };

  const templatePill = !wf?.templateId ? null : (
    <div className="inline-flex items-center gap-2 rounded-full border border-gray-200 bg-gray-50 px-3 py-1 text-xs text-gray-700">
      <span className="font-semibold">Workflow</span>
      <span className="text-gray-700">{template?.matterType || template?.name || 'Template'}</span>
      <span className="text-gray-400">•</span>
      <span className="font-mono text-gray-500">{String(wf.templateId).slice(-8)}</span>
    </div>
  );

  if (loading && !wf) return <div className="py-8 text-gray-500">Loading workflow...</div>;
  if (err && !wf) return <div role="alert" className="py-4 text-red-700 bg-red-50 border border-red-100 rounded px-4">{err}</div>;
  if (!wf) return <div className="py-8 text-gray-500">No workflow found for this case.</div>;

  // The template is the canonical stage sequence. This keeps the checklist's
  // visible order and its sequential lock in sync even when an older instance
  // carries stale stage-order values.
  const steps = orderWorkflowSteps(wf.steps, template);
  // The API is authoritative, but calculate the same sequential gate locally
  // so the next permitted Key Action is obvious before a user clicks it.
  // Existing completed/out-of-order records remain readable; only an unticked
  // action with unfinished work before it is locked.
  const earlierPendingByStepKey = new Map<string, WorkflowInstance['steps'][number]>();
  let earlierPending: WorkflowInstance['steps'][number] | null = null;
  for (const step of steps) {
    if (!isStepWorkDone(step) && earlierPending) earlierPendingByStepKey.set(step.stepKey, earlierPending);
    if (!isStepWorkDone(step) && !earlierPending) earlierPending = step;
  }

  /**
   * The workflow template is authoritative for the shape of the checklist: its
   * stages run in template order and each stage owns the Key Actions (steps)
   * that belong to it, in template order. Grouping the instance steps this way
   * keeps the Overview tab reading exactly like the workflow template — stage by
   * stage, each stage followed by its own Key Actions — instead of one flat list.
   *
   * Nothing is dropped: any instance step whose stage is missing from the
   * template (or has no stage at all) is kept in a trailing group so no work
   * disappears from the checklist.
   */
  const stageGroups = (() => {
    const templateStages = [...(template?.stages || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const grouped = new Map<string, { key: string; title: string; order: number; percentage: number | null; steps: typeof steps }>();

    for (const stage of templateStages) {
      const key = String(stage.key || '');
      if (!key) continue;
      grouped.set(key, {
        key,
        title: String(stage.title || stage.name || key),
        order: Number(stage.order ?? 0),
        percentage: typeof stage.percentage === 'number' ? stage.percentage : null,
        steps: [],
      });
    }

    const orphans: typeof steps = [];
    for (const step of steps) {
      const stageKey = String(step.stageKey || '');
      const group = grouped.get(stageKey);
      if (group) {
        group.steps.push(step);
      } else {
        orphans.push(step);
      }
    }

    const ordered = Array.from(grouped.values()).sort((a, b) => a.order - b.order);
    // Only render a stage heading when the stage actually owns Key Actions, so
    // an empty stage never appears as a blank section.
    const populated = ordered.filter((stage) => stage.steps.length > 0);
    const unassigned = orphans.length
      ? [{ key: '__unassigned__', title: 'Additional Key Actions', order: Number.MAX_SAFE_INTEGER, percentage: null, steps: orphans }]
      : [];
    const groups = [...populated, ...unassigned];
    if (steps.some((step) => step.addedFromIndependentTask)) {
      for (const group of groups) {
        group.percentage = Math.round(group.steps.reduce((sum, step) => sum + (step.percentage || 0), 0) * 100) / 100;
      }
    }
    return groups;
  })();

  const totalStages = stageGroups.length;

  // Journey helpers: these drive the "where does the workflow start, where is it
  // now and where does it end" summary. They are presentation only - every value
  // comes from the same instance/template data the stage cards already render.
  // Progress reflects WORK DONE (ticked), not approval - so the journey and the
  // stage bars move the moment a Key Action is ticked, exactly like the tick.
  const completedSteps = steps.filter((s) => isStepWorkDone(s)).length;
  const overallPercent = steps.length ? Math.round((completedSteps / steps.length) * 100) : 0;
  const currentStepRef = steps.find(s => !isStepWorkDone(s)) || steps.find(s => s.stepKey === wf.currentStepKey) || null;
  const currentStageIndex = currentStepRef
    ? stageGroups.findIndex((group) => group.key === String(currentStepRef.stageKey || ''))
    : -1;
  const stageState = (stageGroup: (typeof stageGroups)[number], stageIndex: number) => {
    if (stageGroup.steps.length > 0 && stageGroup.steps.every((s) => isStepWorkDone(s))) return 'done';
    if (stageIndex === currentStageIndex) return 'current';
    if (stageGroup.steps.some((s) => s.status === 'In Progress' || s.status === 'Awaiting Review' || s.status === 'Awaiting Approval')) {
      return 'current';
    }
    return 'upcoming';
  };

  return (
    <div className="space-y-4">
      {err && <div role="alert" className="py-4 text-red-700 bg-red-50 border border-red-100 rounded px-4">{err}</div>}
      <DeadlineExtensionRequests items={extensions.items} error={extensions.error} loading={extensions.loading} manager={canAmendDeadlines} userId={currentUserId || ''} disabled={Boolean(busyKey)} onRetry={() => void extensions.refresh()} onUpdated={extensions.update} onWorkflowChanged={updated => {
        mutationQueue.current?.reset(updated); setWf(updated); notifyWorkflowChanged(updated); void extensions.refresh();
      }} />
      {requestOpenFor && wf.steps.some(step => step.stepKey === requestOpenFor) && <RequestDeadlineExtensionDialog
        key={requestOpenFor} caseId={caseId} caseNo={caseNo || ''} matterName={matterName || ''}
        step={wf.steps.find(step => step.stepKey === requestOpenFor)!} onClose={() => setRequestOpenFor('')}
        onSent={item => { extensions.update(item); void extensions.refresh(); }} />}
      {pendingKeys.size > 0 && <div role="status" aria-live="polite" className="text-xs text-gray-500 dark:text-gray-400">Syncing {pendingKeys.size === 1 ? 'change' : `${pendingKeys.size} changes`} in background…</div>}
      {/* Earned fees — contract value × workflow completion, productivity formula (TPA × timeliness × quality) */}
      <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-5">
        <div className="flex items-center justify-between mb-3">
          <div>
            <div className="text-sm font-semibold text-gray-900 dark:text-gray-100">Earned Fees</div>
            <div className="text-xs text-gray-500 dark:text-gray-400">
              Completed Key Actions are valued from the contract and capped by Paid invoice collections before TPA, timeliness and quality.
            </div>
            <div className="hidden">
              Contract value × workflow completed, then TPA × Timeliness × Quality per team member
            </div>
          </div>
          <div className="text-right">
            <div className="text-xs text-gray-500 dark:text-gray-400">Eligible collected value</div>
            <div className="text-lg font-semibold text-gray-900 dark:text-gray-100">
              {formatMoney(earned?.earnedValue, earned?.currency)}
            </div>
          </div>
        </div>

        {(earned?.missingKeyActionPercentages?.length || 0) > 0 && (
          <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
            {earned?.missingKeyActionPercentages?.length} Key Action percentage{earned?.missingKeyActionPercentages?.length === 1 ? '' : 's'} missing. Those actions remain worth 0 until a percentage is set in the workflow.
          </div>
        )}
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center rounded-full border border-gray-200 bg-gray-50 px-3 py-1 text-xs font-semibold text-gray-700 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-300">
            Matter Quality Score:{' '}
            {earned?.qualityScore == null ? '_' : `${earned.qualityScore}%`}
          </span>
          {earned?.qualityScoredBy ? (
            <span className="inline-flex items-center rounded-full border border-gray-200 bg-gray-50 px-3 py-1 text-xs text-gray-600 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-300">
              Recorded by {earned.qualityScoredBy}
            </span>
          ) : (
            <span className="inline-flex items-center rounded-full border border-gray-200 bg-gray-50 px-3 py-1 text-xs text-gray-500 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-400">
              Not yet scored - earned fees render '_' until the Quality Score is entered.
            </span>
          )}
        </div>


        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 mb-4">
          <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 p-3">
            <div className="text-xs uppercase tracking-wider text-gray-500 dark:text-gray-400">Contract Value</div>
            <div className="mt-1 text-base font-semibold text-gray-900 dark:text-gray-100">
              {formatMoney(earned?.contractValue, earned?.currency)}
            </div>
          </div>
          <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 p-3">
            <div className="text-xs uppercase tracking-wider text-gray-500 dark:text-gray-400">Workflow Completed</div>
            <div className="mt-1 text-base font-semibold text-gray-900 dark:text-gray-100">
              {earned?.completedPercent ?? 0}%
            </div>
            <div className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
              {earned?.completedKeyActions ?? 0} completed Key Action{earned?.completedKeyActions === 1 ? '' : 's'} weighted by percentage
            </div>
          </div>
          <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 p-3">
            <div className="text-xs uppercase tracking-wider text-gray-500 dark:text-gray-400">Completed Action Value</div>
            <div className="mt-1 text-base font-semibold text-gray-900 dark:text-gray-100">
              {formatMoney(earned?.completedValue, earned?.currency)}
            </div>
            <div className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
              Progress value covered so far
            </div>
          </div>
          <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 p-3">
            <div className="text-xs uppercase tracking-wider text-gray-500 dark:text-gray-400">Collected / Eligible</div>
            <div className="mt-1 text-base font-semibold text-gray-900 dark:text-gray-100">
              {formatMoney(earned?.earnedValue, earned?.currency)}
            </div>
            <div className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
              Paid: {formatMoney(earned?.collectedAmount, earned?.currency)}{Number(earned?.collectedAmount || 0) <= 0 ? ' — staff earnings remain 0' : ''}
            </div>
          </div>
          <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 p-3">
            <div className="text-xs uppercase tracking-wider text-gray-500 dark:text-gray-400">Staff Earned Fees</div>
            <div className="mt-1 text-base font-semibold text-gray-900 dark:text-gray-100">
              {earned?.staffEarnedTotal == null ? '_' : formatMoney(earned.staffEarnedTotal, earned.currency)}
            </div>
            <div className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">Earned by the assigned members</div>
          </div>
          <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 p-3">
            <div className="text-xs uppercase tracking-wider text-gray-500 dark:text-gray-400">Remaining Firm Fee</div>
            <div className="mt-1 text-base font-semibold text-gray-900 dark:text-gray-100">
              {earned?.firmFee == null ? '_' : formatMoney(earned.firmFee, earned.currency)}
            </div>
            <div className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">Eligible collected value after staff earned fees</div>
          </div>
        </div>

        {earned && earned.team.length > 0 ? (
          <div className="overflow-hidden border border-gray-200 dark:border-gray-700 rounded-lg">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 dark:bg-gray-900 text-left text-xs uppercase tracking-wider text-gray-500 dark:text-gray-400">
                <tr>
                  <th className="px-3 py-2 font-medium">Role</th>
                  <th className="px-3 py-2 font-medium">Team member</th>
                  <th className="px-3 py-2 text-right font-medium">TPA</th>
                  <th className="px-3 py-2 text-right font-medium">Timeliness</th>
                  <th className="px-3 py-2 text-right font-medium">Quality</th>
                  <th className="px-3 py-2 text-right font-medium">Collected base</th>
                  <th className="px-3 py-2 text-right font-medium">Earned fee</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                {earned.team.map((member) => {
                  const fee = member.earnedFee;
                  const noScores = member.timelinessScore == null && member.qualityScore == null;
                  return (
                    <tr key={member.key} className="bg-white dark:bg-gray-800">
                      <td className="px-3 py-2 text-gray-600 dark:text-gray-300">{member.role}</td>
                      <td className="px-3 py-2 font-medium text-gray-900 dark:text-gray-100">
                        <div className="flex flex-wrap items-center gap-2">
                          <span>{member.name}</span>
                          {member.isCurrentAssignment === false ? (
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-700 dark:text-slate-300">Handover record</span>
                          ) : null}
                          {member.isIndependentContributor ? (
                            <ContributionBadge kind="independent" />
                          ) : null}
                        </div>
                        {member.isCurrentAssignment === false && <div className="mt-1 text-xs font-normal text-gray-500 dark:text-gray-400">Completed work and earned fee retained.</div>}
                        {member.isIndependentContributor && <div className="mt-1 text-xs font-normal text-blue-700 dark:text-blue-300">Delegated Key Actions: {member.performedKeyActions || 0} performed · {member.completedKeyActions || 0} completed</div>}
                      </td>
                      <td
                        className="px-3 py-2 text-right text-gray-600 dark:text-gray-300"
                        title={
                          member.tpaSource === 'none'
                            ? 'No user record matches this team member. Set their role in Users & Access so their TPA applies.'
                            : undefined
                        }
                      >
                        {member.tpaPercent > 0 ? `${member.tpaPercent}%` : '_'}
                      </td>
                      <td className="px-3 py-2 text-right text-gray-600 dark:text-gray-300">
                        {member.timelinessScore != null ? `${member.timelinessScore}%` : '_'}
                      </td>
                      <td className="px-3 py-2 text-right text-gray-600 dark:text-gray-300">
                        {member.qualityScore != null ? `${member.qualityScore}%` : '_'}{(member.pendingQualityActions || 0) > 0 && <div className="text-xs text-amber-700">{member.pendingQualityActions} action(s) awaiting quality review</div>}
                      </td>
                      <td className="px-3 py-2 text-right text-gray-600 dark:text-gray-300">
                        {formatMoney(member.taskFeeCollected, earned.currency)}
                      </td>
                      <td
                        className="px-3 py-2 text-right font-semibold text-gray-900 dark:text-gray-100"
                        title={noScores ? 'Timeliness/quality not scored yet — earned fee renders _ until the scores are entered.' : ''}
                      >
                        {fee != null ? formatMoney(fee, earned.currency) : '_'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="text-xs text-gray-500 dark:text-gray-400">
            No team assignments yet — assign an initiator, reviewer and approver to this matter to see earned fees.
          </div>
        )}
      </div>

      {/* Journey header — answers at a glance: where does the workflow start,
          which stage am I in, and where does it end. */}
      <div className="overflow-hidden rounded-xl border border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-800">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-gray-200 px-5 py-4 dark:border-gray-700">
          <div className="min-w-0">
            <div className="text-xs font-semibold uppercase tracking-[0.16em] text-gray-500 dark:text-gray-400">
              Workflow journey
            </div>
            <h3 className="mt-1 text-lg font-semibold text-gray-900 dark:text-gray-100">
              {currentStepRef ? currentStepRef.title : wf.status === 'Completed' ? 'Workflow completed' : 'Workflow not started yet'}
            </h3>
            <div className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              {wf.status === 'Completed'
                ? 'All Key Actions are done.'
                : currentStepRef
                  ? `Current Key Action • ${stageTitleOf(currentStepRef)}${currentStepRef.dueAt ? ` • due ${formatDeadlineDateTime(currentStepRef.dueAt)}` : ''}`
                  : 'No Key Action is in progress yet.'}
            </div>
          </div>
          <div className="flex items-center gap-4">
            <div className="text-right">
              <div className="text-xs uppercase tracking-wider text-gray-500 dark:text-gray-400">Overall progress</div>
              <div className="text-2xl font-semibold text-gray-900 dark:text-gray-100">{overallPercent}%</div>
            </div>
            <div className="h-10 w-px bg-gray-200 dark:bg-gray-700" />
            <div className="text-right">
              <div className="text-xs uppercase tracking-wider text-gray-500 dark:text-gray-400">Stages</div>
              <div className="text-2xl font-semibold text-gray-900 dark:text-gray-100">
                {stageGroups.filter((group) => group.steps.length > 0 && group.steps.every((s) => isStepWorkDone(s))).length}
                <span className="text-base font-normal text-gray-500 dark:text-gray-400"> / {totalStages}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Stage rail: scrollable on small screens, one node per stage in order. */}
        <div className="overflow-x-auto px-5 py-4">
          <ol className="flex min-w-max items-start gap-0">
            {stageGroups.map((stageGroup, stageIndex) => {
              const state = stageState(stageGroup, stageIndex);
              const done = stageGroup.steps.filter((s) => isStepWorkDone(s)).length;
              const isLast = stageIndex === stageGroups.length - 1;
              return (
                <li key={stageGroup.key} className="flex items-start">
                  <div className="flex w-40 shrink-0 flex-col items-center px-2 text-center">
                    <span
                      className={[
                        'inline-flex h-9 w-9 items-center justify-center rounded-full text-xs font-semibold border-2 transition-colors',
                        state === 'done'
                          ? 'border-emerald-600 bg-emerald-600 text-white'
                          : state === 'current'
                            ? 'border-gray-900 bg-gray-900 text-white ring-4 ring-gray-900/10 dark:border-gray-100 dark:bg-gray-100 dark:text-gray-900'
                            : 'border-gray-300 bg-white text-gray-400 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-500',
                      ].join(' ')}
                      title={`Stage ${stageIndex + 1} of ${totalStages}`}
                    >
                      {state === 'done' ? '✓' : stageIndex + 1}
                    </span>
                    <span
                      className={[
                        'mt-2 line-clamp-2 text-xs font-medium leading-tight',
                        state === 'upcoming' ? 'text-gray-400 dark:text-gray-500' : 'text-gray-900 dark:text-gray-100',
                      ].join(' ')}
                      title={stageGroup.title}
                    >
                      {stageGroup.title}
                    </span>
                    <span className="mt-1 text-[11px] text-gray-500 dark:text-gray-400">
                      {done}/{stageGroup.steps.length} done
                    </span>
                  </div>
                  {!isLast ? (
                    <span
                      className={[
                        'mt-[18px] h-0.5 w-6 shrink-0 rounded-full',
                        state === 'done' ? 'bg-emerald-500' : 'bg-gray-200 dark:bg-gray-700',
                      ].join(' ')}
                    />
                  ) : null}
                </li>
              );
            })}
          </ol>
        </div>

        <div className="border-t border-gray-200 px-5 py-3 dark:border-gray-700">{templatePill}</div>
      </div>

      {stageGroups.map((stageGroup, stageIndex) => {
        const stageDone = stageGroup.steps.filter((s) => isStepWorkDone(s)).length;
        const state = stageState(stageGroup, stageIndex);
        const stagePercent = stageGroup.steps.length ? Math.round((stageDone / stageGroup.steps.length) * 100) : 0;
        const stageWindow = stageGroup.steps.length
          ? `${formatDeadlineDateTime(stageGroup.steps[0]?.startAt)} → ${formatDeadlineDateTime(
              stageGroup.steps[stageGroup.steps.length - 1]?.dueAt
            )}`
          : '';
        return (
        <section
          key={stageGroup.key}
          className={[
            'overflow-hidden rounded-xl border bg-white dark:bg-gray-800',
            state === 'current'
              ? 'border-gray-900 ring-2 ring-gray-900/5 dark:border-gray-400 dark:ring-gray-400/10'
              : 'border-gray-200 dark:border-gray-700',
            state === 'upcoming' ? 'opacity-90' : '',
          ].join(' ')}
        >
          {/* Stage header — the visual boundary: what this stage is, when it
              runs, how far it has got, and what it is worth. */}
          <header
            className={[
              'flex flex-wrap items-center justify-between gap-4 border-b px-5 py-4',
              state === 'current'
                ? 'border-gray-200 bg-gray-50 dark:border-gray-700 dark:bg-gray-900/40'
                : 'border-gray-200 bg-gray-50/60 dark:border-gray-700 dark:bg-gray-900/30',
            ].join(' ')}
          >
            <div className="flex min-w-0 items-start gap-3">
              <span
                className={[
                  'mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                  state === 'done'
                    ? 'bg-emerald-600 text-white'
                    : state === 'current'
                      ? 'bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900'
                      : 'bg-gray-200 text-gray-500 dark:bg-gray-700 dark:text-gray-400',
                ].join(' ')}
              >
                {state === 'done' ? '✓' : stageIndex + 1}
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold uppercase tracking-[0.16em] text-gray-500 dark:text-gray-400">
                    Stage {stageIndex + 1} of {totalStages}
                  </span>
                  {state === 'current' ? (
                    <span className="inline-flex items-center rounded-full bg-gray-900 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white dark:bg-gray-100 dark:text-gray-900">
                      Current
                    </span>
                  ) : null}
                  {state === 'done' ? (
                    <span className="inline-flex items-center rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                      Completed
                    </span>
                  ) : null}
                </div>
                <h4 className="mt-0.5 text-base font-semibold text-gray-900 dark:text-gray-100" title={stageGroup.title}>
                  {stageGroup.title}
                </h4>
                {stageWindow ? (
                  <div className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">{stageWindow}</div>
                ) : null}
              </div>
            </div>
            <div className="flex items-center gap-4">
              {stageGroup.percentage != null ? (
                <span className="inline-flex items-center rounded-full border border-gray-300 bg-white px-3 py-1 text-xs font-semibold text-gray-700 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-300">
                  {stageGroup.percentage}% of matter fee
                </span>
              ) : null}
              {canCompleteSteps ? (
                <button
                  type="button"
                  onClick={() => openAddForm(stageGroup.key)}
                  disabled={directSavePending}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 transition hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-700"
                  title="Add a Key Action to this stage on this matter only (it will not change the workflow template)"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Key Action
                </button>
              ) : null}
              <div className="w-40">
                <div className="flex items-center justify-between text-xs text-gray-600 dark:text-gray-400">
                  <span>
                    {stageDone} of {stageGroup.steps.length} Key Actions
                  </span>
                  <span className="font-semibold">{stagePercent}%</span>
                </div>
                <div className="mt-1 h-1.5 w-full rounded-full bg-gray-200 dark:bg-gray-700">
                  <div
                    className="h-1.5 rounded-full bg-emerald-500 transition-all"
                    style={{ width: `${stagePercent}%` }}
                  />
                </div>
              </div>
            </div>
          </header>
          {canCompleteSteps && addOpenFor === stageGroup.key ? (
            <div className="border-b border-gray-200 bg-gray-50 px-5 py-4 dark:border-gray-700 dark:bg-gray-900/40">
              <div className="flex flex-col gap-3 md:flex-row md:items-end">
                <div className="flex-1">
                  <label className="mb-1 block text-xs font-medium text-gray-700 dark:text-gray-300">
                    New Key Action <span className="text-red-600 dark:text-red-400">*</span>
                  </label>
                  <input
                    value={addTitle}
                    onChange={(e) => setAddTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void onSubmitAdd(stageGroup.key);
                      }
                    }}
                    required
                    aria-required="true"
                    placeholder="Describe the Key Action to add to this stage"
                    className="w-full rounded border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:ring-2 focus:ring-gray-400 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
                  />
                </div>
                <div className="md:w-40">
                  <label className="mb-1 block text-xs font-medium text-gray-700 dark:text-gray-300">
                    Percentage <span className="text-red-600 dark:text-red-400">*</span>
                  </label>
                  <input
                    value={addPercentage}
                    onChange={(e) => setAddPercentage(e.target.value)}
                    type="number"
                    min={0.01}
                    max={100}
                    step="any"
                    required
                    aria-required="true"
                    placeholder="e.g. 10"
                    className="w-full rounded border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:ring-2 focus:ring-gray-400 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
                  />
                </div>
                <div className="md:w-40">
                  <label className="mb-1 block text-xs font-medium text-gray-700 dark:text-gray-300">
                    Position in stage (optional)
                  </label>
                  <input
                    value={addPosition}
                    onChange={(e) => setAddPosition(e.target.value)}
                    type="number"
                    min={1}
                    placeholder={`1–${stageGroup.steps.length + 1}`}
                    className="w-full rounded border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:ring-2 focus:ring-gray-400 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={resetAddForm}
                    className="inline-flex items-center gap-1.5 rounded border border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-white dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-800"
                  >
                    <X className="h-4 w-4" />
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void onSubmitAdd(stageGroup.key)}
                    disabled={directSavePending || addTitle.trim() === '' || addPercentage.trim() === ''}
                    className="inline-flex items-center gap-1.5 rounded bg-gray-900 px-3 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-60 dark:bg-gray-100 dark:text-gray-900 dark:hover:bg-white"
                  >
                    Add Key Action
                  </button>
                </div>
              </div>
              <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                Added to this matter only — the workflow template is not changed. Percentage is mandatory: it drives
                progress, fees earned and contract value like every other Key Action. Leave the position blank to add
                it to the end of the stage.
              </p>
            </div>
          ) : null}
          <div className="space-y-4 p-4">
              {stageGroup.steps.map((s, actionIndex) => {
        // Work is ticked in workflow order. Review and approval remain separate
        // in Case Management once the Initiator has recorded the work.
        const isTicked = isStepWorkDone(s);
        const isCompleted = s.status === 'Completed';
        const blockedBy = !isTicked ? earlierPendingByStepKey.get(s.stepKey) : undefined;

        // Deadline clock: ticks down live while the Key Action is open, and
        // FREEZES the moment its work is done — the countdown becomes a fixed
        // "Done on time"/"Done … late" and the color locks at that moment, so a
        // cleared Key Action never keeps counting or shifting color.
        const deadlineClock = getKeyActionDeadlineClock(s);

        const extensionHistory = Array.isArray(s.extensionHistory) ? s.extensionHistory : [];
        const latestExtension = extensionHistory[extensionHistory.length - 1];

        const tooltipMessage = isTicked
          ? 'Click to reopen Key Action'
          : blockedBy
            ? `Complete "${blockedBy.title}" first`
            : 'Click to mark Key Action as done';

        const keyActionValue = keyActionValueOf(s.stepKey);

        return (
        <div
          key={s.stepKey}
          className={[
            'flex overflow-hidden rounded-lg border bg-white dark:bg-gray-800',
            isTicked
              ? 'border-emerald-200 dark:border-emerald-900'
              : s.stepKey === wf.currentStepKey
                ? 'border-gray-900 ring-1 ring-gray-900/5 dark:border-gray-400'
                : 'border-gray-200 dark:border-gray-700',
          ].join(' ')}
        >
          {/* Left status rail — shows at a glance where this Key Action stands. */}
          <div
            className={[
              'w-1.5 shrink-0',
              isTicked
                ? 'bg-emerald-500'
                : s.status === 'In Progress'
                  ? 'bg-gray-900 dark:bg-gray-100'
                  : 'bg-gray-200 dark:bg-gray-700',
            ].join(' ')}
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1 px-5 py-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-gray-900 text-[11px] font-semibold text-white dark:bg-gray-100 dark:text-gray-900">
                  {actionIndex + 1}
                </span>
                <span className="text-xs font-semibold uppercase tracking-[0.14em] text-gray-500 dark:text-gray-400">
                  Key Action {actionIndex + 1} of {stageGroup.steps.length}
                </span>
                <span
                  className={[
                    'inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide',
                    isCompleted
                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                      : isTicked
                        ? 'bg-teal-100 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300'
                        : s.status === 'In Progress'
                          ? 'bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900'
                          : 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300',
                  ].join(' ')}
                >
                  {isCompleted ? s.completionBasis === 'review' && !s.approvedAt ? 'Completed (reviewed)' : 'Completed (approved)' : s.status}
                </span>
                {s.custom === true ? (
                  <span
                    className="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-gray-700 dark:bg-gray-700 dark:text-gray-300"
                    title="Added on this matter only — not part of the workflow template"
                  >
                    {s.addedFromIndependentTask ? 'Additional Key Action' : 'Case-specific'}
                  </span>
                ) : s.overridden === true ? (
                  <span
                    className="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-gray-700 dark:bg-gray-700 dark:text-gray-300"
                    title="Edited on this matter only — the workflow template is unchanged"
                  >
                    Edited for this case
                  </span>
                ) : null}
                {typeof s.percentage === 'number' && Number.isFinite(s.percentage) ? (
                  <span
                    className="inline-flex items-center rounded-full border border-gray-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-gray-700 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-300"
                    title={`Worth ${s.percentage}% of the matter contract value`}
                  >
                    {s.percentage}% of fee
                  </span>
                ) : null}
              </div>
              <div className="mt-1.5 font-semibold text-gray-900 dark:text-gray-100">{s.title}</div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold ${getUrgencyClass(
                    deadlineClock.color
                  )}`}
                  title={s.dueAt ? `${s.carriedWork ? 'Uses the original workflow submission. ' : ''}Due: ${formatDeadlineDateTime(s.dueAt)}` : 'No due date'}
                >
                  {deadlineClock.countdown}
                </span>
                {deadlineClock.finishedAt ? (
                  <span className="text-xs text-gray-500 dark:text-gray-400">
                    {s.carriedWork ? 'Original submission' : s.submittedAt ? 'Submitted' : 'Work finished'}: {formatWorkDateTime(deadlineClock.finishedAt)}
                  </span>
                ) : null}
                {s.dueAt ? (
                  <span className="text-xs text-gray-500 dark:text-gray-400">Due {formatDeadlineDateTime(s.dueAt)}</span>
                ) : null}
                {s.slaMinutes ? (
                  <span className="text-xs text-gray-500 dark:text-gray-400">Duration: {Math.round(s.slaMinutes / 60)}h</span>
                ) : s.slaText ? (
                  <span className="text-xs text-gray-500 dark:text-gray-400">Duration: {s.slaText}</span>
                ) : null}
                {latestExtension ? (
                  <span
                    className="inline-flex rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800"
                    title={
                      `Extension granted${latestExtension.days ? ` ${latestExtension.days > 0 ? `+${latestExtension.days}` : latestExtension.days}d` : ''}` +
                      `${latestExtension.reason ? ` • ${latestExtension.reason}` : ''}` +
                      `${latestExtension.grantedBy ? ` • by ${latestExtension.grantedBy}` : ''}` +
                      `${latestExtension.newDueAt ? ` • due ${formatDeadlineDateTime(latestExtension.newDueAt)}` : ''}`
                    }
                  >
                    Extension granted: {latestExtension.days > 0 ? '+' : ''}
                    {latestExtension.days}d
                  </span>
                ) : null}
              </div>
            </div>

            {/* Action zone: amendment + complete/reopen, grouped so the tick is
                always the last thing the eye lands on. */}
            <div className="flex shrink-0 items-center gap-2">
              {canCompleteSteps ? (
                <>
                  <button
                    type="button"
                    onClick={() => openEditForm(s)}
                    disabled={Boolean(busyKey) || s.stepKey.startsWith('pending:')}
                    className="inline-flex items-center gap-1 rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 transition hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
                    title="Edit this Key Action on this matter only (template unchanged). Works even when ticked or completed — status and ticks are kept."
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditOpenFor('');
                      setConfirmDeleteKey((current) => (current === s.stepKey ? '' : s.stepKey));
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 transition hover:bg-red-50 dark:border-red-700 dark:bg-gray-800 dark:text-red-300 dark:hover:bg-red-900/30"
                    title="Delete this Key Action from this matter only (template unchanged)"
                    disabled={directSavePending || s.stepKey.startsWith('pending:')}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete
                  </button>
                </>
              ) : null}
              {(canAmendDeadlines || canCompleteSteps) && !isCompleted && Boolean(s.dueAt) && (
                <button
                  type="button"
                  onClick={() => {
                    if (!canAmendDeadlines) { setRequestOpenFor(s.stepKey); return; }
                    if (amendOpenFor === s.stepKey) {
                      setAmendOpenFor('');
                      setAmendDate('');
                    } else {
                      setAmendOpenFor(s.stepKey);
                      setAmendDate(toDateTimeLocalValue(s.dueAt));
                    }
                  }}
                  className="inline-flex items-center gap-2 px-3 py-2 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 rounded"
                  title={canAmendDeadlines ? 'Amend deadline' : 'Request an extension of time'}
                  disabled={directSavePending || s.stepKey.startsWith('pending:') || (!canAmendDeadlines && extensions.items.some(item => item.stepKey === s.stepKey && item.active && !item.isStale))}
                >
                  <CalendarPlus className="w-4 h-4" />
                  {canAmendDeadlines ? 'Amend' : extensions.items.some(item => item.stepKey === s.stepKey && item.active && !item.isStale) ? 'Extension requested' : 'Request extension'}
                </button>
              )}

              {canCompleteSteps && (
                <button
                  disabled={pendingKeys.has(`complete:${s.stepKey}`) || s.stepKey.startsWith('pending:') || directSavePending || Boolean(blockedBy)}
                  onClick={() => {
                    // Clicking a ticked Key Action reopens it; clicking an
                    // unticked one records the work as done. The tick state is
                    // "work done", which includes 'Done' - not just 'Completed'.
                    if (isTicked) {
                      onReopenStep(s.stepKey);
                    } else {
                      onCompleteStep(s.stepKey);
                    }
                  }}
                  className="flex items-center justify-center w-10 h-10 rounded-lg bg-green-50 dark:bg-gray-700 border-2 border-green-600 dark:border-green-400 shadow-sm hover:shadow-md transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                  title={tooltipMessage}
                >
                  {isTicked ? (
                    <div className="w-6 h-6 bg-green-500 rounded flex items-center justify-center border-2 border-green-700 shadow-sm">
                      <svg className="w-4 h-4 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                      </svg>
                    </div>
                  ) : (
                    <div className="w-6 h-6 rounded bg-green-50 dark:bg-gray-600 border-2 border-green-500 dark:border-green-400 shadow-inner" />
                  )}
                </button>
              )}
            </div>
          </div>

          {blockedBy ? (
            <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
              Locked until <span className="font-semibold">{blockedBy.title}</span> is marked done.
            </div>
          ) : null}

          {amendOpenFor === s.stepKey && canAmendDeadlines ? (
                <div className="px-5 py-4 border-b border-gray-200 bg-gray-50">
              <div className="text-sm font-semibold text-gray-900">Amend deadline</div>
              <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">New due date & time</label>
                  <input
                    value={amendDate}
                    onChange={(e) => setAmendDate(e.target.value)}
                    type="datetime-local"
                    className="w-full px-3 py-2 border border-gray-300 rounded bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Amendment mode</label>
                  <select
                    value={amendMode}
                    onChange={(e) => setAmendMode(e.target.value as DeadlineAmendmentMode)}
                    className="w-full px-3 py-2 border border-gray-300 rounded bg-white"
                  >
                    <option value="standard">Standard — shift this + downstream</option>
                    <option value="fixed">Fixed — pin only this key action</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Reason (optional)</label>
                  <input
                    value={amendReason}
                    onChange={(e) => setAmendReason(e.target.value)}
                    placeholder="e.g., Awaiting client documents"
                    className="w-full px-3 py-2 border border-gray-300 rounded bg-white"
                  />
                </div>
              </div>
              <p className="mt-2 text-xs text-gray-500">
                Fixed Deadline pins only this key action. It stays fixed across reloads and recalculations until
                explicitly changed or revoked.
              </p>
              <div className="mt-3 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAmendOpenFor('');
                    setAmendDate('');
                    setAmendReason('');
                    setAmendMode('standard');
                  }}
                  className="px-3 py-2 border border-gray-300 rounded text-gray-700 hover:bg-white"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => onAmendDeadline(s.stepKey)}
                  disabled={busyKey === `amend:${s.stepKey}`}
                  className="px-3 py-2 bg-gray-900 text-white rounded hover:bg-gray-800 disabled:opacity-60"
                >
                  {busyKey === `amend:${s.stepKey}` ? 'Amending…' : 'Amend deadline'}
                </button>
              </div>
            </div>
          ) : null}

          {canCompleteSteps && editOpenFor === s.stepKey ? (
            <div className="px-5 py-4 border-b border-gray-200 bg-gray-50 dark:border-gray-700 dark:bg-gray-900/40">
              <div className="text-sm font-semibold text-gray-900 dark:text-gray-100">Edit Key Action</div>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                Changes apply to this matter only. The workflow template is not changed.
              </p>
              <div className="mt-3 grid grid-cols-1 md:grid-cols-4 gap-3">
                <div className="md:col-span-1">
                  <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">Title</label>
                  <input
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void onSubmitEdit(s.stepKey, s.stageKey);
                      }
                    }}
                    className="w-full px-3 py-2 border border-gray-300 rounded bg-white text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Percentage <span className="text-red-600 dark:text-red-400">*</span>
                  </label>
                  <input
                    value={editPercentage}
                    onChange={(e) => setEditPercentage(e.target.value)}
                    type="number"
                    min={0.01}
                    max={100}
                    step="any"
                    required
                    aria-required="true"
                    placeholder="e.g. 10"
                    className="w-full px-3 py-2 border border-gray-300 rounded bg-white text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">Stage</label>
                  <select
                    value={editStage}
                    onChange={(e) => setEditStage(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded bg-white text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
                  >
                    {(template?.stages || []).map((stage: any) => (
                      <option key={stage.key} value={stage.key}>
                        {stage.title || stage.name || stage.key}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">Position in stage</label>
                  <input
                    value={editPosition}
                    onChange={(e) => setEditPosition(e.target.value)}
                    type="number"
                    min={1}
                    className="w-full px-3 py-2 border border-gray-300 rounded bg-white text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
                  />
                </div>
              </div>
              <div className="mt-3 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={resetEditForm}
                  className="inline-flex items-center gap-1.5 px-3 py-2 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 rounded text-sm"
                >
                  <X className="w-4 h-4" />
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void onSubmitEdit(s.stepKey, s.stageKey)}
                  disabled={Boolean(busyKey)}
                  className="px-3 py-2 bg-gray-900 text-white rounded hover:bg-gray-800 disabled:opacity-60 text-sm"
                >
                  {busyKey === `edit:${s.stepKey}` ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            </div>
          ) : null}

          {canCompleteSteps && confirmDeleteKey === s.stepKey ? (
            <div className="px-5 py-4 border-b border-red-200 bg-red-50 dark:border-red-800 dark:bg-red-950/40">
              <div className="text-sm font-semibold text-red-700 dark:text-red-100">Delete this Key Action?</div>
              <p className="mt-1 text-xs text-red-700 dark:text-red-200">
                “{s.title}” will be removed from this matter only. The workflow template is not changed. This cannot
                be undone.
              </p>
              <div className="mt-3 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDeleteKey('')}
                  className="px-3 py-2 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-white dark:hover:bg-gray-800 rounded text-sm"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void onConfirmDelete(s.stepKey)}
                  disabled={busyKey === `delete:${s.stepKey}`}
                  className="inline-flex items-center gap-1.5 px-3 py-2 bg-red-600 text-white rounded hover:bg-red-700 disabled:opacity-60 text-sm"
                >
                  <Trash2 className="w-4 h-4" />
                  {busyKey === `delete:${s.stepKey}` ? 'Deleting…' : 'Delete Key Action'}
                </button>
              </div>
            </div>
          ) : null}

          {extensionHistory.length > 0 ? (
            <div className="px-5 py-3 border-b border-amber-100 bg-amber-50">
              <div className="text-xs font-semibold uppercase tracking-wide text-amber-900">Extension history</div>
              <div className="mt-2 space-y-2">
                {extensionHistory
                  .map((extension, recordIndex) => ({ extension, recordIndex }))
                  .reverse()
                  .map(({ extension, recordIndex }) => (
                  <div key={`${extension.grantedAt || recordIndex}`} className="text-xs text-amber-900">
                    <span className="font-semibold">
                      {extension.days > 0 ? '+' : ''}
                      {extension.days} day{Math.abs(extension.days) === 1 ? '' : 's'}
                    </span>
                    <span className="ml-1 rounded-full border border-amber-300 px-1.5 py-0.5 font-semibold">
                      {(extension.mode || 'standard') === 'fixed' ? 'Fixed' : 'Standard'}
                    </span>
                    {extension.revoked === true ? (
                      <span className="ml-1 rounded-full border border-gray-400 px-1.5 py-0.5 font-semibold text-gray-600">
                        Revoked
                      </span>
                    ) : null}
                    {extension.previousDueAt && extension.newDueAt ? (
                      <span>
                        {' '}
                        from {formatDeadlineDateTime(extension.previousDueAt)} to {formatDeadlineDateTime(extension.newDueAt)}
                      </span>
                    ) : null}
                    {extension.reason ? <span> • {extension.reason}</span> : null}
                    {extension.grantedBy ? <span> • granted by {extension.grantedBy}</span> : null}
                    {extension.revoked === true && extension.revokedBy ? <span> • revoked by {extension.revokedBy}</span> : null}
                    {extension.revoked !== true && canAmendDeadlines ? (
                      <button
                        type="button"
                        onClick={() => onRevokeAmendment(s.stepKey, recordIndex)}
                        disabled={busyKey === `revoke:${s.stepKey}:${recordIndex}`}
                        className="ml-2 underline hover:no-underline disabled:opacity-60"
                      >
                        {busyKey === `revoke:${s.stepKey}:${recordIndex}` ? 'Revoking…' : 'Revoke'}
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="mt-4 border-t border-gray-100 pt-4 dark:border-gray-700">
            <div className="text-sm text-gray-600 dark:text-gray-400">
              Documents and deliverables are managed in the <span className="font-medium text-gray-900 dark:text-gray-100">Documents</span> tab.
            </div>
          </div>
            </div>
        </div>
          );
          })}
          </div>
        </section>
        );
      })}

    </div>
  );
}

