import { wasFeedbackTestInbox } from '../config/feedbackDelivery';
import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import EmailDelivery from '../models/emailDeliveryModel';
import User from '../models/userModel';
import NotificationPreferences from '../models/notificationPreferencesModel';
import Notification from '../models/notificationModel';
import EmailWebhook from '../models/emailWebhookModel';
import FeedbackRequest from '../models/clientExperience/feedbackRequestModel';
import Workflow from '../models/workflowInstanceModel';
import { ClientIntakeLink, ClientIntakeSubmission } from '../models/digitalIntakeModel';
import { reminderIsCurrent } from './reminderValidityService';
import { sendEmailResend, validEmail } from './emailResendService';
import { categoryForType, prefAllows, notificationEmailEnabled, emailAllowedInRollout } from './notificationPolicy';
import { buildNotificationEmail } from './notificationTemplateService';
import { buildCaseReminderEmail, currentCaseReminderNotifications, isGroupedCaseReminder, queueCaseReminderEmail } from './caseReminderEmailService';

/** Client completion mail is transactional, independent of staff alert preferences. */
export const queueWorkflowCompletionEmail = async (caseId: string, stepKey: string, approvedAt: Date, recipients: string[], subject: string, html: string) => {
  const addresses = [...new Set(recipients.map(value => value.trim().toLowerCase()).filter(Boolean))];
  if (!addresses.length) return;
  await EmailDelivery.bulkWrite(addresses.map(to => {
    const key = `workflow-completion:${caseId}:${stepKey}:${+approvedAt}:${to}`;
    return { updateOne: { filter: { key }, update: { $setOnInsert: {
      key, to, category: 'workflowCompletion', subject, html, workflowCompletion: { caseId: new Types.ObjectId(caseId), stepKey, approvedAt },
      status: validEmail(to) ? 'pending' : 'failed', nextAttemptAt: new Date(),
      ...(validEmail(to) ? {} : { lastCode: 'EMAIL_RECIPIENT_INVALID', lastError: 'The recipient has no valid email address.' }),
    } }, upsert: true } };
  }), { ordered: true });
};

export const queueNotificationEmail = async (notification: any) => {
  // Intake sends its complete summary and receipt through its transactional outbox.
  if (notification.type === 'INTAKE_SUBMISSION' && notification.dedupeKey?.startsWith('intake:')) return;
  const category = categoryForType(notification.type);
  if (!category) return;
  const users = await User.find({ isActive: { $ne: false }, $or: [
    { _id: { $in: notification.audienceUserIds || [] } }, { role: { $in: notification.audienceRoles || [] } },
  ] }).select('_id email').lean();
  const prefs = await NotificationPreferences.find({ userId: { $in: users.map(user => user._id) } }).lean();
  const prefMap = new Map(prefs.map(pref => [String(pref.userId), pref]));
  const recipients = new Map<string, { userId?: any; prefs?: any }>();
  for (const user of users) recipients.set(String(user.email || '').trim().toLowerCase(), { userId: user._id, prefs: prefMap.get(String(user._id)) });
  // Finance copy is restricted to financial events and never exposes legal matter contents.
  const finance = String(process.env.FINANCE_ALERT_EMAIL || '').trim().toLowerCase();
  if (finance && ['PETTY_CASH_LOW', 'PETTY_CASH_CREATED', 'PETTY_CASH_DIGEST'].includes(notification.type) && !recipients.has(finance)) {
    const account = await User.findOne({ email: finance }).select('_id isActive').lean();
    if (!account || account.isActive !== false) recipients.set(finance, account ? { userId: account._id, prefs: await NotificationPreferences.findOne({ userId: account._id }).lean() } : {});
  }
  for (const [to, recipient] of recipients) {
    let reason = '';
    if (!prefAllows(recipient.prefs, category, notification.type)) reason = 'PREFERENCES_DISABLED';
    else if (category !== 'deadlineExtensions' && !notificationEmailEnabled()) reason = 'ROLLOUT_DISABLED';
    else if (!emailAllowedInRollout(to)) reason = 'ROLLOUT_ALLOWLIST';
    const invalid = !validEmail(to);
    if (!invalid && !reason && isGroupedCaseReminder(notification)) {
      await queueCaseReminderEmail(notification, { to, ...(recipient.userId ? { userId: recipient.userId } : {}) }, buildNotificationEmail(notification));
      continue;
    }
    const key = `${notification._id}:${to || String(recipient.userId)}`;
    await EmailDelivery.updateOne({ key }, { $setOnInsert: {
      key, notificationId: notification._id, ...(recipient.userId ? { userId: recipient.userId } : {}), to: to || '(missing)', category,
      subject: notification.title, html: buildNotificationEmail(notification),
      nextAttemptAt: notification.createdAt || new Date(),
      status: invalid ? 'failed' : reason ? 'suppressed' : 'pending',
      lastCode: invalid ? 'EMAIL_RECIPIENT_INVALID' : reason,
      lastError: invalid ? 'The recipient has no valid email address.' : '',
    } }, { upsert: true }).catch((error: any) => { if (error.code !== 11000) throw error; });
  }
};

