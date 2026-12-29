import { runFeedbackAutomation } from '../modules/clientExperience/services/feedbackAutomation';
import { feedbackSettings } from '../modules/clientExperience/services/feedbackPortalService';
import FeedbackResponse from '../models/clientExperience/feedbackResponseModel';
import FeedbackRequest from '../models/clientExperience/feedbackRequestModel';
import { createNotification } from '../services/notifyService';
import { outstandingReminders } from './reminderQueue';

export const runClientFeedbackReminders = async (now = new Date()) => {
  const settings = await feedbackSettings();
  const responses: any[] = await FeedbackResponse.find({ deletedAt: null, nativeVersion: { $exists: true }, 'followUp.required': true, 'followUp.status': { $ne: 'Resolved' }, 'followUp.dueDate': { $lte: new Date(now.getTime() + 86400000) } })
    .select('feedbackRequestId revision followUp.assignedTo followUp.dueDate').lean();
  const reminders = [];
  for (const response of responses) {
    if (!response.followUp?.assignedTo) continue;
    const overdue = +new Date(response.followUp.dueDate) <= +now;
    if (!overdue && settings.reminders === false) continue;
    reminders.push({ response, overdue, dedupeKey: `feedback:due:${response._id}:${+new Date(response.followUp.dueDate)}:${response.revision}:${overdue ? 'overdue' : 'upcoming'}` });
  }
  for (const { response, overdue, dedupeKey } of await outstandingReminders(reminders)) {
    const link = await FeedbackRequest.findOne({ _id: response.feedbackRequestId, deletedAt: null }).select('clientName requestNumber').lean();
    if (!link) continue;
    await createNotification({
      type: 'CLIENT_FEEDBACK_FOLLOW_UP', title: `${overdue ? 'Overdue' : 'Upcoming'} feedback follow-up: ${link.clientName}`,
      message: `${link.requestNumber} · Please review the client’s concern and record the outcome.`,
      severity: overdue ? 'warning' : 'info', audienceUserIds: [String(response.followUp.assignedTo)],
      ...(overdue ? { audienceRoles: ['managing_director', 'managing_partner', 'executive_managing_partner', 'executive_assistant', 'senior_executive_assistant'] } : {}),
      link: `/client-experience?tab=followups&response=${response._id}`,
      dedupeKey,
    }, { deferEmailQueue: true });
  }
  await runFeedbackAutomation(now);
};
