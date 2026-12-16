import type { Response } from 'express';
import mongoose from 'mongoose';
import type { AuthRequest } from '../middleware/authMiddleware';
import Case from '../models/caseModel';
import Workflow from '../models/workflowInstanceModel';
import Request from '../models/deadlineExtensionRequestModel';
import Notification from '../models/notificationModel';
import User from '../models/userModel';
import { canManageWorkflowStepsOfCase } from '../utils/caseAssignmentPermissions';
import { canAmendMatterDeadlines, DEADLINE_AMENDMENT_ROLES, EXTENSION_RISK_STATEMENT } from '../utils/deadlineAmendmentPolicy';
import { createNotification } from '../services/notifyService';
import { writeAudit } from '../services/auditService';
import { formatNotificationTime } from '../utils/notificationTime';
import { applyDeadlineAmendment } from './workflowController';

const fail = (status: number, message: string): never => { throw Object.assign(new Error(message), { status }); };
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const link = (request: any) => `/cases/${request.caseId}?tab=overview&step=${encodeURIComponent(request.stepKey)}&deadlineRequest=${request._id}`;
const stale = (request: any, workflow: any) => {
  const step = workflow?.steps.find((item: any) => item.stepKey === request.stepKey);
  return !step || step.status === 'Completed' || !step.dueAt ||
    String(workflow._id) !== String(request.workflowId) || String(workflow.templateId) !== String(request.templateId) ||
    +new Date(step.dueAt) !== +new Date(request.previousDueAt) || (step.extensionHistory?.length || 0) !== request.amendmentCount ||
    +new Date(request.proposedDueAt) <= Date.now();
};
const serialize = (request: any, workflow: any) => ({ ...(request.toObject?.() || request), isStale: request.active && stale(request, workflow) });

async function context(req: AuthRequest, session?: mongoose.ClientSession) {
  const caseId = String(req.params.caseId);
  const matter: any = await Case.findById(caseId).session(session || null);
  if (!matter) fail(404, 'Matter not found.');
  if (!canManageWorkflowStepsOfCase(matter, req.user)) fail(403, 'Only members working on this matter can request an extension.');
  const workflow: any = await Workflow.findOne({ caseId }).session(session || null);
  if (!workflow) fail(404, 'Workflow not found.');
  return { matter, workflow };
}

async function requestedStep(req: AuthRequest, workflow: any) {
  const step = workflow.steps.find((item: any) => item.stepKey === req.params.stepKey);
  if (!step || !step.dueAt) fail(404, 'Key Action or its deadline not found.');
  if (step.status === 'Completed') fail(409, 'This Key Action is already completed.');
  return step;
}

async function requestNotification(request: any, session: mongoose.ClientSession) {
  const recipients = await User.find({ role: { $in: DEADLINE_AMENDMENT_ROLES }, isActive: { $ne: false } }).select('_id').session(session).lean();
  if (!recipients.length) fail(409, 'No active deadline approver is available. Please contact your administrator.');
  await createNotification({ type: 'DEADLINE_EXTENSION_REQUESTED', title: `Extension requested: ${request.stepTitle}`,
    message: `REQUEST FOR EXTENSION OF TIME\n\nMatter: ${request.caseNo} · ${request.matterName}\nTask for extension: ${request.stepTitle}\nRequested by: ${request.requesterName}\nCurrent deadline: ${formatNotificationTime(request.previousDueAt)}\nReason: ${request.reason}\nTimeline: ${formatNotificationTime(request.proposedDueAt)}\nRisk Assessment: ${request.riskStatement}`,
    severity: 'warning', audienceUserIds: recipients.map(user => String(user._id)), caseId: String(request.caseId), stepKey: request.stepKey,
    link: link(request), dedupeKey: `DEADLINE_EXTENSION_REQUESTED:${request._id}` }, { session });
}

async function outcomeNotification(request: any, type: string, message: string, session: mongoose.ClientSession) {
  await createNotification({ type, title: `Extension ${request.status}: ${request.stepTitle}`,
    message: `${request.caseNo} · ${request.matterName}\n${message}\nKey Action: ${request.stepTitle}\nRequested deadline: ${formatNotificationTime(request.proposedDueAt)}${request.decisionReason ? `\nDecision note: ${request.decisionReason}` : ''}`,
    audienceUserIds: [String(request.requesterId)], caseId: String(request.caseId), stepKey: request.stepKey,
    link: link(request), dedupeKey: `${type}:${request._id}` }, { session });
}

