import Case from '../../../models/caseModel';
import Prospect from '../../../models/prospectModel';
import User from '../../../models/userModel';
import Workflow from '../../../models/workflowInstanceModel';
import Invitation from '../../../models/clientExperience/feedbackRequestModel';
import { createNotification } from '../../../services/notifyService';
import { validEmail } from '../../../services/emailResendService';
import { feedbackSettings, generateFeedbackLink, sendFeedbackInvitation, FEEDBACK_MANAGERS } from './feedbackPortalService';
import { partnerFor, partners } from './feedbackAlerts';
import type { AuthRequest } from '../../../middleware/authMiddleware';

const DAY = 86400000;
const mid = 'MID_MATTER_FEEDBACK';
const completion = 'MATTER_COMPLETION_FEEDBACK';
const coordinators = [...FEEDBACK_MANAGERS, 'executive_assistant', 'senior_executive_assistant'];
const staff = () => User.find({ isActive: { $ne: false }, role: { $in: [...coordinators, ...partners] } }).select('name email role').sort({ _id: 1 }).lean();
const invite = async (item: any, users: any[], feedbackType: string, automationKey: string, triggerReason: string) => {
  const lost = feedbackType === 'LOST_PROSPECT_FEEDBACK';
  const actor = users.find(u => coordinators.includes(u.role));
  if (!actor) throw new Error('A Client Experience coordinator is required.');
  const owner = partnerFor(lost ? null : item, lost ? item : null, users) || actor;
  const req = { user: { id: String(actor._id), name: actor.name, role: actor.role, email: actor.email } } as AuthRequest;
  const primary = item.clientContacts?.find((c: any) => c.isPrimary) || item.clientContacts?.[0];
  const report = item.reporting?.reportTemplate;
  const email = String(lost ? item.contact?.email || '' : report?.clientEmail || primary?.email || '').trim();
  const target = lost ? { prospectId: String(item._id) } : { matterId: String(item._id) };
  let generated;
  try {
    generated = await generateFeedbackLink({
      ...target, feedbackType, reviewerId: String(owner._id), clientEmail: validEmail(email) ? email : '',
      clientName: String(lost ? item.clientName : report?.clientName || primary?.name || item.parties || item.caseNo).slice(0, 300),
    }, req, { automationKey, triggerReason });
  } catch (error: any) {
    if (error.code === 11000) return; // Another worker has already claimed this event.
    throw error;
  }
  const { link, token } = generated;
  const delivery = link.clientEmail ? await sendFeedbackInvitation(String(link._id), { token }, req).catch(() => null) : null;
  if (!delivery?.sent) await createNotification({
    type: 'CLIENT_FEEDBACK_FOLLOW_UP', severity: 'warning', title: 'Feedback invitation needs attention',
    message: link.requestNumber + ' - ' + (link.clientEmail ? 'Delivery failed.' : 'No valid email.') + ' Regenerate and share the link.',
    audienceRoles: coordinators, audienceUserIds: [String(owner._id)], link: '/client-experience?tab=links', dedupeKey: 'feedback:unsent:' + link._id,
  }, { deferEmailQueue: true });
};

export async function inviteLostProspect(item: any, users?: any[]) {
  const key = 'loss:' + item._id;
  if (await Invitation.exists({ automationKey: key })) return;
  await createNotification({
    type: 'CLIENT_FEEDBACK_FOLLOW_UP', title: 'Lost prospect assessment required', message: item.prospectNo + ' - ' + item.clientName,
    audienceRoles: coordinators, audienceUserIds: [item.responsiblePartner, item.responsibleAssociate].filter(Boolean).map(String),
    link: '/client-experience?tab=assessments', dedupeKey: 'feedback:' + key + ':0',
  }, { deferEmailQueue: true });
  await invite(item, users || await staff(), 'LOST_PROSPECT_FEEDBACK', key, 'Non-Converted');
}

export function latestMilestone(workflow: any, rules: any[]) {
  const steps = workflow.steps.filter((s: any) => !workflow.deletedStepKeys?.includes(s.stepKey));
  let latest: { at: number; trigger: string; key: string } | undefined;
  for (const rule of rules) {
    if (String(workflow.templateId) !== rule.templateId) continue;
    const group = steps.filter((s: any) => (rule.scope === 'stage' ? s.stageKey : s.stepKey) === rule.key);
    if (!group.length || group.some((s: any) => s.status !== 'Completed')) continue;
    const at = Math.max(...group.map((s: any) => +new Date(s.approvedAt || s.completedAt || 0)));
    if (at >= +new Date(rule.from) && (!latest || latest.at < at)) latest = { at, trigger: rule.trigger, key: rule.scope + ':' + rule.key };
  }
  return latest;
}

