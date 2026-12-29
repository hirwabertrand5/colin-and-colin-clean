import Retainer from '../models/retainerModel';
import Prospect from '../models/prospectModel';
import { createNotification } from '../services/notifyService';
import { notifyPeople } from '../services/activityNotificationService';
import { resolveDeadlineDateTime } from '../utils/deadlineUtils';
import { dueReminderThreshold, formatNotificationTime } from '../utils/notificationTime';
import { outstandingReminders } from './reminderQueue';

// Internal reminders only. Do not infer invoice due dates or chase clients.
export const runBusinessReminders = async (now = new Date()) => {
  const renewals = [];
  for (const retainer of await Retainer.find({ status: 'Active' }).select('renewalDate endDate responsiblePartner createdBy retainerNo name').lean()) {
    const due = resolveDeadlineDateTime(retainer.renewalDate || retainer.endDate);
    if (!due) continue;
    const threshold = dueReminderThreshold(due, now, [168, 24]);
    if (threshold === undefined) continue;
    renewals.push({ retainer, due, threshold, dedupeKey: `RETAINER:${retainer._id}:${due.toISOString()}:${threshold}` });
  }
  for (const { retainer, due, threshold, dedupeKey } of await outstandingReminders(renewals)) {
    await notifyPeople([retainer.responsiblePartner || retainer.createdBy || ''], { type: 'RETAINER_REMINDER', title: `Retainer ${threshold === 0 ? 'renewal overdue' : 'renewal approaching'}: ${retainer.retainerNo}`,
      message: `${retainer.name}\nRenewal/end date: ${formatNotificationTime(due)}. Review the agreement and arrange the next action.`, link: `/matters/retainers/${retainer._id}`,
      dedupeKey, deliveryContext: { kind: 'retainer', entityId: String(retainer._id), deadlineAt: due.toISOString() } });
  }
  const followUps = [];
  for (const prospect of await Prospect.find({ isActive: true, isTemporarilyClosed: { $ne: true }, stage: { $nin: ['Converted', 'Non-Converted'] } })
    .select('nextFollowUpDate stageStatus stageDueAt stage prospectNo clientName assignedTo responsibleAssociate responsiblePartner').lean()) {
    const due = prospect.nextFollowUpDate || (prospect.stageStatus !== 'Completed' ? prospect.stageDueAt : undefined);
    if (!due || due.getTime() > now.getTime()) continue;
    const field = prospect.nextFollowUpDate ? 'follow-up' : 'stage';
    followUps.push({ prospect, due, field, dedupeKey: `PROSPECT:${prospect._id}:${field}:${due.toISOString()}` });
  }
  for (const { prospect, due, field, dedupeKey } of await outstandingReminders(followUps)) {
    await createNotification({ type: 'INTAKE_REMINDER', title: `Prospect ${field} due: ${prospect.prospectNo}`, message: `${prospect.clientName}\n${field === 'stage' ? prospect.stage : 'Follow-up'} due: ${formatNotificationTime(due)}.`,
      audienceUserIds: [...new Set([prospect.assignedTo, prospect.responsibleAssociate, prospect.responsiblePartner].filter(Boolean).map(String))],
      link: `/matters/intake-prospects?prospect=${prospect._id}`, dedupeKey,
      deliveryContext: { kind: 'prospect', entityId: String(prospect._id), deadlineAt: due.toISOString(), stepKey: field } });
  }
};
