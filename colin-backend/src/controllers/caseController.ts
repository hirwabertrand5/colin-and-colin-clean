import { Response } from 'express';
import mongoose from 'mongoose';
import Case from '../models/caseModel';
import Prospect from '../models/prospectModel';
import Task from '../models/taskModel';
import User from '../models/userModel';
import CaseTakeRequest from '../models/caseTakeRequestModel';
import { writeAudit } from '../services/auditService';
import { AuthRequest } from '../middleware/authMiddleware';
import { createNotification, findUserByAssigneeString } from '../services/notifyService';
import { notifyMatterParticipants } from '../services/activityNotificationService';

import WorkflowTemplate from '../models/workflowTemplateModel';
import WorkflowInstance from '../models/workflowInstanceModel';
import { withWorkflowPendingCounts } from '../services/workflowPendingService';
import AuditLog from '../models/auditLogModel';
import CaseDocument from '../models/documentModel';
import CaseEvent from '../models/eventModel';
import Invoice from '../models/invoiceModel';
import Notification from '../models/notificationModel';
import ClientReport from '../models/clientReportModel';
import PettyCashExpense from '../models/pettyCashExpenseModel';
import TaskAttachment from '../models/taskAttachmentModel';
import { buildInstanceSteps } from '../utils/workflowCompute';
import { SINGLE_CURRENCY, isRwfCurrency } from '../utils/currency';
import { buildUpdatedInstanceSteps, updateCaseWorkflowProgress } from './workflowController';
import { computeCompletedPercentFromInstance } from '../utils/workflowPercentages';
import { buildYearlySequence } from '../utils/counter';
import { isPublicYellowCase } from '../utils/caseVisibility';
import { resolveDeadlineDateTime } from '../utils/deadlineUtils';
import { canAmendMatterDeadlines } from '../utils/deadlineAmendmentPolicy';
import {
  buildCaseAssignedToDisplay,
  caseMatchesAssigneeCanonical,
  identityMatches,
  normalizeCaseAssignmentsPayload,
  normalizeCaseAssignee,
} from '../utils/caseAssignments';
import { buildCaseAssignmentHandovers } from '../utils/caseAssignmentContinuity';
import { linkCaseToRetainer } from '../services/retainerService';
import { isActiveMatter, isCompletedMatter as isClosedRecord, isTemporarilyClosedMatter } from '../utils/matterLifecycle';
import { canConfigureFeedback } from '../modules/clientExperience/services/feedbackPortalService';

const actorFromReq = (req: AuthRequest) => ({
  actorName: req.user?.name || 'System',
  actorUserId: req.user?.id as string | undefined,
});

const isAdminCaseRole = (role?: string) =>
  role === 'managing_director' ||
  role === 'managing_partner' ||
  role === 'executive_managing_partner' ||
  role === 'senior_partner' ||
  role === 'partner' ||
  role === 'executive_partner' ||
  role === 'associate_partner' ||
  role === 'executive_associate_partner' ||
  role === 'senior_executive_assistant' ||
  role === 'originating_attorney' ||
  role === 'executive_assistant';

const isAssociateLikeRole = (role?: string) =>
  role === 'associate' ||
  role === 'trainee_associate' ||
  role === 'senior_associate' ||
  role === 'intern';

// Intake users may place a prospect in the temporary-matter lifecycle, so
// they must also be able to return that same lifecycle to Intake. This does
// not grant them general case operational-status access.
const canReturnProspectMatterToIntake = (role?: string) =>
  isAdminCaseRole(role) || isAssociateLikeRole(role);

const TAKE_REQUEST_AUDIENCE_ROLES = [
  'managing_director',
  'managing_partner',
  'executive_managing_partner',
  'senior_partner',
  'partner',
  'executive_partner',
  'associate_partner',
  'executive_associate_partner',
  'senior_executive_assistant',
  'executive_assistant',
  'originating_attorney',
  'associate',
  'senior_associate',
  'trainee_associate',
  'intern',
] as const;
const TAKE_REQUEST_LOCK_MINUTES = 15;
const takeRequestExpiry = () => new Date(Date.now() + TAKE_REQUEST_LOCK_MINUTES * 60 * 1000);

const getTakeRequestState = (c: any) => c?.takeRequestState || { status: 'idle' };
const isTakeRequestPending = (c: any) => String(getTakeRequestState(c)?.status || '').trim().toLowerCase() === 'pending';
const isTakeRequestClaimed = (c: any) => String(getTakeRequestState(c)?.status || '').trim().toLowerCase() === 'claimed';
const isTakeRequestExpired = (c: any) => {
  const expiresAt = getTakeRequestState(c)?.lockExpiresAt;
  if (!expiresAt) return false;
  const ms = new Date(expiresAt).getTime();
  return Number.isFinite(ms) ? ms <= Date.now() : false;
};
const canTakeRequestAccess = (c: any) => isPublicYellowCase(c) && !isTakeRequestClaimed(c);

const normalizeIdentity = (value: unknown) => String(value || '').trim().toLowerCase();

/** A former owner may view their retained earnings/work history, never act on new work. */
const caseHasAssignmentHandoverFor = (caseDoc: any, ...identities: Array<string | undefined>) =>
  (Array.isArray(caseDoc?.assignmentHandoverHistory) ? caseDoc.assignmentHandoverHistory : []).some((entry: any) =>
    [entry?.previousAssignee, entry?.nextAssignee].some((assignee) =>
      identities.some((identity) => identity && identityMatches(assignee, identity))
    )
  );

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const canAssociateLikeAccessCase = async (req: AuthRequest, foundCase: any) => {
  if (!isAssociateLikeRole(req.user?.role)) return false;

  if (isPublicYellowCase(foundCase)) return true;

  const meName = normalizeIdentity(req.user?.name);
  const meEmail = normalizeIdentity(req.user?.email);
  if (!meName && !meEmail) return false;

  if (caseMatchesAssigneeCanonical(foundCase, meName) || caseMatchesAssigneeCanonical(foundCase, meEmail)) return true;
  if (caseHasAssignmentHandoverFor(foundCase, req.user?.name, req.user?.email)) return true;

  const tasks = await Task.find({ caseId: foundCase._id }).select('assignee supervisor taskStages').lean();
  return tasks.some((task: any) => {
    const assignee = normalizeIdentity(task?.assignee);
    const supervisor = normalizeIdentity(task?.supervisor);
    const stageMatch = (task?.taskStages || []).some((stage: any) => {
      const staffMember = normalizeIdentity(stage?.staffMember);
      return staffMember && [meName, meEmail].includes(staffMember);
    });
    return [assignee, supervisor].some((value) => value && (value === meName || value === meEmail)) || stageMatch;
  });
};

const canTaskContributorAccessCase = async (req: AuthRequest, foundCase: any) => {
  const meName = normalizeIdentity(req.user?.name);
  const meEmail = normalizeIdentity(req.user?.email);
  if (!meName && !meEmail) return false;

  if (caseMatchesAssigneeCanonical(foundCase, meName) || caseMatchesAssigneeCanonical(foundCase, meEmail)) {
    return true;
  }
  if (caseHasAssignmentHandoverFor(foundCase, req.user?.name, req.user?.email)) return true;

  const tasks = await Task.find({ caseId: foundCase._id }).select('assignee supervisor taskStages').lean();
  return tasks.some((task: any) => {
    const assignee = normalizeIdentity(task?.assignee);
    const supervisor = normalizeIdentity(task?.supervisor);
    const stageMatch = (task?.taskStages || []).some((stage: any) => {
      const staffMember = normalizeIdentity(stage?.staffMember);
      return staffMember && [meName, meEmail].includes(staffMember);
    });
    return [assignee, supervisor].some((value) => value && (value === meName || value === meEmail)) || stageMatch;
  });
};

