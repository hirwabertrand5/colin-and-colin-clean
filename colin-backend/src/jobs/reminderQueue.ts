import Notification from '../models/notificationModel';
import { recordReminderChecks } from '../services/bandwidthMetrics';

/** Check the durable outbox in batches. Each key includes the reminder's
 * deadline/revision and threshold, so a change creates a fresh reminder.
 * Keep the normal creation path for new entries, legacy rows and retries.
 * Its unique event key is still the final guard against concurrent scans. */
export async function outstandingReminders<T extends { dedupeKey?: string }>(items: T[]): Promise<T[]> {
  const keys = [...new Set(items.map(item => item.dedupeKey).filter((key): key is string => !!key))];
  const queued = new Set<string>();
  for (let i = 0; i < keys.length; i += 250) {
    const rows = await Notification.find({
      dedupeKey: { $in: keys.slice(i, i + 250) }, emailQueueState: 'complete',
    }).select('dedupeKey -_id').lean();
    for (const row of rows) if (row.dedupeKey) queued.add(row.dedupeKey);
  }
  const outstanding = items.filter(item => !item.dedupeKey || !queued.has(item.dedupeKey));
  recordReminderChecks(items.length, items.length - outstanding.length);
  return outstanding;
}
