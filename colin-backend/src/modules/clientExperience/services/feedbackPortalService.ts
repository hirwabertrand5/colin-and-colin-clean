import { FEEDBACK_INBOX, wasFeedbackTestInbox } from '../../../config/feedbackDelivery';
import { EXPERIENCE_VERSION, answerLabel } from '../../../config/clientFeedbackSchema';
import { openFlag, syncFlag, resolvePartners, partnerFor, partners } from './feedbackAlerts';
import { validateRules } from './feedbackRules';
import mongoose from 'mongoose';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import RequestModel from '../../../models/clientExperience/feedbackRequestModel';
import ResponseModel from '../../../models/clientExperience/feedbackResponseModel';
import Settings from '../../../models/clientExperience/feedbackPortalSettingsModel';
import Complaint from '../../../models/clientExperience/complaintModel';
import RedFlag from '../../../models/clientExperience/redFlagModel';
import User from '../../../models/userModel';
import Case from '../../../models/caseModel';
import Prospect from '../../../models/prospectModel';
import EmailDelivery from '../../../models/emailDeliveryModel';
import AuditLog from '../../../models/auditLogModel';
import Notification from '../../../models/notificationModel';
import type { AuthRequest } from '../../../middleware/authMiddleware';
import { caseMatchesAssigneeCanonical } from '../../../utils/caseAssignments';
import { createNotification } from '../../../services/notifyService';
import { publicClientOrigin } from '../../../services/digitalIntakeService';
import { getEmailConfiguration, sendEmailResend, validEmail } from '../../../services/emailResendService';
import { brandedEmail, emailAction, emailDate, emailParagraph, escapeEmailText } from '../../../services/emailBranding';
import { FEEDBACK_QUESTIONS, FEEDBACK_REASONS, FEEDBACK_TYPES, FEEDBACK_VERSION } from '../../../config/clientFeedbackSchema';