const parseMoney = (value: unknown): number => {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : 0;
  const n = Number(String(value || '').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

const calculateActionProgress = (steps: any[], plannedAmount: number) => {
  const actions = (steps || []).flatMap((step: any) => (Array.isArray(step.actions) ? step.actions : []));
  const checked = actions.filter((action: any) => Boolean(action?.done)).length;
  const total = actions.length;
  const checklistPercent = total > 0 ? Math.round((checked / total) * 100) : 0;
  const weightedPercent = computeCompletedPercentFromInstance(steps || []);
  const percent = weightedPercent > 0 ? weightedPercent : checklistPercent;
  return { percent, completedAmount: Math.round((plannedAmount * percent) / 100) };
};

const generateCaseNo = () => buildYearlySequence('case', 'CASE');

const gatherTakeRequestRecipients = async (opts: {
  assignedUserName?: string;
  requesterId?: string;
}) => {
  const audienceUsers = await User.find({
    role: { $in: TAKE_REQUEST_AUDIENCE_ROLES as unknown as string[] },
    isActive: { $ne: false },
  })
    .select('_id email')
    .lean();

  const assignedUser = opts.assignedUserName
    ? await findUserByAssigneeString(opts.assignedUserName)
    : null;

  const ids = new Set<string>();

  for (const user of audienceUsers as any[]) {
    if (String(user._id) === String(opts.requesterId || '')) continue;
    ids.add(String(user._id));
  }

  if (assignedUser?._id && String(assignedUser._id) !== String(opts.requesterId || '')) {
    ids.add(String(assignedUser._id));
  }

  return {
    userIds: Array.from(ids),
  };
};

const buildMatterTaskStages = (caseRecord: any, dueDate: string, assignedAt = new Date()): any[] => {
  const caseAssignments = caseRecord?.caseAssignments || {};
  const initiator = String(caseAssignments?.initiator || caseRecord?.assignedTo || '').trim();
  const reviewer = String(caseAssignments?.reviewer || '').trim();
  const signer = String(caseAssignments?.signerApprover || '').trim();
  const dueAt = resolveDeadlineDateTime(dueDate);

  return [
    {
      role: 'Initiator',
      staffMember: initiator,
      sequence: 1,
      required: true,
      assignedAt,
      dueAt,
      status: 'Assigned',
      completedAt: undefined,
      timelinessScore: null,
      qualityScore: null,
      qualityApplicable: true,
      supervisorReviewer: reviewer || signer || '',
      tpaUsed: null,
      potentialAllocation: null,
      earnedRevenue: null,
      notes: '',
    },
    {
      role: 'Reviewer',
      staffMember: reviewer,
      sequence: 2,
      required: true,
      assignedAt,
      dueAt,
      status: 'Assigned',
      completedAt: undefined,
      timelinessScore: null,
      qualityScore: null,
      qualityApplicable: true,
      supervisorReviewer: signer || initiator || '',
      tpaUsed: null,
      potentialAllocation: null,
      earnedRevenue: null,
      notes: '',
    },
    {
      role: 'Signer/Approver',
      staffMember: signer,
      sequence: 3,
      required: true,
      assignedAt,
      dueAt,
      status: 'Assigned',
      completedAt: undefined,
      timelinessScore: null,
      qualityScore: null,
      qualityApplicable: true,
      supervisorReviewer: reviewer || initiator || '',
      tpaUsed: null,
      potentialAllocation: null,
      earnedRevenue: null,
      notes: '',
    },
  ];
};

/**
 * Propagate a case-level Initiator/Reviewer/Signer-Approver change across the
 * whole workflow. The staff dashboards and the Firm Reports earnings
 * attribution read the staged task stages, so a re-assignment on the Edit
 * Case form must reach them too. Completed stages keep the member who
 * actually did the work so historical earnings are never rewritten.
 */
const propagateCaseAssignmentsToTasks = async (
  caseId: any,
  assignments: { initiator?: string; reviewer?: string; signerApprover?: string },
  options: { reassignedBy?: string; reassignedAt?: Date } = {}
) => {
  const initiator = normalizeCaseAssignee(assignments.initiator);
  const reviewer = normalizeCaseAssignee(assignments.reviewer);
  const signer = normalizeCaseAssignee(assignments.signerApprover);

  const staffByRole: Record<string, string> = {
    Initiator: initiator,
    Reviewer: reviewer,
    'Signer/Approver': signer,
  };
  const supervisorByRole: Record<string, string> = {
    Initiator: reviewer || signer,
    Reviewer: signer || initiator,
    'Signer/Approver': reviewer || initiator,
  };

  const tasks = await Task.find({ caseId }).select('title status taskStages assignee supervisor');
  for (const task of tasks as any[]) {
    let dirty = false;

    if (Array.isArray(task.taskStages)) {
      for (const stage of task.taskStages) {
        const roleKey = String(stage?.role || '').trim();
        const stageOpen = String(stage?.status || '').trim().toLowerCase() !== 'completed';
        if (!roleKey || !stageOpen) continue;

        const nextStaff = staffByRole[roleKey];
        if (nextStaff && normalizeCaseAssignee(stage.staffMember) !== nextStaff) {
          // Do not erase who owned the work before the handover. The stage
          // status, notes, evidence and completed timestamp stay untouched;
          // only its open owner changes.
          stage.assignmentHistory = [
            ...(Array.isArray(stage.assignmentHistory) ? stage.assignmentHistory : []),
            {
              ...(normalizeCaseAssignee(stage.staffMember) ? { previousStaffMember: normalizeCaseAssignee(stage.staffMember) } : {}),
              nextStaffMember: nextStaff,
              reassignedAt: options.reassignedAt || new Date(),
              ...(String(options.reassignedBy || '').trim() ? { reassignedBy: String(options.reassignedBy).trim() } : {}),
            },
          ];
          stage.staffMember = nextStaff;
          dirty = true;
        }
        const nextSupervisor = supervisorByRole[roleKey];
        if (nextSupervisor && normalizeCaseAssignee(stage.supervisorReviewer) !== nextSupervisor) {
          stage.supervisorReviewer = nextSupervisor;
          dirty = true;
        }
      }
    }

    // The auto-created "Matter Assignment" task mirrors the case slots on its
    // top-level assignee/supervisor; completed/closed tasks keep their history.
    const taskOpen = !['completed', 'closed'].includes(String(task.status || '').trim().toLowerCase());
    const isMatterAssignmentTask = String(task.title || '').trim().startsWith('Matter Assignment');
    if (taskOpen && isMatterAssignmentTask) {
      if (initiator && task.assignee !== initiator) {
        task.assignmentHistory = [
          ...(Array.isArray(task.assignmentHistory) ? task.assignmentHistory : []),
          {
            role: 'Assignee',
            ...(normalizeCaseAssignee(task.assignee) ? { previousAssignee: normalizeCaseAssignee(task.assignee) } : {}),
            nextAssignee: initiator,
            reassignedAt: options.reassignedAt || new Date(),
            ...(String(options.reassignedBy || '').trim() ? { reassignedBy: String(options.reassignedBy).trim() } : {}),
          },
        ];
        task.assignee = initiator;
        dirty = true;
      }
      const taskSupervisor = reviewer || signer;
      if (taskSupervisor && task.supervisor !== taskSupervisor) {
        task.assignmentHistory = [
          ...(Array.isArray(task.assignmentHistory) ? task.assignmentHistory : []),
          {
            role: 'Supervisor',
            ...(normalizeCaseAssignee(task.supervisor) ? { previousAssignee: normalizeCaseAssignee(task.supervisor) } : {}),
            nextAssignee: taskSupervisor,
            reassignedAt: options.reassignedAt || new Date(),
            ...(String(options.reassignedBy || '').trim() ? { reassignedBy: String(options.reassignedBy).trim() } : {}),
          },
        ];
        task.supervisor = taskSupervisor;
        dirty = true;
      }
    }

    if (dirty) await task.save();
  }
};

/**
 * The cases list only renders identity, assignment, workflow-progress and
 * deadline information. Free-text blobs (description, client-report draft
 * fields) are never shown there but were being hydrated and shipped on every
 * list load, which is what made the Cases page feel slow.
 */
const CASE_LIST_PROJECTION = {
  description: 0,
  caseSummary: 0,
  caseParties: 0,
  introduction: 0,
  workDone: 0,
  nextAction: 0,
  upcomingMilestone: 0,
  recentDevelopment: 0,
  documentsAdded: 0,
  closing: 0,
  serviceRequested: 0,
  clientInputDecision: 0,
  updateReportDate: 0,
  estimatedDuration: 0,
} as const;

// Only the matter tables request these fields. Dashboard, report and legacy
// callers continue to receive the ordinary /cases representation.
const MATTER_TABLE_PROJECTION = {
  caseNo: 1, parties: 1, assignedTo: 1, caseAssignments: 1, status: 1, createdAt: 1,
  workflow: 1, matterType: 1, caseType: 1, 'legalServicePath.label': 1, workflowStartDate: 1,
  'takeRequestState.status': 1, 'takeRequestState.lockExpiresAt': 1,
  'workflowProgress.status': 1, 'workflowProgress.currentStepKey': 1,
  'workflowProgress.currentStepTitle': 1, 'workflowProgress.currentStepStartAt': 1,
  'workflowProgress.currentStepDueAt': 1, 'workflowProgress.nextDueAt': 1,
  'workflowProgress.currentStepExtension': 1, 'workflowProgress.plannedValue': 1,
  'workflowProgress.completedValue': 1,
} as const;

// Only the Closed Matters view includes prospects awaiting a decision. They
// remain prospects until approval, so they never enter case counts or billing.
const caseListResult = async (req: AuthRequest, cases: any[]) => {
  if (req.query.view === 'active') return withWorkflowPendingCounts(cases.filter(isActiveMatter));
  if (req.query.view === 'temporarily-closed') return withWorkflowPendingCounts(cases.filter(isTemporarilyClosedMatter));
  if (req.query.view !== 'closed') return withWorkflowPendingCounts(cases);
  const closed = cases.filter(isClosedRecord);
  const pendingScope = canConfigureFeedback(req) ? {} : {
    $or: [{ responsiblePartner: req.user!.id }, { responsibleAssociate: req.user!.id }],
  };
  const losses = await Prospect.find({
    stage: 'Non-Converted',
    $or: [
      { convertedToMatters: null, lossReviewStatus: { $in: ['Pending assessment', 'Awaiting approval', 'Returned'] }, ...pendingScope },
      { convertedToMatters: { $in: closed.map(c => c._id) } },
    ],
  }).select('prospectNo clientName responsiblePartner responsibleAssociate createdAt stageCompletedAt lossReviewStatus convertedToMatters')
    .sort({ stageCompletedAt: -1, _id: -1 }).lean();
  const pending = losses.filter(p => !p.convertedToMatters);
  const approved = new Map(losses.filter(p => p.convertedToMatters).map(p => [String(p.convertedToMatters), p.prospectNo]));
  const staffIds = pending.flatMap(p => [p.responsibleAssociate, p.responsiblePartner]).filter((id): id is mongoose.Types.ObjectId => !!id);
  const users = staffIds.length ? await User.find({ _id: { $in: staffIds } }).select('name').lean() : [];
  const names = new Map(users.map(u => [String(u._id), u.name]));
  return [
    ...pending.map(p => ({
      _id: p._id, caseNo: p.prospectNo, prospectNo: p.prospectNo, parties: p.clientName,
      pendingLossStatus: p.lossReviewStatus, createdAt: p.createdAt,
      assignedTo: [names.get(String(p.responsibleAssociate)), names.get(String(p.responsiblePartner))].filter(Boolean).join(' / '),
    })),
    ...closed.map(c => ({ ...c, prospectNo: approved.get(String(c._id)) })),
  ];
};

export const getAllCases = async (req: AuthRequest, res: Response) => {
  try {
    const role = req.user?.role;
    const table = req.query.view === 'active' || req.query.view === 'temporarily-closed' ||
      (req.query.view === 'closed' && req.query.compact === '1');
    const projection = table ? MATTER_TABLE_PROJECTION : CASE_LIST_PROJECTION;
    // Recheck permissions, time-sensitive visibility and pending counts on
    // every read. Express sends a bodyless 304 for a matching private ETag.
    if (table) res.vary('Authorization').set('Cache-Control', 'private, no-cache, must-revalidate');

    if (isAdminCaseRole(role)) {
      const cases = await Case.find({}, projection).sort({ updatedAt: -1 }).lean();
      return res.json(await caseListResult(req, cases));
    }

    const me = (req.user?.name || '').trim();
    const meRegex = me ? new RegExp(escapeRegExp(me), 'i') : null;
    const assignedFilter = meRegex
      ? {
          $or: [
            { assignedTo: meRegex },
            { 'caseAssignments.initiator': meRegex },
            { 'caseAssignments.reviewer': meRegex },
            { 'caseAssignments.signerApprover': meRegex },
            { 'assignmentHandoverHistory.previousAssignee': meRegex },
            { 'assignmentHandoverHistory.nextAssignee': meRegex },
          ],
        }
      : null;

    // These three lookups are independent, so they run together instead of
    // one after the other.
    const [assignedCases, taskCaseIds, yellowCandidates] = await Promise.all([
      me && assignedFilter
        ? Case.find(assignedFilter, projection).sort({ updatedAt: -1 }).lean()
        : Promise.resolve([] as any[]),
      me && role !== 'intern'
        ? Task.distinct('caseId', {
            $or: [{ assignee: me }, { supervisor: me }, { 'taskStages.staffMember': me }],
          })
        : Promise.resolve([] as any[]),
      req.query.view === 'closed' || req.query.view === 'temporarily-closed' ? Promise.resolve([]) : Case.find(
        {
          status: { $nin: ['Closed', 'Temporarily Closed'] },
          'workflowProgress.status': { $ne: 'Completed' },
        },
        projection
      )
        .sort({ updatedAt: -1 })
        .lean(),
    ]);

    const taskCases = taskCaseIds.length
      ? await Case.find({ _id: { $in: taskCaseIds } }, projection).sort({ updatedAt: -1 }).lean()
      : [];
    const yellowCases = yellowCandidates.filter((c: any) => isPublicYellowCase(c));

    // Interns only see cases actually assigned to them plus approaching-deadline
    // (yellow) cases they may request — never all cases or task-only links.
    const isIntern = role === 'intern';

    const map = new Map<string, any>();
    [...assignedCases, ...(isIntern ? [] : taskCases), ...yellowCases].forEach((c: any) => map.set(String(c._id), c));
    return res.json(await caseListResult(req, Array.from(map.values())));
  } catch {
    return res.status(500).json({ message: 'Failed to fetch cases.' });
  }
};

/**
 * A deliberately small, system-wide matter lookup for the Independent Task
 * form. Creating an independent task is available to every authenticated
 * workspace member, so its Related Matter selector must not inherit the
 * assignment-filtered Cases-list visibility rules. The endpoint returns only
 * the fields needed to identify a matter in that selector.
 */
export const getIndependentTaskMatterOptions = async (_req: AuthRequest, res: Response) => {
  try {
    const matters = await Case.find({})
      .select('_id caseNo parties status')
      .sort({ caseNo: 1, _id: 1 })
      .lean();
    return res.json(matters);
  } catch {
    return res.status(500).json({ message: 'Failed to fetch matter options.' });
  }
};

export const createCase = async (req: AuthRequest, res: Response) => {
  try {
    if (!isAdminCaseRole(req.user?.role)) {
      return res.status(403).json({ message: 'Forbidden.' });
    }

    // Single-currency policy: the whole system operates in RWF only.
    const requestedCurrencies = [
      (req.body as any)?.workflowProgress?.plannedValue?.currency,
      (req.body as any)?.workflowProgress?.completedValue?.currency,
      (req.body as any)?.billingSettings?.currency,
    ].filter((v) => String(v ?? '').trim() !== '');
    const badCurrency = requestedCurrencies.find((v) => !isRwfCurrency(v));
    if (badCurrency) {
      return res.status(400).json({ message: 'Only RWF is supported.' });
    }

    const workflowAutomation = (req.body as any)?.workflowAutomation !== false && (req.body as any)?.matterTiming !== 'historical';
    const caseAssignments = normalizeCaseAssignmentsPayload(req.body);
    const caseNo = String((req.body as any)?.caseNo || '').trim() || (await generateCaseNo());
    const requestedRetainerId = String((req.body as any)?.retainerId || '').trim();
    const casePayload: any = { ...(req.body as any) };
    delete casePayload.caseManagement;
    // Retainer membership is applied by the dedicated service after the new
    // case exists. A retainer is a shared subscription, so case creation can
    // never reserve or deduct an amount from it.
    delete casePayload.retainerId;
    delete casePayload.retainerAllocation;
    delete casePayload.retainerSnapshot;
    delete casePayload.billingArrangement;
    const newCase = new Case({
      ...casePayload,
      caseNo,
      ...(caseAssignments ? { caseAssignments, assignedTo: buildCaseAssignedToDisplay({ caseAssignments, assignedTo: (req.body as any)?.assignedTo }) } : {}),
      matterTiming: workflowAutomation ? 'new' : 'historical',
      workflowAutomation,
      ...(workflowAutomation
        ? {}
        : {
            workflowTemplateId: undefined,
            workflowInstanceId: undefined,
            workflowProgress: {
              status: 'Not Started',
              percent: 0,
              plannedValue: {
                amount: parseMoney((req.body as any)?.workflowProgress?.plannedValue?.amount) || undefined,
                currency: SINGLE_CURRENCY,
              },
              completedValue: {
                amount: 0,
                currency: SINGLE_CURRENCY,
              },
            },
          }),
    });

    newCase.set({ feedbackClosurePending: undefined, feedbackClosureAt: undefined });
    if (newCase.matterTiming !== 'historical' && ['closed', 'completed'].includes(String(newCase.status).trim().toLowerCase())) {
      return res.status(400).json({ message: 'Complete the workflow or send completion feedback before closing a new matter.' });
    }

    // Normalize billing settings if provided — currency is always forced to RWF.
    const bs = (req.body as any)?.billingSettings;
    if (bs && typeof bs === 'object') {
      const paymentMode = String(bs.paymentMode || 'postpaid') === 'prepaid' ? 'prepaid' : 'postpaid';
      const currency = SINGLE_CURRENCY;
      const prepaidTotal = Number(bs.prepaidTotal);
      const normalizedPrepaidTotal = Number.isFinite(prepaidTotal) && prepaidTotal > 0 ? prepaidTotal : 0;

      (newCase as any).billingSettings = {
        paymentMode,
        currency,
        prepaidTotal: normalizedPrepaidTotal,
        prepaidRemaining:
          paymentMode === 'prepaid'
            ? Number.isFinite(Number(bs.prepaidRemaining))
              ? Math.max(0, Number(bs.prepaidRemaining))
              : normalizedPrepaidTotal
            : 0,
        accruedUnbilled: Math.max(0, Number(bs.accruedUnbilled) || 0),
      };
    }

    const normalizedWorkflowStartDate =
      resolveDeadlineDateTime((req.body as any)?.workflowStartDate || newCase.workflowStartDate || newCase.createdAt || new Date()) ||
      new Date();
    newCase.workflowStartDate = normalizedWorkflowStartDate;

    await newCase.save();

    if (requestedRetainerId) {
      try {
        const linkedCase: any = await linkCaseToRetainer({
          caseId: String(newCase._id),
          retainerId: requestedRetainerId,
          actor: { name: req.user?.name || 'System', userId: req.user?.id },
        });
        newCase.set(linkedCase.toObject ? linkedCase.toObject() : linkedCase);
      } catch (error) {
        // At this point no workflow, task, invoice or document exists yet, so
        // rolling the case back avoids creating a half-linked matter.
        await Case.findByIdAndDelete(newCase._id);
        throw error;
      }
    }

    // ✅ Initialize workflow instance if workflowTemplateId provided
    const workflowTemplateId = (req.body as any)?.workflowTemplateId;
    // Retained so each workflow Key Action can receive its own staged task.
    let createdWorkflowSteps: any[] = [];
    if (workflowAutomation && workflowTemplateId) {
      const template: any = await WorkflowTemplate.findById(workflowTemplateId).lean();
      if (template) {
        const steps = buildInstanceSteps(template, normalizedWorkflowStartDate);
        createdWorkflowSteps = steps as any[];

        const inst = await WorkflowInstance.create({
          caseId: newCase._id,
          templateId: template._id,
          status: 'Active',
          currentStepKey: steps[0]?.stepKey,
          steps,
        });

        newCase.workflowTemplateId = template._id as any;
        newCase.workflowInstanceId = inst._id as any;
        newCase.matterType = template.matterType;
        // The case label always mirrors the template that actually drives the
        // checklist, so "Suggested Matter Type" can never disagree with the
        // Key Actions shown in the Case Workspace.
        newCase.workflow = template.matterType;
        newCase.caseType = template.caseType;

        const requestedPlannedAmount = parseMoney((req.body as any)?.workflowProgress?.plannedValue?.amount) || parseMoney((req.body as any)?.budget);
        const plannedAmount = requestedPlannedAmount;
        const plannedCurrency = SINGLE_CURRENCY;
        const actionProgress = calculateActionProgress(steps as any[], plannedAmount);
        newCase.workflowProgress = {
          status: 'In Progress',
          percent: actionProgress.percent,
          ...(inst.currentStepKey ? { currentStepKey: inst.currentStepKey } : {}),
          ...(steps[0]?.title ? { currentStepTitle: steps[0].title } : {}),
          ...(steps[0]?.startAt ? { currentStepStartAt: steps[0].startAt } : {}),
          ...(steps[0]?.dueAt ? { currentStepDueAt: steps[0].dueAt } : {}),
          nextDueAt: steps[0]?.dueAt,
          plannedValue: { ...(typeof plannedAmount === 'number' ? { amount: plannedAmount } : {}), currency: plannedCurrency },
          completedValue: { amount: actionProgress.completedAmount, currency: plannedCurrency },
        };
        (newCase as any).billingSettings = {
          ...((newCase as any).billingSettings || {}),
          currency: plannedCurrency,
          prepaidTotal: 0,
          prepaidRemaining: 0,
          accruedUnbilled: actionProgress.completedAmount,
        };

        await newCase.save();

        const actor = actorFromReq(req);
        await writeAudit({
          caseId: String(newCase._id),
          actorName: actor.actorName,
          ...(actor.actorUserId ? { actorUserId: actor.actorUserId } : {}),
          action: 'WORKFLOW_INSTANCE_CREATED',
          message: 'Workflow initialized from template',
          detail: template.name,
        });
      }
    }

    const assignedCaseAssignments = (newCase as any).caseAssignments || caseAssignments;
    const hasMatterAssignments = Boolean(
      assignedCaseAssignments?.initiator && assignedCaseAssignments?.reviewer && assignedCaseAssignments?.signerApprover
    );
    if (hasMatterAssignments) {
      // The case lifecycle is driven by the three assigned members and the
      // workflow template's Key Actions through the Case Management tab. No
      // separate per-Key-Action tasks are auto-created. A single
      // matter-assignment task is kept only for matters without a workflow
      // template.
      if (!createdWorkflowSteps.length) {
        const autoTaskNo = await buildYearlySequence('task', 'TASK');
        const autoDueDate = new Date();
        autoDueDate.setDate(autoDueDate.getDate() + 7);
        const autoDueDateString = autoDueDate.toISOString().slice(0, 10);
        const stagedTask = new Task({
          caseId: newCase._id,
          taskNo: autoTaskNo,
          title: `Matter Assignment - ${newCase.caseNo || 'Case'}`,
          workflowMode: 'STAGED',
          workflowStage: 'Assigned',
          priority: 'Medium',
          status: 'Not Started',
          assignee: String(assignedCaseAssignments.initiator || newCase.assignedTo || req.user?.name || '').trim(),
          supervisor: String(assignedCaseAssignments.reviewer || assignedCaseAssignments.signerApprover || req.user?.name || '').trim(),
          relatedClient: String(newCase.parties || '').trim(),
          startDate: newCase.workflowStartDate || newCase.createdAt?.toISOString().slice(0, 10) || new Date().toISOString().slice(0, 10),
          dueDate: autoDueDateString,
          description: 'Auto-created from matter assignment.',
          taskStages: buildMatterTaskStages(newCase, autoDueDateString),
          requiresApproval: false,
          approvalStatus: 'Not Required',
          assignedBy: req.user?.name || 'System',
        });

        await stagedTask.save();
      }
    }

    const actor = actorFromReq(req);

    await writeAudit({
      caseId: String(newCase._id),
      actorName: actor.actorName,
      ...(actor.actorUserId ? { actorUserId: actor.actorUserId } : {}),
      action: 'CASE_CREATED',
      message: 'Created case',
      detail: `${newCase.caseNo || ''} • ${newCase.parties || ''}`.trim(),
    });

    return res.status(201).json(newCase);
  } catch (err: any) {
    return res.status(500).json({ message: err?.message || 'Failed to create case.' });
  }
};

export const getCaseById = async (req: AuthRequest, res: Response) => {
  try {
    const foundCase: any = await Case.findById(req.params.id);
    if (!foundCase) return res.status(404).json({ message: 'Case not found.' });

    if (isAdminCaseRole(req.user?.role)) {
      return res.json(foundCase);
    }

    if (isAssociateLikeRole(req.user?.role)) {
      const allowed = await canAssociateLikeAccessCase(req, foundCase);
      if (allowed) return res.json(foundCase);
    }

    if (await canTaskContributorAccessCase(req, foundCase)) {
      return res.json(foundCase);
    }

    if (isPublicYellowCase(foundCase)) return res.json(foundCase);

    return res.status(403).json({ message: 'Forbidden.' });
  } catch {
    return res.status(500).json({ message: 'Failed to fetch case.' });
  }
};

export const requestTakeCase = async (req: AuthRequest, res: Response) => {
  const session = await mongoose.startSession();
  try {
    const caseId = String(req.params.id || '').trim();
    if (!caseId) return res.status(400).json({ message: 'Missing case id.' });

    const requesterId = String(req.user?.id || '').trim();
    const requesterName = String(req.user?.name || '').trim();
    const requesterRole = String(req.user?.role || '').trim();
    if (!requesterId || !requesterName) return res.status(401).json({ message: 'Unauthorized.' });

    const existingCase: any = await Case.findById(caseId);
    if (!existingCase) return res.status(404).json({ message: 'Case not found.' });
    if (!canTakeRequestAccess(existingCase)) {
      return res.status(400).json({ message: 'This matter is not currently available as a yellow urgent matter.' });
    }

    if (String(existingCase.assignedTo || '').trim() === requesterName) {
      return res.status(400).json({ message: 'You are already assigned to this matter.' });
    }

    if (isTakeRequestPending(existingCase) && !isTakeRequestExpired(existingCase)) {
      return res.status(409).json({ message: 'Another request is already pending for this matter.' });
    }

    const caseObjectId = new mongoose.Types.ObjectId(caseId);
    const requesterObjectId = new mongoose.Types.ObjectId(requesterId);
    const requestId = new mongoose.Types.ObjectId();
    const requestNo = await buildYearlySequence('caseTakeRequest', 'TR');
    const now = new Date();
    const caseSnapshot = {
      caseNo: existingCase.caseNo,
      parties: existingCase.parties,
      workflowLabel: existingCase.workflow || existingCase.matterType || existingCase.caseType,
      currentStepTitle: existingCase.workflowProgress?.currentStepTitle,
      currentStepDueAt: existingCase.workflowProgress?.currentStepDueAt || existingCase.workflowProgress?.nextDueAt,
      urgencyColor: 'yellow',
    };

    let createdRequest: any = null;
    await session.withTransaction(async () => {
      const lockedCase: any = await Case.findOneAndUpdate(
        {
          _id: caseObjectId,
          $or: [
            { 'takeRequestState.status': { $exists: false } },
            { 'takeRequestState.status': 'idle' },
            { 'takeRequestState.status': 'denied' },
            {
              'takeRequestState.status': 'pending',
              'takeRequestState.lockExpiresAt': { $lte: now },
            },
          ],
        },
        {
          $set: {
            takeRequestState: {
              status: 'pending',
              requestId,
              requestedByUserId: requesterObjectId,
              requestedByName: requesterName,
              requestedByRole: requesterRole,
              requestedAt: now,
              lockExpiresAt: takeRequestExpiry(),
              lastUpdatedAt: now,
            },
          },
        },
        { new: true, session }
      );

      if (!lockedCase) {
        const err: any = new Error('Another request is already pending for this matter.');
        err.statusCode = 409;
        throw err;
      }

      const requestDoc: any = {
        _id: requestId,
        caseId: caseObjectId,
        requestNo,
        requestedByUserId: requesterObjectId,
        requestedByName: requesterName,
        requestedByRole: requesterRole,
        currentAssignee: String(existingCase.assignedTo || '').trim(),
        status: 'Pending',
        requestedAt: now,
        requestSnapshot: caseSnapshot,
      };
      if (req.user?.email) requestDoc.requestedByEmail = String(req.user.email).trim().toLowerCase();

      createdRequest = await new CaseTakeRequest(requestDoc).save({ session });

      await writeAudit({
        caseId,
        ...(req.user?.id ? { actorUserId: String(req.user.id) } : {}),
        actorName: requesterName,
        action: 'CASE_TAKE_REQUESTED',
        message: 'Requested to take yellow matter',
        detail: `${requestNo} • ${existingCase.caseNo || ''} • ${existingCase.parties || ''}`.trim(),
      });
    });

    const reviewUrl = `/cases/${caseId}?takeRequest=${requestId.toString()}`;

    const recipients = await gatherTakeRequestRecipients({
      assignedUserName: String(existingCase.assignedTo || '').trim(),
      requesterId,
    });
    const notificationPayload = {
      type: 'WORKFLOW_NOTIFICATION',
      title: 'Yellow matter request pending',
      message: `${requesterName} requested to take ${existingCase.caseNo || 'a matter'} (${existingCase.parties || 'No parties'}).\nRequest: ${requestNo}.\nCurrent step: ${existingCase.workflowProgress?.currentStepTitle || 'Not set'}.`,
      severity: 'warning' as const,
      link: reviewUrl,
      caseId,
    };

    if (recipients.userIds.length) {
      await createNotification({
        ...notificationPayload,
        audienceUserIds: recipients.userIds,
        dedupeKey: `MATTER_TAKE_REQUEST:${requestId}`,
      });
    }


    return res.status(201).json({
      request: createdRequest,
      case: await Case.findById(caseId),
    });
  } catch (e: any) {
    await session.abortTransaction().catch(() => {});
    return res.status(e?.statusCode || 500).json({ message: e?.message || 'Failed to create take request.' });
  } finally {
    session.endSession();
  }
};

const resolveTakeRequestDecision = async (req: AuthRequest, res: Response, decision: 'Approved' | 'Denied') => {
  const session = await mongoose.startSession();
  try {
    if (!isAdminCaseRole(req.user?.role)) {
      return res.status(403).json({ message: 'Forbidden.' });
    }

    const caseId = String(req.params.id || '').trim();
    const requestId = String(req.params.requestId || '').trim();
    const decisionReason = String((req.body as any)?.reason || '').trim();
    if (!caseId || !requestId) return res.status(400).json({ message: 'Missing case or request id.' });

    const caseObjectId = new mongoose.Types.ObjectId(caseId);
    const requestObjectId = new mongoose.Types.ObjectId(requestId);
    const existingRequest: any = await CaseTakeRequest.findOne({ _id: requestObjectId, caseId: caseObjectId }).lean();
    if (!existingRequest) return res.status(404).json({ message: 'Take request not found.' });
    if (existingRequest.status !== 'Pending') {
      return res.status(400).json({ message: 'Take request is no longer pending.' });
    }

    const now = new Date();
    let updatedCase: any = null;
    await session.withTransaction(async () => {
      const caseDoc: any = await Case.findOne({ _id: caseObjectId }).session(session);
      if (!caseDoc) {
        const err: any = new Error('Case not found.');
        err.statusCode = 404;
        throw err;
      }

      if (String(caseDoc.takeRequestState?.requestId || '') !== requestId) {
        const err: any = new Error('This request is not the active pending request for the matter.');
        err.statusCode = 409;
        throw err;
      }

      if (decision === 'Approved') {
        updatedCase = await Case.findOneAndUpdate(
          { _id: caseObjectId, 'takeRequestState.requestId': requestObjectId, 'takeRequestState.status': 'pending' },
          {
            $set: {
              assignedTo: existingRequest.requestedByName,
              takeRequestState: {
                status: 'claimed',
                requestId: requestObjectId,
                requestedByUserId: existingRequest.requestedByUserId,
                requestedByName: existingRequest.requestedByName,
                requestedByRole: existingRequest.requestedByRole,
                requestedAt: existingRequest.requestedAt,
                lockExpiresAt: undefined,
                claimedAt: now,
                decisionByUserId: req.user?.id ? new mongoose.Types.ObjectId(req.user.id) : undefined,
                decisionByName: req.user?.name || 'System',
                decisionReason: decisionReason || undefined,
                lastUpdatedAt: now,
              },
            },
          },
          { new: true, session }
        );

        if (!updatedCase) {
          const err: any = new Error('The take request could not be approved because the lock changed.');
          err.statusCode = 409;
          throw err;
        }
      } else {
        updatedCase = await Case.findOneAndUpdate(
          { _id: caseObjectId, 'takeRequestState.requestId': requestObjectId, 'takeRequestState.status': 'pending' },
          {
            $set: {
              takeRequestState: {
                status: 'idle',
                requestId: undefined,
                requestedByUserId: undefined,
                requestedByName: undefined,
                requestedByRole: undefined,
                requestedAt: undefined,
                lockExpiresAt: undefined,
                claimedAt: undefined,
                decisionByUserId: req.user?.id ? new mongoose.Types.ObjectId(req.user.id) : undefined,
                decisionByName: req.user?.name || 'System',
                decisionReason: decisionReason || undefined,
                lastUpdatedAt: now,
              },
            },
          },
          { new: true, session }
        );

        if (!updatedCase) {
          const err: any = new Error('The take request could not be denied because the lock changed.');
          err.statusCode = 409;
          throw err;
        }
      }

      await CaseTakeRequest.updateOne(
        { _id: requestObjectId, caseId: caseObjectId, status: 'Pending' },
        {
          $set: {
            status: decision,
            decidedAt: now,
            decidedByUserId: req.user?.id ? new mongoose.Types.ObjectId(req.user.id) : undefined,
            decidedByName: req.user?.name || 'System',
            decisionReason: decisionReason || undefined,
          },
        },
        { session }
      );

      await writeAudit({
        caseId,
        ...(req.user?.id ? { actorUserId: String(req.user.id) } : {}),
        actorName: req.user?.name || 'System',
        action: decision === 'Approved' ? 'CASE_TAKE_REQUEST_APPROVED' : 'CASE_TAKE_REQUEST_DENIED',
        message: decision === 'Approved' ? 'Approved take request' : 'Denied take request',
        detail: `${existingRequest.requestNo} • ${existingRequest.requestedByName}${decisionReason ? ` • ${decisionReason}` : ''}`,
      });
    });

    const requesterId = String(existingRequest.requestedByUserId || '');
    const reviewUrl = `/cases/${caseId}?takeRequest=${requestId}`;
    const outcomeTitle = decision === 'Approved' ? 'Take request approved' : 'Take request denied';
    const outcomeMessage =
      decision === 'Approved'
        ? `Your request to take ${updatedCase?.caseNo || 'the matter'} was approved.`
        : `Your request to take ${updatedCase?.caseNo || 'the matter'} was denied.`;

    if (requesterId) {
      await createNotification({
        type: 'WORKFLOW_NOTIFICATION',
        title: outcomeTitle,
        message: `${outcomeMessage}${decisionReason ? `\nReason: ${decisionReason}` : ''}`,
        severity: decision === 'Approved' ? 'info' : 'warning',
        link: reviewUrl,
        caseId,
        audienceUserIds: [requesterId],
        dedupeKey: `MATTER_TAKE_DECISION:${requestId}:${decision}`,
      });

    }

    return res.json({
      message: decision === 'Approved' ? 'Take request approved.' : 'Take request denied.',
      case: updatedCase,
    });
  } catch (e: any) {
    await session.abortTransaction().catch(() => {});
    return res.status(e?.statusCode || 500).json({ message: e?.message || `Failed to ${decision.toLowerCase()} take request.` });
  } finally {
    session.endSession();
  }
};

export const approveTakeRequest = async (req: AuthRequest, res: Response) =>
  resolveTakeRequestDecision(req, res, 'Approved');

export const denyTakeRequest = async (req: AuthRequest, res: Response) =>
  resolveTakeRequestDecision(req, res, 'Denied');

/** Return a prospect-origin temporary matter to the Intake & Prospect workspace. */
export const returnProspectTemporaryMatterToIntake = async (req: AuthRequest, res: Response) => {
  try {
    if (!canReturnProspectMatterToIntake(req.user?.role)) return res.status(403).json({ message: 'Forbidden.' });

    const caseId = String(req.params.id || '').trim();
    if (!caseId) return res.status(400).json({ message: 'Missing case id.' });
    const matter: any = await Case.findById(caseId);
    if (!matter) return res.status(404).json({ message: 'Case not found.' });
    if (String(matter.status || '').trim() !== 'Temporarily Closed' || !matter.intakeProspectId) {
      return res.status(400).json({ message: 'Only a prospect-origin temporarily closed matter can be returned to Intake.' });
    }

    const prospect: any = await Prospect.findById(matter.intakeProspectId);
    if (!prospect) return res.status(404).json({ message: 'The source prospect could not be found.' });

    matter.status = 'Returned to Intake';
    await matter.save();

    prospect.isActive = true;
    prospect.isTemporarilyClosed = false;
    const history = Array.isArray(prospect.stageHistory) ? prospect.stageHistory : [];
    history.push({
      stage: prospect.stage,
      status: prospect.stageStatus || 'In Progress',
      startedAt: prospect.stageStartedAt,
      dueAt: prospect.stageDueAt,
      waitingOn: prospect.waitingOn,
      recordedAt: new Date(),
    });
    prospect.stageHistory = history;
    await prospect.save();

    await writeAudit({
      caseId,
      ...(req.user?.id ? { actorUserId: String(req.user.id) } : {}),
      actorName: req.user?.name || 'System',
      action: 'CASE_UPDATED',
      message: 'Returned prospect-origin matter to Client Intake & Prospect',
      detail: `Matter ${matter.caseNo || caseId} was returned to prospect ${prospect.prospectNo || prospect._id}.`,
    });

    return res.json({ case: matter, prospect: { _id: String(prospect._id) } });
  } catch (error: any) {
    return res.status(500).json({ message: error?.message || 'Failed to return matter to Client Intake & Prospect.' });
  }
};

export const setCaseOperationalStatus = async (req: AuthRequest, res: Response) => {
  try {
    if (!isAdminCaseRole(req.user?.role)) {
      return res.status(403).json({ message: 'Forbidden.' });
    }

    const caseId = String(req.params.id || '').trim();
    const nextStatus = String((req.body as any)?.status || '').trim();
    if (!caseId) return res.status(400).json({ message: 'Missing case id.' });
    if (!['Active', 'Temporarily Closed'].includes(nextStatus)) {
      return res.status(400).json({ message: 'Invalid status.' });
    }

    const existing: any = await Case.findById(caseId);
    if (!existing) return res.status(404).json({ message: 'Case not found.' });

    if (
      String(existing.status || '').trim() === 'Temporarily Closed' &&
      existing.intakeProspectId &&
      nextStatus === 'Active'
    ) {
      return res.status(400).json({ message: 'Return this matter to Client Intake & Prospect instead of reopening it as an Active matter.' });
    }

    const workflowState = String(existing.workflowProgress?.status || '').trim();
    if (workflowState === 'Completed' || String(existing.status || '').trim() === 'Closed') {
      return res.status(400).json({ message: 'Closed matters cannot be moved to temporary status.' });
    }

    if (String(existing.status || '').trim() === nextStatus) {
      return res.json(existing);
    }

    const previousStatus = String(existing.status || '').trim();
    existing.status = nextStatus;
    existing.takeRequestState = {
      ...(existing.takeRequestState || {}),
      status: 'idle',
      requestId: undefined,
      requestedByUserId: undefined,
      requestedByName: undefined,
      requestedByRole: undefined,
      requestedAt: undefined,
      lockExpiresAt: undefined,
      claimedAt: undefined,
      decisionByUserId: undefined,
      decisionByName: undefined,
      decisionReason: undefined,
      lastUpdatedAt: new Date(),
    };

    await existing.save();

    await writeAudit({
      caseId,
      ...(req.user?.id ? { actorUserId: String(req.user.id) } : {}),
      actorName: req.user?.name || 'System',
      action: 'CASE_UPDATED',
      message: 'Updated operational matter status',
      detail: `Status: ${previousStatus || '-'} → ${nextStatus}`,
    });

    return res.json(existing);
  } catch (e: any) {
    return res.status(500).json({ message: e?.message || 'Failed to update case status.' });
  }
};

export const updateCase = async (req: AuthRequest, res: Response) => {
  try {
    if (!isAdminCaseRole(req.user?.role)) {
      return res.status(403).json({ message: 'Forbidden.' });
    }

    const before: any = await Case.findById(req.params.id);
    if (!before) return res.status(404).json({ message: 'Case not found.' });

    // Case updates accept plain fields, not MongoDB operators or dotted paths.
    // This also prevents bypassing the classification lock through $set/$unset.
    if (Object.keys(req.body).some(key => key.startsWith('$') || key.includes('.'))) {
      return res.status(400).json({ message: 'Case updates must use plain field names.' });
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'legalServicePath')) {
      const savedPath = (before.legalServicePath || []).map((item: any) => ({ id: item.id, label: item.label }));
      const requestedPath = Array.isArray(req.body.legalServicePath)
        ? req.body.legalServicePath.map((item: any) => ({ id: item?.id, label: item?.label }))
        : null;
      if (JSON.stringify(savedPath) !== JSON.stringify(requestedPath)) {
        return res.status(400).json({
          message: 'Legal Service Classification is locked after matter creation and cannot be changed.',
        });
      }
    }

    const beforeTemplateId = before.workflowTemplateId ? String(before.workflowTemplateId) : '';
    const nextTemplateId = (req.body as any)?.workflowTemplateId ? String((req.body as any).workflowTemplateId) : '';
    const didChangeTemplate = Boolean(nextTemplateId && nextTemplateId !== beforeTemplateId);
    // The Workflow Template is LOCKED once the matter has one. Swapping it
    // later would rebuild the Key Action set mid-flight and silently restate
    // every percentage/earning tied to the original workflow. Only matters
    // that never had a template (e.g. historical imports) may still adopt one.
    if (beforeTemplateId && nextTemplateId && nextTemplateId !== beforeTemplateId) {
      return res.status(400).json({
        message: 'The workflow template is locked after matter creation and cannot be changed.',
      });
    }
    const beforeStart = before.workflowStartDate ? new Date(before.workflowStartDate).toISOString().slice(0, 10) : '';
    const nextStart = (req.body as any)?.workflowStartDate
      ? new Date((req.body as any).workflowStartDate).toISOString().slice(0, 10)
      : '';
    const didChangeStartDate = Boolean(nextStart && nextStart !== beforeStart);
    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'workflowStartDate') && beforeTemplateId && !canAmendMatterDeadlines(req.user?.role) &&
      +new Date(resolveDeadlineDateTime(req.body.workflowStartDate) || 0) !== +new Date(resolveDeadlineDateTime(before.workflowStartDate) || 0)) {
      return res.status(403).json({ message: 'Only the Managing Director, Managing Partner and Executive Assistant can reschedule an existing matter. Request a Key Action extension instead.' });
    }
    const isCompletedMatter =
      String(before.status || '').trim().toLowerCase() === 'closed' ||
      String(before.workflowProgress?.status || '').trim() === 'Completed';
    const requestedStatus = String((req.body as any)?.status || '').trim();

    // Generic case editing must not be able to reopen a completed matter. The
    // workflow reopen endpoint is the deliberate, audited way to do that.
    if (isCompletedMatter && requestedStatus && requestedStatus.toLowerCase() !== 'closed') {
      return res.status(400).json({ message: 'Closed matters can only be reopened from the workflow step action.' });
    }
    if (isCompletedMatter && (didChangeTemplate || didChangeStartDate)) {
      return res.status(400).json({ message: 'Closed matters cannot have their workflow template or workflow start date changed.' });
    }

    const nextAssignments = normalizeCaseAssignmentsPayload(req.body);
    // Single-currency policy: reject any non-RWF currency explicitly sent by the client.
    const updateRequestedCurrencies = [
      (req.body as any)?.workflowProgress?.plannedValue?.currency,
      (req.body as any)?.workflowProgress?.completedValue?.currency,
      (req.body as any)?.billingSettings?.currency,
    ].filter((v) => String(v ?? '').trim() !== '');
    if (updateRequestedCurrencies.some((v) => !isRwfCurrency(v))) {
      return res.status(400).json({ message: 'Only RWF is supported.' });
    }
    const updatePayload: any = { ...(req.body as any) };
    delete updatePayload.caseManagement;
    delete updatePayload._id;
    delete updatePayload.id;
    delete updatePayload.createdAt;
    delete updatePayload.updatedAt;
    delete updatePayload.__v;
    delete updatePayload.workflowInstanceId;
    // Keep the original creation-time labels and IDs, including retired services.
    delete updatePayload.legalServicePath;
    // Retainer linkage is changed only by /retainers/cases/:caseId/link so a
    // stale Edit Case form can never bypass balance validation or overwrite a
    // retainer snapshot.
    delete updatePayload.retainerId;
    delete updatePayload.retainerAllocation;
    delete updatePayload.retainerSnapshot;
    delete updatePayload.billingArrangement;
    delete updatePayload.takeRequestState;
    // Handover history is server-authored. An edit client may read it but may
    // never replace or forge a contributor record.
    delete updatePayload.assignmentHandoverHistory;
    if (updatePayload?.billingSettings && typeof updatePayload.billingSettings === 'object') {
      updatePayload.billingSettings = { ...updatePayload.billingSettings, currency: SINGLE_CURRENCY };
    }
    // Workflow state belongs to the workflow controller. A stale edit form used
    // to submit an old workflowProgress object and overwrite the live state.
    delete updatePayload.workflowProgress;
    delete updatePayload.workflowInstanceId;
    delete updatePayload.feedbackClosurePending;
    delete updatePayload.feedbackClosureAt;
    if (before.feedbackClosurePending && (didChangeTemplate || didChangeStartDate)) return res.status(409).json({ message: 'Complete the feedback invitation or reopen the final action first.' });
    if (isCompletedMatter) delete updatePayload.status;
    else if (['closed', 'completed'].includes(requestedStatus.toLowerCase())) {
      updatePayload.feedbackClosurePending = true;
      updatePayload.feedbackClosureAt = before.feedbackClosureAt || new Date();
      delete updatePayload.status;
    }
    if (nextAssignments) {
      updatePayload.caseAssignments = nextAssignments;
      updatePayload.assignedTo = buildCaseAssignedToDisplay({
        caseAssignments: nextAssignments,
        assignedTo: (req.body as any)?.assignedTo || before?.assignedTo,
      });
      // Older matters may only have `assignedTo`. Treat it as their original
      // Initiator so the first edit that introduces the three-role model still
      // preserves the predecessor's completed work and earned fee.
      const beforeAssignments = {
        ...(before.caseAssignments || {}),
        initiator: before.caseAssignments?.initiator || before.assignedTo || '',
      };
      const handovers = buildCaseAssignmentHandovers(beforeAssignments, nextAssignments, {
        changedAt: new Date(),
        changedBy: req.user?.name || 'System',
      });
      if (handovers.length) {
        updatePayload.assignmentHandoverHistory = [
          ...(Array.isArray(before.assignmentHandoverHistory) ? before.assignmentHandoverHistory : []),
          ...handovers,
        ];
      }
    }
    const updated: any = await Case.findByIdAndUpdate(req.params.id, updatePayload, { new: true });

    if (!updated) return res.status(404).json({ message: 'Case not found.' });

    // A role change on the Edit Case form must reach the whole workflow: the
    // staged task stages (which drive dashboards, Case Management and the
    // Firm Reports earnings attribution) are re-pointed at the new members,
    // except stages already completed (those keep their historical author).
    if (nextAssignments) {
      await propagateCaseAssignmentsToTasks(updated._id, nextAssignments, {
        reassignedBy: req.user?.name || 'System',
      });
    }

    // If workflow template was changed, merge the workflow instance and keep
    // its recorded progress instead of rebuilding it from scratch.
    if (didChangeTemplate || didChangeStartDate) {
      const templateIdToUse = nextTemplateId || beforeTemplateId;
      if (templateIdToUse) {
        const template: any = await WorkflowTemplate.findById(templateIdToUse).lean();
        if (template) {
          const wfStart =
            resolveDeadlineDateTime((req.body as any)?.workflowStartDate || updated.workflowStartDate || updated.createdAt || new Date()) ||
            new Date();
          const builtSteps = buildInstanceSteps(template, wfStart);

          let inst: any = await WorkflowInstance.findOne({ caseId: updated._id });
          let steps = builtSteps;
          if (!inst) {
            inst = await WorkflowInstance.create({
              caseId: updated._id,
              templateId: template._id,
              status: 'Active',
              currentStepKey: steps[0]?.stepKey,
              steps,
            });
          } else {
            // Merge instead of replacing: the case keeps its key actions, ticks
            // and percentages even when the template (or start date) changed.
            // Case-only edits/deletes survive via `overridden` / `deletedStepKeys`.
            steps = buildUpdatedInstanceSteps(inst.steps, template, wfStart, inst.deletedStepKeys);
            inst.templateId = template._id;
            inst.currentStepKey =
              steps.find((step: any) => step.stepKey === inst.currentStepKey)?.stepKey || steps[0]?.stepKey;
            inst.steps = steps;
            await inst.save();
          }

          updated.workflowTemplateId = template._id as any;
          updated.workflowInstanceId = inst._id as any;
          updated.matterType = template.matterType;
          updated.workflow = template.matterType;
          updated.caseType = template.caseType;
          updated.workflowStartDate = wfStart;

          const requestedPlannedAmount =
            parseMoney((req.body as any)?.workflowProgress?.plannedValue?.amount) ||
            parseMoney((req.body as any)?.budget) ||
            parseMoney(updated.workflowProgress?.plannedValue?.amount);
          const plannedAmount = requestedPlannedAmount;
          const plannedCurrency = SINGLE_CURRENCY;
          updated.workflowProgress = {
            ...(updated.workflowProgress || {}),
            plannedValue: { ...(typeof plannedAmount === 'number' ? { amount: plannedAmount } : {}), currency: plannedCurrency },
          };
          updated.billingSettings = { ...(updated.billingSettings || {}), currency: plannedCurrency };
          await updateCaseWorkflowProgress(updated, inst);
        }
      }
    }

    if (!didChangeTemplate && !didChangeStartDate && (req.body as any)?.workflowProgress?.plannedValue) {
      const plannedAmount = parseMoney((req.body as any).workflowProgress.plannedValue.amount);
      if (plannedAmount > 0) {
        const plannedCurrency =
          SINGLE_CURRENCY;
        const inst: any = await WorkflowInstance.findOne({ caseId: updated._id }).lean();
        if (!inst) {
          return res.status(400).json({ message: 'The matter has no workflow instance to update.' });
        }
        updated.workflowProgress = {
          ...(updated.workflowProgress || {}),
          plannedValue: { amount: plannedAmount, currency: plannedCurrency },
        };
        updated.billingSettings = {
          ...(updated.billingSettings || {}),
          currency: plannedCurrency,
        };
        await updateCaseWorkflowProgress(updated, inst);
      }
    }

    const changes: string[] = [];
    if (before) {
      if (!before.feedbackClosurePending && updated.feedbackClosurePending) changes.push('Closure requested. Completion feedback invitation pending.');
      else if (before.status !== updated.status) changes.push(`Status: ${before.status} to ${updated.status}`);
      if (req.body.priority && req.body.priority !== before.priority)
        changes.push(`Priority: ${before.priority} → ${req.body.priority}`);
      if (req.body.assignedTo && req.body.assignedTo !== before.assignedTo)
        changes.push(`Assigned: ${before.assignedTo || '-'} → ${req.body.assignedTo}`);
      if (nextAssignments) {
        const beforeSlots = before.caseAssignments || {};
        const slotLabels: Array<[keyof typeof nextAssignments, string]> = [
          ['initiator', 'Initiator'],
          ['reviewer', 'Reviewer'],
          ['signerApprover', 'Signer/Approver'],
        ];
        const changedSlots = slotLabels
          .filter(([key]) => normalizeCaseAssignee(beforeSlots[key]) !== normalizeCaseAssignee(nextAssignments[key]))
          .map(([key, label]) => `${label}: ${normalizeCaseAssignee(beforeSlots[key]) || '-'} → ${normalizeCaseAssignee(nextAssignments[key]) || '-'}`);
        changes.push(changedSlots.length ? `Case assignees updated (${changedSlots.join('; ')})` : 'Case assignees updated');
      }
      if (req.body.budget && String(req.body.budget) !== String(before.budget))
        changes.push(`Budget: ${before.budget || '-'} → ${req.body.budget}`);
      if (req.body.caseNo && req.body.caseNo !== before.caseNo) changes.push(`Case No changed`);
      if (req.body.parties && req.body.parties !== before.parties) changes.push(`Parties changed`);
      if (req.body.caseType && req.body.caseType !== before.caseType) changes.push(`Case type changed`);
      if (req.body.matterType && req.body.matterType !== before.matterType) changes.push(`Matter type changed`);
      if ((req.body as any)?.workflowTemplateId && String((req.body as any).workflowTemplateId) !== beforeTemplateId)
        changes.push(`Workflow template updated`);
      if ((req.body as any)?.workflowStartDate) changes.push(`Workflow start date updated`);
      if ((req.body as any)?.billingSettings) changes.push(`Billing settings updated`);
    }

    const actor = actorFromReq(req);

    await writeAudit({
      caseId: String(updated._id),
      actorName: actor.actorName,
      ...(actor.actorUserId ? { actorUserId: actor.actorUserId } : {}),
      action: 'CASE_UPDATED',
      message: 'Updated case',
      detail: changes.length ? changes.join(' • ') : `${updated.caseNo || ''}`.trim(),
    });

    if (before && (before.status !== updated.status || JSON.stringify(before.caseAssignments || {}) !== JSON.stringify(updated.caseAssignments || {}) || before.assignedTo !== updated.assignedTo)) {
      await notifyMatterParticipants(updated, { type: 'WORKFLOW_NOTIFICATION', title: `Matter responsibilities updated: ${updated.caseNo}`,
        message: `${updated.caseNo} (${updated.parties}) has been updated.\nStatus: ${updated.status}. Open the matter to review current responsibilities.`,
        link: `/cases/${updated._id}`, dedupeKey: `MATTER_CHANGED:${updated._id}:${updated.updatedAt.toISOString()}` });
    }
    return res.json(updated);
  } catch {
    return res.status(500).json({ message: 'Failed to update case.' });
  }
};

