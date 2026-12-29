import type { ClientSession } from 'mongoose';
import User from '../../../models/userModel';
import Case from '../../../models/caseModel';
import Prospect from '../../../models/prospectModel';
import Flag from '../../../models/clientExperience/redFlagModel';
import Task from '../../independentTasks/models/independentTaskModel';
import { identityMatches } from '../../../utils/caseAssignments';
import { createNotification } from '../../../services/notifyService';
import { SATISFACTION } from '../../../config/clientFeedbackSchema';

export const management = ['managing_partner', 'executive_managing_partner'];
export const partners = [...management, 'senior_partner', 'partner', 'executive_partner', 'associate_partner', 'executive_associate_partner'];
export const partnerFor = (matter: any, prospect: any, users: any[]) => {
  const eligible = users.filter(user => partners.includes(user.role));
  const assigned = eligible.find(user => String(user._id) === String(prospect?.responsiblePartner));
  if (assigned) return assigned;
  for (const value of [matter?.reporting?.reportTemplate?.partnerInCharge, matter?.caseAssignments?.reviewer, matter?.caseAssignments?.signerApprover]) {
    if (!value) continue;
    const matches = eligible.filter(user => String(user._id) === value || identityMatches(value, user.email) || identityMatches(value, user.name));
    if (matches.length === 1) return matches[0];
  }
};
export async function resolvePartners(link: any, session: ClientSession) {
  const matter = link.matterId ? await Case.findById(link.matterId).select('caseAssignments reporting.reportTemplate.partnerInCharge intakeProspectId').session(session).lean() : null;
  const prospectId = link.prospectId || matter?.intakeProspectId;
  const prospect = prospectId || link.matterId ? await Prospect.findOne(prospectId ? { _id: prospectId } : { convertedToMatters: link.matterId }).select('responsiblePartner').session(session).lean() : null;
  const users = await User.find({ isActive: { $ne: false }, $or: [{ role: { $in: partners } }, { _id: link.reviewerId }] }).select('name email role').sort({ _id: 1 }).session(session).lean();
  const manager = users.find(u => management.includes(u.role));
  const owner = partnerFor(matter, prospect, users) || manager || users.find(u => String(u._id) === String(link.reviewerId));
  return { owner, manager: manager || owner };
}

export async function openFlag(link: any, response: any, staff: any, session: ClientSession) {
  const { owner, manager } = staff;
  const reason = [response.overallRating <= 2 && SATISFACTION[response.overallRating - 1], response.wouldRecommend === false && 'Would not recommend'].filter(Boolean).join(' / ');
  const ownerId = response.followUp.assignedTo;
  await Flag.create([{ feedbackRequestId: link._id, matterId: link.matterId, severity: response.severity, reason, assignedPartner: String(ownerId), status: 'Open' }], { session });
  await Task.create([{
    _id: response.taskId, feedbackResponseId: response._id, feedbackDueAt: response.followUp.dueDate,
    taskNumber: 'CX-' + link.requestNumber, title: 'Red Flag follow-up - ' + link.requestNumber,
    description: 'Contact the client within 24 hours and record the outcome in Client Experience under Red Flags.',
    relatedMatterId: link.matterId || null, relatedMatterLabel: link.matterLabel, relatedClient: link.clientName,
    assignee: owner?.name || 'Client Experience', assigneeUserId: ownerId,
    supervisor: manager?.name || 'Managing Partner', supervisorUserId: manager?._id,
    priority: response.severity, status: 'Assigned', createdBy: 'Client Experience',
    startDate: response.submittedAt.toISOString(), dueDate: response.followUp.dueDate.toISOString(),
  }], { session });
  await createNotification({
    type: 'CLIENT_FEEDBACK_FOLLOW_UP', title: response.severity + ' Red Flag - ' + link.clientName,
    message: reason + '. Follow up within 24 hours. ' + link.requestNumber,
    audienceUserIds: [String(ownerId)], audienceRoles: management, severity: 'warning',
    link: '/client-experience?tab=flags&response=' + response._id, dedupeKey: 'feedback:flag:' + response._id,
  }, { session, deferEmailQueue: true });
}

export async function syncFlag(response: any, actor: string, session: ClientSession) {
  const follow = response.followUp;
  const done = follow.status === 'Resolved';
  const state = done ? 'Resolved' : follow.status === 'Open' ? 'Open' : 'In Progress';
  await Flag.updateOne({ feedbackRequestId: response.feedbackRequestId }, {
    $set: { status: state, assignedPartner: String(follow.assignedTo), ...(done ? { resolvedAt: follow.resolvedAt, resolvedBy: actor, resolution: follow.resolution } : {}) },
    ...(!done ? { $unset: { resolvedAt: 1, resolvedBy: 1, resolution: 1 } } : {}),
  }, { session });
  if (!response.taskId) return;
  const owner = await User.findById(follow.assignedTo).select('name').session(session);
  await Task.updateOne({ _id: response.taskId, feedbackResponseId: response._id }, {
    $set: { status: done ? 'Completed' : state === 'Open' ? 'Assigned' : 'In Progress',
      assigneeUserId: follow.assignedTo, assignee: owner?.name || 'Client Experience', lastActionBy: actor,
      ...(done ? { completedAt: follow.resolvedAt } : {}) },
    ...(!done ? { $unset: { completedAt: 1 } } : {}),
  }, { session });
}
