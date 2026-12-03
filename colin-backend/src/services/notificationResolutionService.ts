import mongoose from 'mongoose';
import Notification from '../models/notificationModel';
import Workflow from '../models/workflowInstanceModel';
import Task from '../models/taskModel';
import IndependentTask from '../modules/independentTasks/models/independentTaskModel';
import { isStepWorkDone } from '../models/workflowInstanceModel';
import { resolveDeadlineDateTime } from '../utils/deadlineUtils';
import { notificationAudience } from './notificationQueries';

const actionableTypes = ['CASE_MANAGEMENT_REVIEW_REQUESTED', 'CASE_MANAGEMENT_APPROVAL_REQUESTED',
  'CASE_MANAGEMENT_CHANGES_REQUESTED', 'TASK_APPROVAL_REQUESTED', 'TASK_ASSIGNED', 'TASK_DUE_REMINDER'];

/** Older handoffs identify the action in their dedupe key. Never match message text. */
function notificationStepKey(notification: any): string | undefined {
  if (notification.stepKey || notification.deliveryContext?.stepKey) return notification.stepKey || notification.deliveryContext.stepKey;
  const key = String(notification.dedupeKey || '');
  if (!/^(CASE_REVIEW|CASE_APPROVAL|CASE_HANDOFF|LEGAL):/.test(key)) return undefined;
  return key.replace(/^[^:]+:[^:]+:/, '').replace(/:(?:(?:Reviewer|Signer\/Approver):)?\d{4}-\d{2}-\d{2}T.*$/, '');
}

/** Reconcile only provably handled requests; informational alerts stay untouched.
 * Runs before list/count so existing alerts and actions from any workspace agree.
 * Only in-app state changes here. Email delivery records are never modified.
 */
export async function resolveHandledNotifications(userId: string, role: string) {
  const me = new mongoose.Types.ObjectId(userId);
  const audience = notificationAudience(userId, role);
  const notifications: any[] = await Notification.find({ ...audience,
    $and: [
      // A manually read request still needs its opened flag when the work is handled.
      { $or: [{ isReadBy: { $ne: me } }, { isOpenedBy: { $ne: me } }] },
      { $or: [{ type: { $in: actionableTypes } }, { resolvedAt: { $ne: null } }] },
    ],
  }).lean();
  if (!notifications.length) return;
  const caseIds = [...new Set(notifications.filter(n => n.caseId).map(n => String(n.caseId)))];
  const taskIds = [...new Set(notifications.filter(n => n.taskId).map(n => String(n.taskId)))];
  const [workflows, tasks, independent] = await Promise.all([
    Workflow.find({ caseId: { $in: caseIds } }).select('caseId steps.stepKey steps.status steps.completionBasis steps.approvedAt steps.submittedAt steps.reviewedAt steps.dueAt steps.correctionRequest').lean(),
    Task.find({ _id: { $in: taskIds } }).select('status workflowStage approvalStatus dueDate').lean(),
    IndependentTask.find({ _id: { $in: taskIds } }).select('status dueDate caseLifecycleCompletedAt').lean(),
  ]);
  const workflowByCase = new Map(workflows.map(w => [String(w.caseId), w]));
  const taskById = new Map<string, any>([...tasks, ...independent].map(t => [String(t._id), t]));
  const handled: mongoose.Types.ObjectId[] = [];
  for (const notification of notifications) {
    if (notification.resolvedAt) { handled.push(notification._id); continue; }
    const workflow = workflowByCase.get(String(notification.caseId));
    const key = notificationStepKey(notification);
    const step = key ? workflow?.steps.find(s => s.stepKey === key) : undefined;
    const task = taskById.get(String(notification.taskId));
    const terminalTask = task && ['Completed', 'Closed', 'Cancelled'].includes(task.status);
    const created = +new Date(notification.createdAt);
    let resolved = false;
    if (key && workflow && !step) resolved = true; // The action was removed.
    else if (step) {
      const superseded = Boolean(step.submittedAt && +new Date(step.submittedAt) > created);
      const returned = Boolean(step.correctionRequest && +new Date(step.correctionRequest.requestedAt) >= created);
      if (notification.type === 'CASE_MANAGEMENT_REVIEW_REQUESTED') {
        resolved = superseded || returned || Boolean(step.reviewedAt) || step.status === 'Completed';
      } else if (notification.type === 'CASE_MANAGEMENT_APPROVAL_REQUESTED') {
        resolved = superseded || returned || Boolean(step.approvedAt) || (step.status === 'Completed' && step.completionBasis !== 'review');
      } else if (notification.type === 'CASE_MANAGEMENT_CHANGES_REQUESTED') {
        resolved = Boolean(step.correctionRequest?.resolvedAt) || ['Awaiting Review', 'Awaiting Approval', 'Completed'].includes(step.status);
      } else if (notification.type === 'TASK_DUE_REMINDER') {
        const oldDue = resolveDeadlineDateTime(notification.deliveryContext?.deadlineAt);
        resolved = isStepWorkDone(step) || Boolean(oldDue && step.dueAt && +oldDue !== +new Date(step.dueAt));
      }
    } else if (task) {
      if (notification.type === 'TASK_APPROVAL_REQUESTED') resolved = terminalTask || ['Approved', 'Rejected'].includes(task.approvalStatus) ||
        (task.approvalStatus !== 'Pending' && task.workflowStage !== 'Awaiting Review' && task.status !== 'Awaiting Review' && (task.status === 'In Progress' || task.workflowStage === 'In Progress'));
      else if (notification.type === 'TASK_ASSIGNED') resolved = terminalTask || Boolean(task.caseLifecycleCompletedAt) || ['In Progress', 'Awaiting Review', 'Awaiting External Action'].includes(task.status);
      else if (notification.type === 'CASE_MANAGEMENT_CHANGES_REQUESTED') resolved = terminalTask || task.status === 'Awaiting Review' || task.approvalStatus === 'Pending';
      else if (notification.type === 'TASK_DUE_REMINDER') {
        const oldDue = resolveDeadlineDateTime(notification.deliveryContext?.deadlineAt);
        const due = resolveDeadlineDateTime(task.dueDate);
        resolved = terminalTask || task.status === 'Awaiting Review' || task.approvalStatus === 'Pending' || Boolean(oldDue && due && +oldDue !== +due);
      }
    }
    if (resolved) handled.push(notification._id);
  }
  if (!handled.length) return;
  await Notification.updateMany({ _id: { $in: handled }, ...audience }, {
    $addToSet: { isReadBy: me, isOpenedBy: me }, $set: { resolvedAt: new Date() },
  });
}