async function resolveRequestNotification(request: any, session: mongoose.ClientSession) {
  const notification: any = await Notification.findOne({ dedupeKey: `DEADLINE_EXTENSION_REQUESTED:${request._id}` }).session(session);
  if (!notification) return;
  notification.resolvedAt = new Date();
  notification.isReadBy = notification.audienceUserIds;
  notification.isOpenedBy = notification.audienceUserIds;
  await notification.save({ session });
}

export async function listDeadlineExtensionRequests(req: AuthRequest, res: Response) {
  try {
    const { workflow } = await context(req);
    const requests = await Request.find({ caseId: String(req.params.caseId), ...(canAmendMatterDeadlines(req.user?.role) ? {} : { requesterId: req.user!.id }) }).sort({ createdAt: -1 }).lean();
    return res.json(requests.map(request => serialize(request, workflow)));
  } catch (error: any) { return res.status(error.status || 500).json({ message: error.message || 'Unable to load extension requests.' }); }
}

export async function createDeadlineExtensionRequest(req: AuthRequest, res: Response) {
  const session = await mongoose.startSession();
  try {
    const { reason, newDueAt, riskConfirmed } = req.body || {};
    const explanation = text(reason), proposed = new Date(typeof newDueAt === 'string' ? newDueAt : '');
    if (!explanation || explanation.length > 4000) fail(400, 'Enter a reason of up to 4,000 characters.');
    if (!Number.isFinite(+proposed) || +proposed <= Date.now()) fail(400, 'Choose a future date and time.');
    if (riskConfirmed !== true) fail(400, 'Confirm the risk assessment before sending the request.');
    let result: any, created = false;
    await session.withTransaction(async () => {
      const { matter, workflow } = await context(req, session);
      const step = await requestedStep(req, workflow);
      if (+proposed <= +new Date(step.dueAt)) fail(400, 'The proposed deadline must be later than the current deadline.');
      const existing: any = await Request.findOne({ caseId: matter._id, stepKey: step.stepKey, requesterId: req.user!.id, active: true }).session(session);
      if (existing && !stale(existing, workflow)) {
        if (existing.reason === explanation && +existing.proposedDueAt === +proposed) { result = serialize(existing, workflow); return; }
        fail(409, 'You already have an active request for this Key Action.');
      }
      if (existing) {
        existing.status = 'superseded'; existing.active = false;
        await existing.save({ session });
        await resolveRequestNotification(existing, session);
        await outcomeNotification(existing, 'DEADLINE_EXTENSION_SUPERSEDED', 'The previous request is no longer valid because the deadline or workflow changed, the action completed, or its proposed deadline passed.', session);
      }
      const request = new Request({ caseId: matter._id, workflowId: workflow._id, templateId: workflow.templateId,
        stepKey: step.stepKey, stepTitle: step.title, matterName: matter.parties || matter.caseNo, caseNo: matter.caseNo,
        requesterId: req.user!.id, requesterName: req.user!.name, previousDueAt: step.dueAt,
        amendmentCount: step.extensionHistory?.length || 0, proposedDueAt: proposed, reason: explanation,
        riskStatement: EXTENSION_RISK_STATEMENT, riskConfirmedAt: new Date() });
      await request.save({ session });
      await requestNotification(request, session);
      await writeAudit({ caseId: String(matter._id), actorUserId: req.user!.id, actorName: req.user!.name,
        action: 'DEADLINE_EXTENSION_REQUESTED', message: `Extension requested for ${step.title}`,
        detail: `${request._id} · ${proposed.toISOString()} · ${explanation}` }, session);
      result = serialize(request, workflow); created = true;
    });
    return res.status(created ? 201 : 200).json(result);
  } catch (error: any) { return res.status(error.status || 500).json({ message: error.message || 'Unable to send the extension request.' }); }
  finally { await session.endSession(); }
}

/** Decision, workflow change, history and both-channel outbox commit together. */
export async function decideDeadlineExtensionRequest(req: AuthRequest, res: Response) {
  if (!canAmendMatterDeadlines(req.user?.role)) return res.status(403).json({ message: 'Only the Managing Director, Managing Partner and Executive Assistant can decide extension requests.' });
  return changeRequest(req, res, false);
}

