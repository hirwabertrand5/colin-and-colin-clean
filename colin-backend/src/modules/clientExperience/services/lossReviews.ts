import mongoose from 'mongoose';
import { LOSS_CATEGORIES } from '../../../config/clientFeedbackSchema';
import type { AuthRequest } from '../../../middleware/authMiddleware';
import Prospect from '../../../models/prospectModel';
import User from '../../../models/userModel';
import Review from '../../../models/clientExperience/lossReviewModel';
import Notification from '../../../models/notificationModel';
import { createNotification } from '../../../services/notifyService';
import { canConfigureFeedback, FeedbackError } from './feedbackPortalService';
import { management, partners } from './feedbackAlerts';

const administrators = ['executive_assistant', 'senior_executive_assistant'];
function permissions(p: any, req: AuthRequest, partnerActive: boolean) {
  const user = req.user!;
  const responsible = String(p.responsiblePartner) === user.id && partners.includes(user.role);
  const canEdit = responsible || administrators.includes(user.role) || String(p.responsibleAssociate) === user.id;
  const canApprove = partnerActive ? responsible : management.includes(user.role);
  return { canEdit, canApprove };
}

export async function listLosses(req: AuthRequest) {
  if (req.query.matterId) return [];
  const rows = await Prospect.find({
    stage: 'Non-Converted', lossReviewStatus: { $exists: true },
    ...(req.query.prospectId ? { _id: req.query.prospectId } : {}),
    ...(!canConfigureFeedback(req) ? { $or: [{ responsiblePartner: req.user!.id }, { responsibleAssociate: req.user!.id }] } : {}),
  }).select('clientName prospectNo estimatedFeeValue responsiblePartner responsibleAssociate lossReviewStatus stageCompletedAt updatedAt convertedToMatters').sort({ stageCompletedAt: -1 }).lean();
  const [reviews, users] = await Promise.all([
    Review.find({ prospectId: { $in: rows.map(p => p._id) } }).lean(),
    User.find({ _id: { $in: rows.flatMap(p => [p.responsiblePartner, p.responsibleAssociate]).filter((v): v is mongoose.Types.ObjectId => !!v) } }).select('name role isActive').lean(),
  ]);
  const byProspect = new Map(reviews.map(r => [String(r.prospectId), r]));
  const byId = new Map(users.map(u => [String(u._id), u]));
  return rows.map(p => {
    const partner = byId.get(String(p.responsiblePartner));
    const active = !!partner && partner.isActive !== false && partners.includes(partner.role);
    return { ...p, ...permissions(p, req, active), review: byProspect.get(String(p._id)),
      partner: active ? partner.name : 'Managing Partner (fallback)', associate: byId.get(String(p.responsibleAssociate))?.name };
  });
}

export async function actOnLoss(id: string, body: any, req: AuthRequest) {
  const { action, category, avoidable, probability } = body;
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  const improvement = typeof body.improvement === 'string' ? body.improvement.trim() : '';
  const user = req.user!;
  const submitting = action === 'submit';
  if (!/^[a-f0-9]{24}$/i.test(id) || !['submit', 'approve', 'return'].includes(action)) throw new FeedbackError(400, 'Invalid assessment action.');
  if (note.length > 3000 || (action === 'return' && !note)) throw new FeedbackError(400, 'Enter a correction note of up to 3,000 characters.');
  if (submitting && (!LOSS_CATEGORIES.includes(category) || typeof avoidable !== 'boolean' || !Number.isFinite(probability) || probability < 0 || probability > 100 || !improvement || improvement.length > 3000)) {
    throw new FeedbackError(400, 'Complete the assessment with a probability from 0 to 100 and a recommendation.');
  }
  const { createMatterFromProspect } = await import('../../../controllers/prospectController');
  return mongoose.connection.transaction(async session => {
    const p = await Prospect.findOne({ _id: id, stage: 'Non-Converted', lossReviewStatus: { $exists: true } }).session(session);
    if (!p) throw new FeedbackError(404, 'Loss not found.');
    const active = !!p.responsiblePartner && !!await User.exists({ _id: p.responsiblePartner, role: { $in: partners }, isActive: { $ne: false } }).session(session);
    const rights = permissions(p, req, active);
    if (!(submitting ? rights.canEdit : rights.canApprove)) throw new FeedbackError(403, 'You are not assigned to perform this action.');
    const review = await Review.findOne({ prospectId: id }).session(session);
    if ((review?.revision ?? 0) !== body.revision || (submitting ? !['Pending assessment', 'Returned'].includes(p.lossReviewStatus!) : p.lossReviewStatus !== 'Awaiting approval' || !review)) {
      throw new FeedbackError(409, 'This loss has changed. Refresh before continuing.');
    }
    const at = new Date();
    const status = submitting ? 'Awaiting approval' : action === 'approve' ? 'Approved' : 'Returned';
    const record = review || new Review({ prospectId: id });
    record.set(submitting ? { category, avoidable, probability, improvement, submittedBy: user.name, decisionNote: '', decidedBy: '', decidedAt: undefined }
      : { decidedBy: user.name, decisionNote: note, decidedAt: at });
    record.revision++;
    record.history.push({ actorId: new mongoose.Types.ObjectId(user.id), actor: user.name, action: status, at, note });
    await record.save({ session });
    p.lossReviewStatus = status;
    if (status === 'Approved') await createMatterFromProspect(p, user.name, 'Closed', session);
    else await p.save({ session });
    await Notification.updateMany({ dedupeKey: { $regex: '^feedback:loss:' + id + ':' } }, { $set: { resolvedAt: at } }, { session });
    await createNotification({
      type: 'CLIENT_FEEDBACK_FOLLOW_UP', title: 'Lost prospect - ' + status, message: p.prospectNo + ' - ' + p.clientName,
      audienceUserIds: submitting ? (active ? [String(p.responsiblePartner)] : []) : [String(p.responsibleAssociate)],
      audienceRoles: submitting ? (active ? [] : management) : administrators,
      link: '/client-experience?tab=assessments', dedupeKey: 'feedback:loss:' + id + ':' + record.revision,
    }, { session, deferEmailQueue: true });
    return { status };
  });
}