export const FEEDBACK_STAFF = ['managing_director', 'managing_partner', 'executive_managing_partner', 'senior_partner', 'partner', 'executive_partner', 'associate_partner', 'executive_associate_partner', 'executive_assistant', 'senior_executive_assistant', 'associate', 'senior_associate', 'trainee_associate', 'originating_attorney'];
export const FEEDBACK_MANAGERS = ['managing_director', 'managing_partner', 'executive_managing_partner'];
const COORDINATORS = [...FEEDBACK_MANAGERS, 'executive_assistant', 'senior_executive_assistant'];
export const canConfigureFeedback = (req: AuthRequest) => COORDINATORS.includes(req.user?.role || '');
export class FeedbackError extends Error {
  constructor(public status: number, message: string, public code = 'FEEDBACK_ERROR') { super(message); }
}
const fail = (status: number, message: string, code?: string): never => { throw new FeedbackError(status, message, code); };
const text = (value: unknown, max = 5000) => {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max) return fail(400, `Enter text of no more than ${max} characters.`);
  return value.trim();
};
const id = (value: unknown) => typeof value === 'string' && /^[a-f\d]{24}$/i.test(value) ? value : fail(400, 'Invalid record identifier.');
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const event = (action: string, actor: string, detail = '') => ({ action, actor, detail, at: new Date() });
const native = { deletedAt: null, nativeVersion: { $exists: true } };
const asObject = (doc: any): any => typeof doc?.toObject === 'function' ? doc.toObject() : { ...doc };
export const feedbackLinkStatus = (link: any) => link.completedAt ? 'Submitted' : link.revokedAt ? 'Revoked' : +new Date(link.expiresAt) <= Date.now() ? 'Expired' : link.draftSavedAt ? 'In progress' : link.openedAt ? 'Opened' : 'Created';
const safeLink = (doc: any) => {
  const out = asObject(doc);
  for (const key of ['tokenHash', 'uniqueToken', 'draft', 'emailClaim']) delete out[key];
  return { ...out, linkStatus: feedbackLinkStatus(out), emailStatus: out.emailStatus === 'Sending' && +new Date(out.emailLeaseUntil || 0) < Date.now() ? 'Failed' : out.emailStatus };
};
const urlFor = (token: string) => `${publicClientOrigin()}/feedback/form/${token}`;
const assigned = (matter: any, req: AuthRequest) => caseMatchesAssigneeCanonical(matter, req.user!.email) || caseMatchesAssigneeCanonical(matter, req.user!.name) || String(matter.assignedTo || '') === req.user!.id;
const matterRows = async (req: AuthRequest) => {
  const rows = await Case.find().select('_id caseNo parties clientContacts reporting.reportTemplate.clientName reporting.reportTemplate.clientEmail status assignedTo caseAssignments').lean();
  return (canConfigureFeedback(req) ? rows : rows.filter(row => assigned(row, req))).map(row => {
    const primary = row.clientContacts?.find(contact => contact.isPrimary) || row.clientContacts?.[0];
    return { ...row, clientName: row.reporting?.reportTemplate?.clientName || primary?.name || row.parties, clientEmail: row.reporting?.reportTemplate?.clientEmail || primary?.email || '' };
  });
};
const scope = async (req: AuthRequest): Promise<any> => canConfigureFeedback(req) ? {} : { $or: [
  { prospectId: { $in: await Prospect.find({ $or: [{ responsiblePartner: req.user!.id }, { responsibleAssociate: req.user!.id }] }).distinct('_id') } },
  { createdBy: req.user!.id }, { reviewerId: req.user!.id }, { matterId: { $in: (await matterRows(req)).map(row => row._id) } },
  { _id: { $in: await ResponseModel.find({ deletedAt: null, 'followUp.assignedTo': req.user!.id }).distinct('feedbackRequestId') } },
] };
export const authorizedFeedback = async (recordId: unknown, req: AuthRequest, session: mongoose.ClientSession | null = null): Promise<any> => {
  const link = await RequestModel.findOne({ _id: id(recordId), ...native, ...await scope(req) }).session(session);
  return link || fail(404, 'Feedback invitation not found.');
};
export const feedbackSettings = async (): Promise<any> => {
  const settings = await Settings.findOne({ key: 'feedback' }).lean();
  if (!settings) return { notificationEmail: FEEDBACK_INBOX, defaultExpiryDays: 14, lowRatingThreshold: 2 };
  if (wasFeedbackTestInbox(settings.notificationEmail)) {
    // Migrate only the retired address. Preserve a coordinator's concurrent update.
    const updated = await Settings.findOneAndUpdate(
      { _id: settings._id, notificationEmail: settings.notificationEmail },
      { $set: { notificationEmail: FEEDBACK_INBOX } },
      { returnDocument: 'after' },
    ).lean();
    return updated || feedbackSettings();
  }
  return { ...settings, notificationEmail: settings.notificationEmail || FEEDBACK_INBOX };
};
export const feedbackConfiguration = async (req: AuthRequest) => ({
  settings: await feedbackSettings(), canConfigure: canConfigureFeedback(req), canViewAll: canConfigureFeedback(req),
  types: FEEDBACK_TYPES, questions: FEEDBACK_QUESTIONS, reasons: FEEDBACK_REASONS,
  email: getEmailConfiguration(),
});
export const updateFeedbackSettings = async (body: any, req: AuthRequest) => {
  if (!canConfigureFeedback(req)) fail(403, 'Only client experience coordinators can change these settings.');
  const notificationEmail = text(body.notificationEmail, 254).toLowerCase();
  const defaultExpiryDays = Number(body.defaultExpiryDays), lowRatingThreshold = Number(body.lowRatingThreshold);
  if (!validEmail(notificationEmail)) fail(400, 'Enter a valid receiving email address.');
  if (wasFeedbackTestInbox(notificationEmail)) fail(400, 'The feedback test inbox has been retired. Enter a firm email address.');
  if (!Number.isInteger(defaultExpiryDays) || defaultExpiryDays < 1 || defaultExpiryDays > 30) fail(400, 'Link validity must be between 1 and 30 days.');
  if (!Number.isInteger(lowRatingThreshold) || lowRatingThreshold < 1 || lowRatingThreshold > 4) fail(400, 'The low-rating threshold must be between 1 and 4.');
  const milestoneRules = await validateRules(body.milestoneRules, (await feedbackSettings()).milestoneRules || []);
  const saved = await Settings.findOneAndUpdate({ key: 'feedback' }, { $set: { notificationEmail, defaultExpiryDays, lowRatingThreshold, milestoneRules,
    ...(typeof body.quarterly === 'boolean' ? { quarterly: body.quarterly } : {}),
    ...(typeof body.reminders === 'boolean' ? { reminders: body.reminders } : {}), updatedBy: req.user!.id } }, { returnDocument: 'after', upsert: true });
  await audit(req, { requestNumber: 'Feedback settings' }, 'Client experience settings updated');
  return saved;
};
export const feedbackOptions = async (req: AuthRequest) => {
  const [matters, staff, prospects] = await Promise.all([
    matterRows(req), User.find({ isActive: { $ne: false }, role: { $in: FEEDBACK_STAFF } }).select('_id name role').sort({ name: 1 }).lean(),
    Prospect.find(canConfigureFeedback(req) ? {} : { $or: ['assignedTo', 'responsiblePartner', 'responsibleAssociate'].map(field => ({ [field]: req.user!.id })) }).select('_id prospectNo clientName contact.email stage').sort({ createdAt: -1 }).limit(500).lean(),
  ]);
  return { matters, staff, prospects };
};
const audit = async (req: AuthRequest | null, link: any, action: string, session: mongoose.ClientSession | null = null,
  auditAction: 'CLIENT_EXPERIENCE_REQUEST_CREATED' | 'CLIENT_EXPERIENCE_LINK_DELETED' | 'CLIENT_EXPERIENCE_RESPONSE_DELETED' = 'CLIENT_EXPERIENCE_REQUEST_CREATED') => {
  await AuditLog.create([{
    caseId: link.matterId || new mongoose.Types.ObjectId('000000000000000000000000'),
    actorName: req?.user?.name || 'Client feedback portal', ...(req?.user?.id ? { actorUserId: req.user.id } : {}),
    action: auditAction, message: action, detail: link.requestNumber,
  }], { session });
};

const canRemoveInvitation = (link: any, req: AuthRequest) =>
  canConfigureFeedback(req) || String(link.createdBy) === req.user!.id;
const needsClosureInvitation = (link: any, matter: any) =>
  link.feedbackType === 'MATTER_COMPLETION_FEEDBACK' && !!matter?.feedbackClosurePending;
const hasOutstandingReview = (response: any) =>
  ((response.followUp?.required || response.severity || response.taskId) && response.followUp?.status !== 'Resolved') ||
  (response.complaintId && response.reviewStatus !== 'Resolved');