const fields = 'caseNo clientContacts reporting.reportTemplate parties caseAssignments workflowStartDate createdAt feedbackClosureAt status';
const attempt = async (id: unknown, run: () => Promise<void>) => {
  try { await run(); } catch (error: any) { console.error('[client-experience] Invitation pending', id, error.name, error.code); }
};

export async function processClosures(users: any[]) {
  const pending = await Case.find({ feedbackClosurePending: true }).select(fields).lean();
  for (const item of pending) await attempt(item._id, async () => {
    const key = 'completion:' + item._id + ':' + Number(item.feedbackClosureAt);
    const criteria = { matterId: item._id, deletedAt: null, nativeVersion: { $exists: true }, feedbackType: completion, revokedAt: { $exists: false } };
    const recent = new Date(+new Date(item.feedbackClosureAt!) - 14 * DAY);
    const delivered = await Invitation.exists({ ...criteria, $or: [
      { completedAt: { $gte: recent } }, { expiresAt: { $gt: new Date() }, $or: [{ sentAt: { $gte: recent } }, { sharedAt: { $gte: recent } }] },
    ] });
    if (!delivered && !await Invitation.exists({ automationKey: key })) {
      await invite(item, users, completion, key, 'Before matter closure');
    }
    if (delivered || await Invitation.exists({ ...criteria, automationKey: key, sentAt: { $exists: true }, expiresAt: { $gt: new Date() } })) {
      await Case.updateOne({ _id: item._id, feedbackClosurePending: true, feedbackClosureAt: item.feedbackClosureAt! }, {
        $set: { status: 'Closed', 'workflowProgress.status': 'Completed' }, $unset: { feedbackClosurePending: 1, feedbackClosureAt: 1 },
      });
    }
  });
}

let lastPeriodicScan = 0;
export async function runFeedbackAutomation(now = new Date(), force = false) {
  const users = await staff();
  await processClosures(users);
  const periodic = force || +now - lastPeriodicScan >= 15 * 60000;
  const settings = await feedbackSettings();
  if (periodic) {
    const pending = await Prospect.find({ lossReviewStatus: { $exists: true }, stage: 'Non-Converted' }).select('clientName prospectNo contact.email responsiblePartner responsibleAssociate').lean();
    const handled = new Set((await Invitation.distinct('prospectId', { automationKey: /^loss:/ })).map(String));
    for (const p of pending) if (!handled.has(String(p._id))) await attempt(p._id, () => inviteLostProspect(p, users));
    lastPeriodicScan = +now;
  }
  const rules = settings.milestoneRules || [];
  const events = new Map<string, NonNullable<ReturnType<typeof latestMilestone>>>();
  if (rules.length) {
    const since = new Date(Math.min(...rules.map((r: any) => +new Date(r.from))));
    const workflows = await Workflow.find({ status: 'Active', templateId: { $in: rules.map((r: any) => r.templateId) },
      $or: [{ 'steps.completedAt': { $gte: since } }, { 'steps.approvedAt': { $gte: since } }],
    }).select('caseId templateId deletedStepKeys steps.stageKey steps.stepKey steps.status steps.completedAt steps.approvedAt').lean();
    for (const workflow of workflows) {
      const event = latestMilestone(workflow, rules);
      if (event) events.set(String(workflow.caseId), event);
    }
  }
  const checkAge = periodic && settings.quarterly !== false;
  if (!checkAge && !events.size) return;
  const matters = await Case.find({
    status: { $in: ['Active', 'In Progress'] }, feedbackClosurePending: { $ne: true }, matterTiming: { $ne: 'historical' },
    'workflowProgress.status': { $ne: 'Completed' }, ...(!checkAge ? { _id: { $in: [...events.keys()] } } : {}),
  }).select(fields).lean();
  // Retain previous invitation dates, including deletions, so cleanup cannot trigger another email.
  const dates = await Invitation.aggregate([{ $match: { feedbackType: mid, nativeVersion: { $exists: true }, matterId: { $in: matters.map(m => m._id) } } },
    { $group: { _id: '$matterId', last: { $max: '$createdAt' } } }]);
  const latest = new Map(dates.map(row => [String(row._id), +row.last]));
  for (const item of matters) {
    const id = String(item._id);
    const last = latest.get(id) || 0;
    const event = events.get(id);
    const milestone = event && event.at > last && event.at - last >= 7 * DAY;
    const start = last || +new Date(item.workflowStartDate || item.createdAt);
    if (!milestone && !(checkAge && +now - start >= 90 * DAY)) continue;
    const key = 'mid:' + id + ':' + start;
    await attempt(id, () => invite(item, users, mid, key, milestone ? event.trigger : '90-day check-in'));
  }
}