export const deleteCase = async (req: AuthRequest, res: Response) => {
  try {
    if (!isAdminCaseRole(req.user?.role)) {
      return res.status(403).json({ message: 'Forbidden.' });
    }

    const deleted = await Case.findById(req.params.id).lean();
    if (!deleted) return res.status(404).json({ message: 'Case not found.' });

    if ((deleted as any).retainerId) {
      await linkCaseToRetainer({
        caseId: String((deleted as any)._id),
        actor: { name: req.user?.name || 'System', userId: req.user?.id },
      });
    }

    const caseObjectId = new mongoose.Types.ObjectId(String(deleted._id));
    const caseFilter = { caseId: caseObjectId };

    // Delete the case together with EVERY record that belongs to it. Deleting
    // only the case used to leave its workflow instance, tasks, documents,
    // invoices and events behind as orphans: the alignment/audit tooling then
    // still counted the matter, task lists showed rows with "Matter
    // unavailable", and nothing could be reconciled any more.
    const taskIds = (
      await Task.find(caseFilter).select('_id').lean()
    ).map((task: any) => task._id);

    const [instanceResult, taskResult] = await Promise.all([
      WorkflowInstance.deleteMany(caseFilter),
      Task.deleteMany(caseFilter),
    ]);

    const [attachmentResult, documentResult, eventResult, invoiceResult, notificationResult, reportResult, expenseResult, takeRequestResult, auditResult] =
      await Promise.all([
        taskIds.length
          ? TaskAttachment.deleteMany({ taskId: { $in: taskIds } })
          : Promise.resolve({ deletedCount: 0 } as any),
        CaseDocument.deleteMany(caseFilter),
        CaseEvent.deleteMany(caseFilter),
        Invoice.deleteMany(caseFilter),
        Notification.deleteMany(caseFilter),
        ClientReport.deleteMany(caseFilter),
        PettyCashExpense.deleteMany(caseFilter),
        CaseTakeRequest.deleteMany(caseFilter),
        AuditLog.deleteMany(caseFilter),
      ]);

    // The matter itself goes last: if any dependent delete fails the case is
    // still there, so nothing can be half-deleted.
    await Case.findByIdAndDelete(req.params.id);

    const removed: Record<string, number> = {
      workflowInstances: instanceResult.deletedCount ?? 0,
      tasks: taskResult.deletedCount ?? 0,
      taskAttachments: attachmentResult?.deletedCount ?? 0,
      documents: documentResult.deletedCount ?? 0,
      events: eventResult.deletedCount ?? 0,
      invoices: invoiceResult.deletedCount ?? 0,
      notifications: notificationResult.deletedCount ?? 0,
      clientReports: reportResult.deletedCount ?? 0,
      pettyCashExpenses: expenseResult.deletedCount ?? 0,
      takeRequests: takeRequestResult.deletedCount ?? 0,
      auditLogs: auditResult.deletedCount ?? 0,
    };
    const removedSummary = Object.entries(removed)
      .filter(([, value]) => Number(value) > 0)
      .map(([key, value]) => `${value} ${key}`)
      .join(', ');

    const actor = actorFromReq(req);
    await writeAudit({
      caseId: String(deleted._id),
      actorName: actor.actorName,
      ...(actor.actorUserId ? { actorUserId: actor.actorUserId } : {}),
      action: 'CASE_DELETED',
      message: 'Deleted case',
      detail:
        `${deleted.caseNo || ''} • ${deleted.parties || ''}`.trim() +
        (removedSummary ? ` • cascaded: ${removedSummary}` : ' • nothing else referenced it'),
    });

    return res.json({ message: 'Case deleted.', removed });
  } catch {
    return res.status(500).json({ message: 'Failed to delete case.' });
  }
};