// A submitted invitation and its response are one record for deletion. Only the
// response endpoint can retire the pair, so a stale link action cannot erase a new submission.
export const deleteFeedback = async (kind: 'link' | 'response', recordId: unknown, version: unknown, req: AuthRequest) => {
  if (kind === 'response' && !canConfigureFeedback(req)) fail(403, 'Only coordinators can delete feedback responses.');
  const targetId = id(recordId);
  await mongoose.connection.transaction(async session => {
    const response = kind === 'response'
      ? await ResponseModel.findOne({ _id: targetId, ...native }).session(session)
      : null;
    if (kind === 'response' && !response) fail(404, 'Feedback response not found.');
    const link = await authorizedFeedback(response ? String(response.feedbackRequestId) : targetId, req, session);
    if (!canRemoveInvitation(link, req)) fail(403, 'Only the creator or a coordinator can delete this invitation.');
    if (!response && link.completedAt) fail(409, 'This invitation has a response. Review the response before deleting it.');
    if (!Number.isInteger(version) || version !== (response ? response.revision : link.tokenVersion)) {
      fail(409, 'This record changed. Refresh and check it before deleting.');
    }
    if (response && hasOutstandingReview(response)) fail(409, 'Resolve the follow-up or complaint before deleting this response.');
    if (link.feedbackType === 'MATTER_COMPLETION_FEEDBACK' && link.matterId &&
        await Case.exists({ _id: link.matterId, feedbackClosurePending: true }).session(session)) {
      fail(409, 'This matter is awaiting closure. Keep its completion invitation until the matter closes.');
    }
    const now = new Date();
    if (link.emailStatus === 'Sending' && (!link.emailLeaseUntil || link.emailLeaseUntil > now)) fail(409, 'An invitation is being sent. Try again shortly.');
    const deleted = { deletedAt: now, deletedBy: req.user!.id };
    const message = response ? 'Feedback response and link deleted' : 'Feedback link deleted';
    const deliveryFilter = { feedbackRequestId: link._id, category: 'clientExperience' };
    if (response) {
      if (await EmailDelivery.exists({ ...deliveryFilter, status: 'processing', leaseUntil: { $gt: now } }).session(session)) {
        fail(409, 'A feedback email is being sent. Try again shortly.');
      }
      await EmailDelivery.updateMany({ ...deliveryFilter, status: { $in: ['pending', 'processing', 'failed'] } }, {
        $set: { status: 'suppressed', lastCode: 'FEEDBACK_DELETED', lastError: '' }, $unset: { claimId: 1, leaseUntil: 1 },
      }, { session });
      await ResponseModel.updateOne({ _id: response._id }, { $set: deleted, $inc: { revision: 1 } }, { session });
      if (response.severity) await RedFlag.updateMany({ feedbackRequestId: link._id }, { $set: deleted }, { session });
    }
    await RequestModel.updateOne({ _id: link._id }, {
      $set: { ...deleted, revokedAt: now, ...(!response ? { status: 'Cancelled' } : {}) },
      $unset: { tokenHash: 1, draft: 1, draftSavedAt: 1, emailClaim: 1, emailLeaseUntil: 1 },
      $inc: { tokenVersion: 1 }, $push: { activity: event(message, req.user!.name) },
    }, { session });
    const notices = response
      ? { $regex: `^feedback:(unsent:${link._id}$|received:${link._id}$|flag:${response._id}$|followup:${response._id}:|due:${response._id}:)` }
      : `feedback:unsent:${link._id}`;
    await Notification.updateMany({ dedupeKey: notices, resolvedAt: null }, { $set: { resolvedAt: now } }, { session });
    await audit(req, link, message, session, response ? 'CLIENT_EXPERIENCE_RESPONSE_DELETED' : 'CLIENT_EXPERIENCE_LINK_DELETED');
  });
  return { deleted: true };
};

