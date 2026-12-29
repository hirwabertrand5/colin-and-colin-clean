import { actOnLoss, listLosses } from '../modules/clientExperience/services/lossReviews';
import { templateChoices } from '../modules/clientExperience/services/feedbackRules';
import express from 'express';
import { createHash } from 'node:crypto';
import { Schema, model } from 'mongoose';
import { authenticate, AuthRequest } from '../middleware/authMiddleware';
import * as feedback from '../modules/clientExperience/services/feedbackPortalService';

const Rate = model('FeedbackPublicRate', new Schema({ key: { type: String, unique: true }, count: Number, expiresAt: { type: Date, expires: 0 } }));
const router = express.Router();
type Handler = (req: AuthRequest, res: express.Response) => Promise<any>;
const run = (handler: Handler) => (req: AuthRequest, res: express.Response, next: express.NextFunction) => { Promise.resolve(handler(req, res)).then(() => { if (!res.headersSent) next(); }).catch(next); };
const token = (req: express.Request) => typeof req.headers['x-feedback-token'] === 'string' ? req.headers['x-feedback-token'] : '';
router.use((_req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' }); next(); });
router.use('/public', run(async (req, _res) => {
  if (Buffer.byteLength(JSON.stringify(req.body || {})) > 32768) throw new feedback.FeedbackError(413, 'The feedback form is too large. Please shorten your comments.');
  const stamp = Math.floor(Date.now() / 600000);
  const key = createHash('sha256').update(`feedback:${req.ip || req.socket.remoteAddress}:${stamp}`).digest('hex');
  let bucket: any;
  try { bucket = await Rate.findOneAndUpdate({ key }, { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date((stamp + 2) * 600000) } }, { upsert: true, returnDocument: 'after' }); }
  catch (error: any) { if (error.code !== 11000) throw error; bucket = await Rate.findOneAndUpdate({ key }, { $inc: { count: 1 } }, { returnDocument: 'after' }); }
  if (bucket.count > 240) throw new feedback.FeedbackError(429, 'Too many requests. Please try again shortly.');
}));
router.post('/public/form', run(async (req, res) => res.json(await feedback.publicFeedbackDetails(token(req)))));
router.put('/public/draft', run(async (req, res) => res.json(await feedback.saveFeedbackDraft(token(req), req.body))));
router.post('/public/submit', run(async (req, res) => res.json(await feedback.submitFeedback(token(req), req.body))));

router.use(authenticate, (req: AuthRequest, res, next) => {
  if (!feedback.FEEDBACK_STAFF.includes(req.user?.role || '')) return res.status(403).json({ message: 'You do not have access to client experience.' });
  next();
});
router.get('/assessments', run(async (req, res) => res.json(await listLosses(req))));
router.put('/assessments/:id', run(async (req, res) => res.json(await actOnLoss(String(req.params.id), req.body, req))));
router.get('/milestones', run(async (req, res) => res.json(await templateChoices(req))));
router.get('/configuration', run(async (req, res) => res.json(await feedback.feedbackConfiguration(req))));
router.put('/configuration', run(async (req, res) => res.json(await feedback.updateFeedbackSettings(req.body, req))));
router.get('/options', run(async (req, res) => res.json(await feedback.feedbackOptions(req))));
router.get('/alerts', run(async (req, res) => res.json(await feedback.dashboardAlerts(req))));
router.get('/workspace', run(async (req, res) => res.json(await feedback.feedbackWorkspace(req))));
router.get('/links', run(async (req, res) => res.json(await feedback.listFeedbackLinks(req))));
router.post('/links', run(async (req, res) => res.status(201).json(await feedback.generateFeedbackLink(req.body, req))));
router.delete('/links/:id', run(async (req, res) => res.json(await feedback.deleteFeedback('link', req.params.id, req.body?.tokenVersion, req))));
router.post('/links/:id/regenerate', run(async (req, res) => res.json(await feedback.changeFeedbackLink(req.params.id, 'regenerate', req.body, req))));
router.post('/links/:id/revoke', run(async (req, res) => res.json(await feedback.changeFeedbackLink(req.params.id, 'revoke', req.body, req))));
router.post('/links/:id/shared', run(async (req, res) => res.json(await feedback.confirmHandDelivery(req.params.id, req))));
router.post('/links/:id/send', run(async (req, res) => res.json(await feedback.sendFeedbackInvitation(req.params.id, req.body, req))));
router.post('/links/:id/retry-notifications', run(async (req, res) => res.json(await feedback.retryFeedbackEmails(req.params.id, req))));
router.delete('/responses/:id', run(async (req, res) => res.json(await feedback.deleteFeedback('response', req.params.id, req.body?.revision, req))));
router.put('/responses/:id/review', run(async (req, res) => res.json(await feedback.reviewFeedback(req.params.id, req.body, req))));
router.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = error instanceof feedback.FeedbackError ? error.status : error?.name === 'VersionError' || error?.code === 11000 ? 409 : 503;
  if (status === 429) res.setHeader('Retry-After', '600');
  res.status(status).json({ message: status === 503 ? 'Client experience is temporarily unavailable. Please try again.' : error.message, code: error instanceof feedback.FeedbackError ? error.code : 'SERVICE_ERROR' });
});
export default router;