// Atomic leases coordinate multiple servers. The same provider idempotency key
// is reused if a process crashes between sending and recording the response.
export const processEmailDeliveries = async (now = new Date(), limit = 25) => {
  for (const notification of await Notification.find({ emailQueueState: { $in: ['pending', 'failed'] } }).limit(25).lean()) {
    try { await queueNotificationEmail(notification); await Notification.updateOne({ _id: notification._id }, { $set: { emailQueueState: 'complete' } }); }
    catch { await Notification.updateOne({ _id: notification._id }, { $set: { emailQueueState: 'failed' } }); }
  }
  await applyEmailWebhooks();
  const notificationsEnabled = notificationEmailEnabled();
  let processed = 0;
  for (; processed < limit; processed++) {
    const claimId = randomUUID();
    const delivery = await EmailDelivery.findOneAndUpdate({ ...(notificationsEnabled ? {} : { category: { $in: ['intake', 'clientExperience', 'workflowCompletion', 'deadlineExtensions'] } }), $or: [
      { status: 'pending', nextAttemptAt: { $lte: now } },
      { status: 'processing', leaseUntil: { $lte: now } },
    ] }, { $set: { status: 'processing', claimId, leaseUntil: new Date(now.getTime() + 120000) }, $inc: { attempts: 1 } }, { returnDocument: 'after', sort: { nextAttemptAt: 1 } });
    if (!delivery) break;
    const filter = { _id: delivery._id, status: 'processing', claimId };
    // Never repeat an ambiguous send after Resend's 24-hour idempotency window.
    if (delivery.firstAttemptAt && now.getTime() - delivery.firstAttemptAt.getTime() > 23 * 3600000) {
      await EmailDelivery.updateOne(filter, { $set: { status: 'failed', lastCode: 'RETRY_WINDOW_EXPIRED', lastError: 'Review provider logs before any manual resend.' } });
      continue;
    }
    const intake = delivery.category === 'intake' && delivery.intakeLinkId;
    const feedback = delivery.category === 'clientExperience';
    // Old queued messages were addressed to a shared test mailbox, including client receipts.
    if (feedback && !delivery.key.startsWith('feedback:live:') && wasFeedbackTestInbox(delivery.to)) {
      await EmailDelivery.updateOne(filter, {
        $set: { status: 'suppressed', lastCode: 'RETIRED_FEEDBACK_TEST', lastError: 'Previous test delivery retired.' },
        $unset: { leaseUntil: 1, claimId: 1 },
      });
      continue;
    }
    const feedbackCurrent = feedback && delivery.feedbackRequestId && await FeedbackRequest.exists({ _id: delivery.feedbackRequestId, deletedAt: null, completedAt: { $exists: true } });
    const completion = delivery.category === 'workflowCompletion';
    const completionContext = delivery.workflowCompletion;
    const completionCurrent = completion && completionContext?.caseId && completionContext.stepKey && completionContext.approvedAt &&
      await Workflow.exists({ caseId: completionContext.caseId,
        steps: { $elemMatch: { stepKey: completionContext.stepKey, status: 'Completed', approvedAt: completionContext.approvedAt } } });
    const intakeLink = intake ? await ClientIntakeLink.findById(delivery.intakeLinkId).select('submittedAt submissionId').lean<any>() : null;
    const intakeCurrent = intakeLink?.submittedAt && await ClientIntakeSubmission.exists({ _id: intakeLink.submissionId, deletedAt: null });
    const grouped = delivery.reminderGroup?.caseId && delivery.notificationIds?.length;
    const members = grouped ? await currentCaseReminderNotifications(delivery, now) : null;
    const notification = members ? members[0] : delivery.notificationId ? await Notification.findById(delivery.notificationId).lean() : null;
    const user = delivery.userId ? await User.findById(delivery.userId).select('isActive email').lean() : null;
    const prefs = delivery.userId ? await NotificationPreferences.findOne({ userId: delivery.userId }).lean() : null;
    if (feedback ? !feedbackCurrent : completion ? !completionCurrent : intake ? !intakeCurrent : !notification || (!members && !(await reminderIsCurrent(notification, now))) || (delivery.userId && (!user || user.isActive === false || user.email !== delivery.to)) || !prefAllows(prefs, delivery.category, notification?.type) || !emailAllowedInRollout(delivery.to)) {
      await EmailDelivery.updateOne(filter, { $set: { status: 'suppressed', lastCode: 'RECIPIENT_OR_PREFERENCES_CHANGED' } });
      continue;
    }
    if (members && !delivery.firstAttemptAt) {
      const content = await buildCaseReminderEmail(delivery, members, now);
      delivery.subject = content.subject; delivery.html = content.html;
      await EmailDelivery.updateOne(filter, { $set: { ...content, firstAttemptAt: now, preparedNotificationIds: members.map(member => member._id) } });
    } else await EmailDelivery.updateOne(filter, { $set: { firstAttemptAt: delivery.firstAttemptAt || now } });
    const result = await sendEmailResend([delivery.to], delivery.subject, delivery.html, { idempotencyKey: `notification/${delivery._id}` });
    if (result.ok) await EmailDelivery.updateOne(filter, { $set: { status: 'sent', providerId: result.id, lastCode: '', lastError: '' }, $unset: { leaseUntil: 1, claimId: 1 } });
    else {
      const retry = result.retryable && delivery.attempts < 5;
      const minutes = [1, 5, 15, 60][Math.min(delivery.attempts - 1, 3)]!;
      await EmailDelivery.updateOne(filter, { $set: { status: retry ? 'pending' : 'failed', lastCode: result.code, lastError: result.error, nextAttemptAt: new Date(now.getTime() + minutes * 60000) }, $unset: { leaseUntil: 1, claimId: 1 } });
    }
  }
  return processed;
};

export const applyEmailWebhooks = async () => {
  for (const event of await EmailWebhook.find({ applied: false }).sort({ occurredAt: 1 }).limit(100).lean()) {
    const delivery = await EmailDelivery.findOne({ providerId: event.providerId }).lean();
    if (!delivery) continue; // Provider can call back before the send result is saved.
    if (!['bounced', 'complained'].includes(delivery.status) && (!delivery.providerEventAt || delivery.providerEventAt <= event.occurredAt)) {
      await EmailDelivery.updateOne({ _id: delivery._id, status: { $nin: ['bounced', 'complained'] }, $or: [{ providerEventAt: { $exists: false } }, { providerEventAt: { $lte: event.occurredAt } }] }, { $set: {
        status: event.status, providerEventAt: event.occurredAt,
        ...(['bounced', 'complained', 'failed'].includes(event.status) ? { lastCode: `PROVIDER_${event.status.toUpperCase()}`, lastError: 'Resend reported a delivery failure. Review provider logs.' } : {}),
      } });
    }
    await EmailWebhook.updateOne({ _id: event._id }, { $set: { applied: true } });
  }
};