export const generateFeedbackLink = async (body: any, req: AuthRequest, automation?: { automationKey: string; triggerReason: string }) => {
  const settings = await feedbackSettings();
  const clientName = text(body.clientName, 300), clientEmail = text(body.clientEmail, 254).toLowerCase();
  const feedbackType = text(body.feedbackType, 100).toUpperCase().replace(/[ -]+/g, '_');
  if (!clientName) fail(400, 'Enter the client or organization name.');
  if (clientEmail && !validEmail(clientEmail)) fail(400, 'Enter a valid client email address, or leave it blank to share the link yourself.');
  if (!FEEDBACK_TYPES.some(type => type.id === feedbackType)) fail(400, 'Choose a feedback questionnaire.');
  const expiryDays = Number(body.expiryDays ?? settings.defaultExpiryDays);
  if (!Number.isInteger(expiryDays) || expiryDays < 1 || expiryDays > 30) fail(400, 'Choose a whole number between 1 and 30 days.');
  const reviewerId = body.reviewerId ? id(body.reviewerId) : req.user!.id;
  if (!await User.exists({ _id: reviewerId, isActive: { $ne: false }, role: { $in: FEEDBACK_STAFF } })) fail(400, 'Choose an active reviewer.');
  let matter: any = null, prospect: any = null;
  if (body.matterId) {
    matter = await Case.findById(id(body.matterId)).select('caseNo clientName assignedTo caseAssignments');
    if (!matter || (!canConfigureFeedback(req) && !assigned(matter, req))) fail(404, 'Matter not found.');
  }
  if (body.prospectId) {
    prospect = await Prospect.findById(id(body.prospectId)).select('prospectNo assignedTo responsiblePartner responsibleAssociate');
    if (!prospect || (!canConfigureFeedback(req) && !['assignedTo', 'responsiblePartner', 'responsibleAssociate'].some(key => String(prospect[key]) === req.user!.id))) fail(404, 'Prospect not found.');
  }
  if (matter && prospect) fail(400, 'Link this invitation to a matter or a prospect, rather than both.');
  const token = randomBytes(32).toString('base64url');
  const url = urlFor(token);
  const link = await RequestModel.create({
    ...automation,
    nativeVersion: ['MID_MATTER_FEEDBACK', 'MATTER_COMPLETION_FEEDBACK', 'LOST_PROSPECT_FEEDBACK'].includes(feedbackType) ? EXPERIENCE_VERSION : FEEDBACK_VERSION, requestNumber: `FB-${new Date().getUTCFullYear()}-${randomBytes(6).toString('hex').toUpperCase()}`,
    clientName, clientEmail, feedbackType, introduction: text(body.introduction, 2000),
    clientType: matter ? 'matter' : prospect ? 'prospect' : 'client',
    ...(matter ? { matterId: matter._id, matterLabel: matter.caseNo } : {}), ...(prospect ? { prospectId: prospect._id, matterLabel: prospect.prospectNo } : {}),
    reviewerId, createdBy: req.user!.id, tokenHash: hash(token), tokenVersion: 1,
    status: 'Pending', expiresAt: new Date(Date.now() + expiryDays * 86400000),
    activity: [event('Link generated', req.user!.name)],
  } as any);
  await audit(req, link, 'Feedback link generated');
  return { link: safeLink(link), url, token };
};
export const listFeedbackLinks = async (req: AuthRequest) => {
  const filter = { ...native, ...await scope(req), ...(req.query.matterId ? { matterId: id(req.query.matterId) } : {}), ...(req.query.prospectId ? { prospectId: id(req.query.prospectId) } : {}) };
  const links = await RequestModel.find(filter).sort({ createdAt: -1 }).lean();
  return links.map(safeLink);
};
export const changeFeedbackLink = async (recordId: unknown, action: string, body: any, req: AuthRequest) => {
  const link = await authorizedFeedback(recordId, req);
  if (link.completedAt) fail(409, 'Feedback has already been submitted. Create a new invitation for another response.');
  if (link.emailStatus === 'Sending' && +new Date(link.emailLeaseUntil) > Date.now()) fail(409, 'An email is being sent. Please wait before changing this link.');
  const version = link.tokenVersion;
  const token = action === 'regenerate' ? randomBytes(32).toString('base64url') : '';
  const days = Number(body.expiryDays || (await feedbackSettings()).defaultExpiryDays);
  if (token && (!Number.isInteger(days) || days < 1 || days > 30)) fail(400, 'Choose a validity between 1 and 30 days.');
  const update: any = token ? { $set: { tokenHash: hash(token), expiresAt: new Date(Date.now() + days * 86400000), emailStatus: 'Not sent', emailError: '', status: 'Pending', draftRevision: 0 }, $unset: { revokedAt: 1, openedAt: 1, draft: 1, draftSavedAt: 1, sentAt: 1, sharedAt: 1 } } : { $set: { revokedAt: new Date(), status: 'Cancelled' }, $unset: { tokenHash: 1, draft: 1 } };
  update.$inc = { tokenVersion: 1 };
  update.$push = { activity: event(token ? 'Link regenerated' : 'Link revoked', req.user!.name) };
  const changed = await RequestModel.findOneAndUpdate({ _id: link._id, tokenVersion: version, completedAt: { $exists: false }, $or: [{ emailStatus: { $ne: 'Sending' } }, { emailLeaseUntil: { $lte: new Date() } }] }, update, { returnDocument: 'after' });
  if (!changed) fail(409, 'This invitation changed. Refresh and try again.');
  await audit(req, changed, token ? 'Feedback link regenerated' : 'Feedback link revoked');
  return { link: safeLink(changed), ...(token ? { token, url: urlFor(token) } : {}) };
};
const invitationEmail = (link: any, url: string, message: string) => brandedEmail({
  title: 'How was your experience?', eyebrow: 'CLIENT EXPERIENCE', preheader: 'Your perspective helps us improve our service.',
  bodyHtml: emailParagraph(`Dear ${link.clientName},`) + emailParagraph(message || 'Thank you for engaging with Colin & Colin. We would appreciate a few minutes of your time to share your experience.') + emailAction('Share your feedback', url) + emailParagraph(`This private invitation is available until ${emailDate(link.expiresAt)}. No account is required.`),
});
export const sendFeedbackInvitation = async (recordId: unknown, body: any, req: AuthRequest) => {
  const link = await authorizedFeedback(recordId, req);
  if (['Submitted', 'Expired', 'Revoked'].includes(feedbackLinkStatus(link))) fail(409, 'This invitation is no longer available to send.');
  const token = text(body.token, 100);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token) || !await RequestModel.exists({ _id: link._id, tokenHash: hash(token), tokenVersion: link.tokenVersion })) fail(409, 'Regenerate the invitation to obtain a fresh link before sending.');
  if (!validEmail(link.clientEmail || '')) fail(400, 'This invitation has no client email address. Copy the link to share it directly.');
  const subject = text(body.subject, 200) || 'We value your feedback — Colin & Colin';
  const message = text(body.message, 5000) || link.introduction;
  const claim = randomUUID(), version = link.tokenVersion;
  const claimed = await RequestModel.findOneAndUpdate({ _id: link._id, tokenVersion: version, completedAt: { $exists: false }, revokedAt: { $exists: false }, expiresAt: { $gt: new Date() }, $or: [{ emailStatus: { $ne: 'Sending' } }, { emailLeaseUntil: { $lte: new Date() } }] }, { $set: { emailStatus: 'Sending', emailClaim: claim, emailLeaseUntil: new Date(Date.now() + 120000) } }, { returnDocument: 'after' });
  if (!claimed) fail(409, 'This invitation changed or an email is already being sent.');
  const result = await sendEmailResend([link.clientEmail], subject, invitationEmail(link, urlFor(token), message), { idempotencyKey: `feedback/${link._id}/${version}/${link.resendCount || 0}` });
  const updated = await RequestModel.findOneAndUpdate({ _id: link._id, emailClaim: claim }, {
    $set: { emailStatus: result.ok ? 'Sent' : 'Failed', emailError: result.ok ? '' : result.error, ...(result.ok ? { sentAt: new Date(), lastResentAt: new Date() } : {}) },
    $unset: { emailClaim: 1, emailLeaseUntil: 1 }, ...(result.ok ? { $inc: { resendCount: 1 } } : {}),
    $push: { activity: event(result.ok ? 'Invitation emailed' : 'Email failed', req.user!.name) },
  }, { returnDocument: 'after' });
  return { sent: result.ok, link: safeLink(updated), ...(!result.ok ? { message: result.error, code: result.code } : {}) };
};
const publicLink = async (token: string, session: mongoose.ClientSession | null = null): Promise<any> => {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) fail(404, 'This feedback link is invalid. Please request a new invitation.');
  const link: any = await RequestModel.findOne({ ...native, tokenHash: hash(token) }).select('+draft').session(session);
  if (!link) fail(404, 'This feedback link is invalid or has been replaced. Please request a new invitation.');
  if (!link.completedAt && (link.revokedAt || +new Date(link.expiresAt) <= Date.now())) fail(410, 'This feedback invitation has expired or was revoked. Please contact the firm for a new link.');
  return link;
};
export const publicFeedbackDetails = async (token: string) => {
  const link = await publicLink(token);
  if (link.completedAt) return { submitted: true, submittedAt: link.completedAt };
  if (!link.openedAt) await RequestModel.updateOne({ _id: link._id, openedAt: { $exists: false }, tokenVersion: link.tokenVersion, completedAt: { $exists: false } }, { $set: { openedAt: new Date() }, $push: { activity: event('Form opened', 'Client') } });
  return { clientName: link.clientName, feedbackType: link.feedbackType, introduction: link.introduction, expiresAt: link.expiresAt, version: link.nativeVersion, questions: FEEDBACK_QUESTIONS, reasons: FEEDBACK_REASONS, draft: link.draft || {}, draftRevision: link.draftRevision || 0, draftSavedAt: link.draftSavedAt };
};
const answers = (body: any, link: any, complete: boolean) => {
  const lost = link.feedbackType === 'LOST_PROSPECT_FEEDBACK';
  const modern = link.nativeVersion === EXPERIENCE_VERSION;
  const mid = modern && link.feedbackType === 'MID_MATTER_FEEDBACK';
  const completion = modern && link.feedbackType === 'MATTER_COMPLETION_FEEDBACK';
  if ((lost && body.overallRating != null) || ((lost || mid) && (body.wouldRecommend != null || body.wouldInstructAgain != null))) {
    fail(400, 'Please answer only the questions on this form.');
  }
  const out: any = {};
  if (body.overallRating !== undefined && body.overallRating !== null && body.overallRating !== '') {
    if (typeof body.overallRating !== 'number' || !Number.isInteger(body.overallRating) || body.overallRating < 1 || body.overallRating > 5) fail(400, 'Choose an overall rating between 1 and 5.');
    out.overallRating = body.overallRating;
  } else if (complete && !lost) fail(400, 'Please rate your overall experience.');
  for (const field of ['wouldRecommend', 'wouldInstructAgain']) {
    if (body[field] !== undefined && body[field] !== null && body[field] !== '') {
      if (typeof body[field] !== 'boolean' && !(completion && body[field] === 'Maybe')) fail(400, 'Choose an available answer.');
      out[field] = body[field];
    } else if (complete && !lost && !mid) fail(400, 'Please answer the recommendation and future instruction questions.');
  }
  out.comments = text(body.comments);
  if (lost) {
    out.primaryReasonCategory = text(body.primaryReasonCategory, 100);
    out.primaryReasonDetail = text(body.primaryReasonDetail, 300);
    const group = FEEDBACK_REASONS.find(group => group.category === out.primaryReasonCategory);
    if ((complete || out.primaryReasonCategory) && !group) fail(400, 'Choose the main reason you did not proceed.');
    if ((complete || out.primaryReasonDetail) && !(group?.options as readonly string[] | undefined)?.includes(out.primaryReasonDetail)) fail(400, 'Choose a reason from the available options.');
  }
  return out;
};
export const saveFeedbackDraft = async (token: string, body: any) => {
  const link = await publicLink(token);
  if (link.completedAt) fail(409, 'Your feedback has already been submitted.');
  if (!Number.isInteger(body.revision) || body.revision < 0) fail(400, 'A valid draft revision is required.');
  const draft = answers(body.answers || {}, link, false);
  const changed: any = await RequestModel.findOneAndUpdate({ _id: link._id, tokenVersion: link.tokenVersion, draftRevision: body.revision, completedAt: { $exists: false }, revokedAt: { $exists: false }, expiresAt: { $gt: new Date() } }, { $set: { draft, draftSavedAt: new Date() }, $inc: { draftRevision: 1 } }, { returnDocument: 'after' });
  if (!changed) fail(409, 'Your feedback changed in another tab. Reload before saving again.');
  return { revision: changed.draftRevision, savedAt: changed.draftSavedAt };
};
const queueResponseEmails = async (link: any, response: any, settings: any, session: mongoose.ClientSession) => {
  const reviewUrl = `${publicClientOrigin()}/client-experience?tab=responses&response=${response._id}`;
  const summary = brandedEmail({ title: 'New client feedback received', eyebrow: 'CLIENT EXPERIENCE', preheader: `${link.clientName} has submitted feedback.`,
    bodyHtml: emailParagraph(`${link.clientName} submitted feedback. Reference: ${link.requestNumber}.`)
      + (response.overallRating ? emailParagraph(`Overall rating: ${response.overallRating} / 5`) : emailParagraph(`Reason: ${response.primaryReasonCategory} — ${response.primaryReasonDetail}`))
      + (response.wouldRecommend != null ? emailParagraph(`Would recommend: ${answerLabel(response.wouldRecommend)}. Would instruct again: ${answerLabel(response.wouldInstructAgain)}.`) : '')
      + (response.comments ? emailParagraph(response.comments) : '') + emailAction('Review feedback', reviewUrl), note: 'Client feedback is confidential. Review and record follow-up in the Client Experience workspace.' });
  const receipt = brandedEmail({
    title: 'Thank you for your feedback', eyebrow: 'FEEDBACK RECEIVED', preheader: 'Your feedback has been received.',
    bodyHtml: emailParagraph(`Dear ${link.clientName},`) + emailParagraph('Thank you for sharing your experience. Your feedback has been received and will be reviewed by our team.'),
  });
  const messages = [
    { kind: 'summary', to: settings.notificationEmail, subject: `Feedback received: ${link.clientName} · ${link.requestNumber}`, html: summary },
    ...(link.clientEmail ? [{ kind: 'receipt', to: link.clientEmail, subject: 'Thank you for your feedback', html: receipt }] : []),
  ];
  await EmailDelivery.create(messages.map(message => ({ key: `feedback:live:${link._id}:${message.kind}:${message.to}`, feedbackRequestId: link._id, category: 'clientExperience', to: message.to, subject: message.subject, html: message.html, status: 'pending', nextAttemptAt: new Date() })), { session, ordered: true });
};
export const submitFeedback = async (token: string, body: any) => {
  const settings = await feedbackSettings();
  const session = await mongoose.startSession();
  let result: any;
  try {
    await session.withTransaction(async () => {
      const link = await publicLink(token, session);
      if (link.completedAt) { result = { submittedAt: link.completedAt, alreadySubmitted: true }; return; }
      if (body.version !== link.nativeVersion) fail(409, 'The questionnaire has changed. Reload this page before submitting.');
      const data = answers(body.answers || {}, link, true);
      const redFlag = data.overallRating <= 2 || data.wouldRecommend === false;
      const staff = redFlag ? await resolvePartners(link, session) : null;
      const submittedAt = new Date();
      const needsFollowUp = redFlag || (typeof data.overallRating === 'number' && data.overallRating <= settings.lowRatingThreshold) || data.wouldRecommend === false || data.wouldInstructAgain === false || data.primaryReasonCategory === 'Service Experience';
      const [response]: any[] = await ResponseModel.create([{
        feedbackRequestId: link._id, nativeVersion: link.nativeVersion, submittedAt, ...(redFlag ? { severity: data.overallRating === 1 ? 'Critical' : 'High', taskId: new mongoose.Types.ObjectId() } : {}), responseSource: 'Native Survey', ...data,
        reviewStatus: needsFollowUp ? 'Follow-up' : 'New', followUp: { required: needsFollowUp, status: 'Open', assignedTo: staff?.owner?._id || link.reviewerId, ...(needsFollowUp ? { dueDate: new Date(+submittedAt + (redFlag ? 1 : 3) * 86400000) } : {}) },
      }], { session });
      const claimed = await RequestModel.updateOne({ _id: link._id, tokenVersion: link.tokenVersion, completedAt: { $exists: false }, revokedAt: { $exists: false }, expiresAt: { $gt: new Date() } }, { $set: { completedAt: response.submittedAt, status: 'Completed' }, $unset: { draft: 1 }, $push: { activity: event('Feedback submitted', 'Client') } }, { session });
      if (!claimed.modifiedCount) fail(409, 'This invitation changed. Please reload before submitting.');
      if (redFlag) await openFlag(link, response, staff, session);
      await queueResponseEmails(link, response, settings, session);
      await createNotification({ type: 'CLIENT_FEEDBACK_RECEIVED', title: `Feedback received: ${link.clientName}`, message: `${link.requestNumber}${needsFollowUp ? ' · Follow-up required' : ''}`, severity: needsFollowUp ? 'warning' : 'info', audienceUserIds: [...new Set([link.createdBy, link.reviewerId].filter(Boolean).map(String))], audienceRoles: COORDINATORS, link: `/client-experience?tab=responses&response=${response._id}`, dedupeKey: `feedback:received:${link._id}` }, { session, deferEmailQueue: true });
      await audit(null, link, 'Client feedback submitted', session);
      result = { submittedAt: response.submittedAt };
    });
  } finally { await session.endSession(); }
  return result;
};
export const dashboardAlerts = async (req: AuthRequest) => {
  if (!canConfigureFeedback(req)) fail(403, 'Access denied.');
  const active = { deletedAt: null, severity: { $in: ['High', 'Critical'] }, 'followUp.status': { $ne: 'Resolved' } };
  const [flags, overdue, approvals, closures] = await Promise.all([
    ResponseModel.countDocuments(active),
    ResponseModel.countDocuments({ ...active, 'followUp.dueDate': { $lte: new Date() } }),
    Prospect.countDocuments({ lossReviewStatus: 'Awaiting approval' }),
    Case.countDocuments({ feedbackClosurePending: true }),
  ]);
  return { flags, overdue, approvals, closures };
};
export const feedbackWorkspace = async (req: AuthRequest) => {
  const links = await listFeedbackLinks(req);
  const [matters, prospects, users] = await Promise.all([
    Case.find({ _id: { $in: links.map(l => l.matterId).filter(Boolean) } }).select('caseAssignments reporting.reportTemplate.partnerInCharge feedbackClosurePending caseType matterType').lean(),
    Prospect.find({ _id: { $in: links.map(l => l.prospectId).filter(Boolean) } }).select('responsiblePartner responsibleAssociate').lean(),
    User.find({ role: { $in: FEEDBACK_STAFF } }).select('name email role').lean(),
  ]);
  const byMatter = new Map(matters.map(m => [String(m._id), m]));
  const byProspect = new Map(prospects.map(p => [String(p._id), p]));
  const names = new Map(users.flatMap(u => [[String(u._id), u.name], [u.email, u.name]] as const));
  const eligible = users.filter(u => partners.includes(u.role));
  const deletableSubmissions = new Set<string>();
  for (const link of links) {
    const matter = byMatter.get(String(link.matterId)), prospect = byProspect.get(String(link.prospectId));
    link.partner = partnerFor(matter, prospect, eligible)?.name;
    const associate = matter?.caseAssignments?.initiator || String(prospect?.responsibleAssociate || '');
    link.associate = names.get(associate) || (matter ? associate : '');
    link.matterType = matter?.matterType || matter?.caseType;
    const available = !needsClosureInvitation(link, matter) && link.emailStatus !== 'Sending';
    link.canDelete = available && !link.completedAt && canRemoveInvitation(link, req);
    if (available && link.completedAt && canConfigureFeedback(req)) deletableSubmissions.add(String(link._id));
  }
  const ids = links.map(link => link._id);
  const responses: any[] = await ResponseModel.find({ deletedAt: null, feedbackRequestId: { $in: ids } }).sort({ submittedAt: -1 }).lean();
  const deliveries = await EmailDelivery.find({ feedbackRequestId: { $in: ids }, category: 'clientExperience' }).select('feedbackRequestId to status attempts lastError createdAt').sort({ createdAt: -1 }).lean();
  for (const response of responses) {
    response.ownerName = names.get(String(response.followUp?.assignedTo));
    response.canDelete = deletableSubmissions.has(String(response.feedbackRequestId)) && !hasOutstandingReview(response);
  }
  const ratings = responses.filter(response => typeof response.overallRating === 'number');
  const recommendations = responses.filter(response => response.wouldRecommend != null);
  return { links, responses, deliveries, metrics: {
    invitations: links.length, responses: responses.length,
    awaitingResponse: links.filter(link => ['Created', 'Opened', 'In progress'].includes(link.linkStatus)).length,
    averageRating: ratings.length ? ratings.reduce((total, response) => total + response.overallRating, 0) / ratings.length : null,
    recommendationRate: recommendations.length ? recommendations.filter(response => response.wouldRecommend === true).length / recommendations.length * 100 : null,
    responseRate: links.length ? responses.length / links.length * 100 : null,
    awaitingReview: responses.filter(response => response.reviewStatus === 'New').length,
    openFollowUps: responses.filter(response => response.followUp?.required && response.followUp.status !== 'Resolved').length,
  } };
};
export const reviewFeedback = async (responseId: unknown, body: any, req: AuthRequest) => {
  const session = await mongoose.startSession();
  let result: any;
  try {
    await session.withTransaction(async () => {
      const response: any = await ResponseModel.findOne({ _id: id(responseId), deletedAt: null }).session(session);
      if (!response) fail(404, 'Feedback response not found.');
      const link = await authorizedFeedback(String(response.feedbackRequestId), req, session);
      if (!Number.isInteger(body.revision) || body.revision !== response.revision) fail(409, 'This response was updated by another reviewer. Refresh before saving.');
      const status = text(body.reviewStatus, 40);
      if (!['Reviewed', 'Follow-up', 'Resolved'].includes(status)) fail(400, 'Choose a valid review status.');
      const reviewNotes = text(body.reviewNotes);
      const followUp = { ...(response.followUp?.toObject?.() || response.followUp || {}) };
      if (status === 'Follow-up') followUp.required = true;
      if (body.followUp) {
        if (body.followUp.assignedTo) {
          const ownerId = id(body.followUp.assignedTo);
          if (!await User.exists({ _id: ownerId, isActive: { $ne: false }, role: { $in: FEEDBACK_STAFF } }).session(session)) fail(400, 'Choose an active follow-up owner.');
          followUp.assignedTo = ownerId;
        }
        if (body.followUp.dueDate && !response.severity) {
          const date = text(body.followUp.dueDate, 30);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) fail(400, 'Enter a valid follow-up date.');
          followUp.dueDate = new Date(`${date}T15:00:00.000Z`);
        }
        if (body.followUp.status) {
          if (!['Open', 'In progress', 'Resolved'].includes(body.followUp.status)) fail(400, 'Choose a valid follow-up status.');
          followUp.status = body.followUp.status;
        }
        followUp.resolution = text(body.followUp.resolution);
      }
      if (status === 'Resolved') followUp.status = 'Resolved';
      if ((response.complaintId || body.recordComplaint) && status === 'Resolved' && !followUp.resolution && !reviewNotes) fail(400, 'Record the complaint resolution before closing this review.');
      if (followUp.required && (!followUp.assignedTo || !followUp.dueDate)) fail(400, 'Assign an owner and due date for the follow-up.');
      if (followUp.required && followUp.status === 'Resolved' && !followUp.resolution) fail(400, 'Record the resolution before closing the follow-up.');
      if (followUp.required && followUp.status !== 'Resolved' && status !== 'Follow-up') fail(400, 'Resolve the outstanding follow-up before closing this review.');
      if (followUp.status === 'Resolved') followUp.resolvedAt ||= new Date();
      else delete followUp.resolvedAt;
      let complaintId = response.complaintId;
      if (body.recordComplaint === true && !complaintId) {
        if (!reviewNotes && !response.comments) fail(400, 'Describe the complaint in the review notes.');
        const [complaint] = await Complaint.create([{ ...(link.matterId ? { matterId: link.matterId } : {}), category: 'Client feedback', description: reviewNotes || response.comments, priority: 'High', status: 'Open', assignedTo: String(followUp.assignedTo || link.reviewerId) }], { session });
        complaintId = complaint!._id;
      }
      result = await ResponseModel.findOneAndUpdate({ _id: response._id, revision: body.revision }, { $set: { reviewStatus: status, reviewNotes, reviewedAt: new Date(), reviewedBy: req.user!.id, followUp, ...(complaintId ? { complaintId } : {}) }, $inc: { revision: 1 } }, { returnDocument: 'after', session });
      if (!result) fail(409, 'This response changed. Refresh and try again.');
      await RequestModel.updateOne({ _id: link._id }, { $push: { activity: event(`Review: ${status}`, req.user!.name, reviewNotes) } }, { session });
      if (followUp.required) await syncFlag(result, req.user!.name, session);
      if (complaintId && status === 'Resolved') await Complaint.updateOne({ _id: complaintId }, { $set: { status: 'Resolved', closedAt: new Date(), resolution: followUp.resolution || reviewNotes } }, { session });
      if (followUp.required && followUp.status !== 'Resolved') await createNotification({ type: 'CLIENT_FEEDBACK_FOLLOW_UP', title: `Feedback follow-up: ${link.clientName}`, message: `${link.requestNumber} · Due ${new Date(followUp.dueDate).toLocaleDateString('en-GB', { timeZone: 'Africa/Kigali' })}`, audienceUserIds: [String(followUp.assignedTo)], link: `/client-experience?tab=followups&response=${response._id}`, dedupeKey: `feedback:followup:${response._id}:${response.revision + 1}` }, { session, deferEmailQueue: true });
      if (status === 'Resolved') await Notification.updateMany({ dedupeKey: { $regex: `^feedback:(received:${link._id}|flag:${response._id}|followup:${response._id}:|due:${response._id}:)` } }, { $set: { resolvedAt: new Date() } }, { session });
      await audit(req, link, `Feedback review: ${status}`, session);
    });
  } finally { await session.endSession(); }
  return result;
};
export const confirmHandDelivery = async (recordId: unknown, req: AuthRequest) => {
  const link = await authorizedFeedback(recordId, req);
  if (link.feedbackType !== 'MATTER_COMPLETION_FEEDBACK' || !link.matterId || !canConfigureFeedback(req)) fail(403, 'Only coordinators can confirm manual delivery for a matter.');
  const saved = await RequestModel.findOneAndUpdate({ _id: link._id, tokenVersion: link.tokenVersion, completedAt: { $exists: false }, revokedAt: { $exists: false }, expiresAt: { $gt: new Date() } },
    { $set: { sharedAt: new Date() }, $push: { activity: event('Manual delivery confirmed', req.user!.name) } }, { returnDocument: 'after' });
  if (!saved) fail(409, 'Refresh and use a current invitation.');
  await audit(req, link, 'Manual completion questionnaire delivery confirmed');
  return safeLink(saved);
};
export const retryFeedbackEmails = async (recordId: unknown, req: AuthRequest) => {
  const link = await authorizedFeedback(recordId, req);
  if (!link.completedAt) fail(409, 'No submitted feedback is available for notification retry.');
  await EmailDelivery.updateMany({ feedbackRequestId: link._id, category: 'clientExperience', status: 'failed', lastCode: { $ne: 'RETRY_WINDOW_EXPIRED' } }, { $set: { status: 'pending', nextAttemptAt: new Date(), attempts: 0 } });
  return { queued: true };
};