export async function applyApprovedDeadlineExtension(req: AuthRequest, res: Response) { return changeRequest(req, res, true); }

async function changeRequest(req: AuthRequest, res: Response, requesterApplying: boolean) {
  const session = await mongoose.startSession();
  try {
    if (!mongoose.isValidObjectId(req.params.requestId)) fail(400, 'Invalid extension request.');
    const decision = requesterApplying ? 'apply' : req.body?.decision;
    if (!['apply', 'grant', 'reject'].includes(decision)) fail(400, 'Choose an approval or rejection decision.');
    const note = text(req.body?.reason);
    if (note.length > 4000 || (!requesterApplying && decision === 'reject' && !note)) fail(400, 'Provide a decision reason of up to 4,000 characters.');
    if (!requesterApplying && decision !== 'reject' && req.body?.riskConfirmed !== true) fail(400, 'Confirm the risk assessment before approving.');
    let result: any;
    await session.withTransaction(async () => {
      const { matter, workflow } = await context(req, session);
      const request: any = await Request.findOne({ _id: String(req.params.requestId), caseId: matter._id, stepKey: String(req.params.stepKey) }).session(session);
      if (!request) fail(404, 'Extension request not found for this Key Action.');
      if (requesterApplying && String(request.requesterId) !== req.user!.id) fail(403, 'This approval belongs to another requester.');
      // Network retries are safe, but cannot turn a grant into a different decision.
      const sameActor = String(requesterApplying ? request.appliedById : request.decidedById) === req.user!.id;
      if (sameActor && (requesterApplying ? request.status === 'applied' : request.decision === decision && request.status !== 'pending')) {
        result = { request: serialize(request, workflow), workflow: workflow.toObject() }; return;
      }
      if (!request.active || request.status !== (requesterApplying ? 'approved' : 'pending')) fail(409, 'This request has already been handled. Refresh to see the decision.');
      if (decision !== 'reject' && stale(request, workflow)) fail(409, 'The deadline or workflow changed, the action completed, or the proposed deadline passed. Please submit a new request.');
      if (decision !== 'reject' && !await User.exists({ _id: request.requesterId, isActive: { $ne: false } }).session(session)) fail(409, 'The requester account is no longer active.');
      if (!requesterApplying) {
        request.decision = decision; request.decidedById = req.user!.id; request.decidedByName = req.user!.name;
        request.decidedAt = new Date(); request.decisionReason = note;
        if (decision !== 'reject') request.approvalRiskConfirmedAt = new Date();
      }
      if (decision === 'apply') {
        // Use only the stored, approved proposal. Request bodies cannot broaden the grant.
        await applyDeadlineAmendment(req, matter, workflow, { newDueAt: request.proposedDueAt.toISOString(), reason: request.reason, mode: 'fixed' }, session, false);
        request.status = 'applied'; request.active = false; request.appliedAt = new Date();
        request.appliedById = req.user!.id; request.appliedByName = req.user!.name;
      } else { request.status = decision === 'grant' ? 'approved' : 'rejected'; request.active = decision === 'grant'; }
      await request.save({ session });
      await resolveRequestNotification(request, session);
      await outcomeNotification(request, decision === 'reject' ? 'DEADLINE_EXTENSION_REJECTED' : decision === 'grant' ? 'DEADLINE_EXTENSION_APPROVED' : 'DEADLINE_EXTENSION_APPLIED',
        decision === 'reject' ? `${req.user!.name} rejected your extension request.` : decision === 'grant'
          ? `${req.user!.name} approved your request. You can now apply the approved deadline once to this Key Action.`
          : `${req.user!.name} applied the approved deadline to this Key Action.`, session);
      await writeAudit({ caseId: String(matter._id), actorUserId: req.user!.id, actorName: req.user!.name,
        action: requesterApplying ? 'DEADLINE_EXTENSION_APPLIED' : 'DEADLINE_EXTENSION_DECIDED',
        message: `Extension ${request.status}: ${request.stepTitle}`, detail: `${request._id} · ${decision}${note ? ` · ${note}` : ''}` }, session);
      result = { request: serialize(request, workflow), workflow: workflow.toObject() };
    });
    return res.json(result);
  } catch (error: any) { return res.status(error.status || 500).json({ message: error.message || 'Unable to update this extension request.' }); }
  finally { await session.endSession(); }
}
