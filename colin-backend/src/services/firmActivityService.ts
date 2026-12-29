import type { ClientSession, Model } from 'mongoose';
import FirmStaffActivity, { FirmReportState } from '../models/firmStaffActivityModel';
import { localISODate, resolveOptionalReportRange } from '../utils/reportRange';
import User from '../models/userModel';
import { assignAuditActor, withAuditActorCache } from '../utils/auditRetention';
import { FIRM_ACTIVITY_IDENTITY_VERSION, resolveFirmActivityIdentities } from './firmActivityIdentityService';

/** Rolling two calendar months, beginning at midnight in the firm's timezone. */
export function firmActivityCutoff(now = new Date()): Date {
  const day = localISODate(now);
  const year = Number(day.slice(0, 4)), month = Number(day.slice(5, 7)) - 1, date = Number(day.slice(8, 10));
  const first = new Date(Date.UTC(year, month - 2, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(date, last));
  const cutoffDay = first.toISOString().slice(0, 10);
  const range = resolveOptionalReportRange({ range: 'custom', from: cutoffDay, to: cutoffDay });
  if (!range || 'error' in range) throw new Error('Unable to resolve activity retention window.');
  return range.from;
}
export function firmActivityCategory(action: string) {
  if (action.startsWith('INDEPENDENT_TASK')) return 'Independent tasks';
  if (action.startsWith('TASK')) return 'Tasks';
  if (action.startsWith('CASE_MANAGEMENT') || action.startsWith('WORKFLOW')) return 'Case work';
  if (action.startsWith('DOCUMENT')) return 'Documents';
  if (action.startsWith('INVOICE')) return 'Billing';
  if (action.startsWith('CLIENT_EXPERIENCE') || action.startsWith('CLIENT_FEEDBACK')) return 'Client experience';
  if (action.startsWith('INTAKE') || action.startsWith('PROSPECT')) return 'Intake';
  if (action.startsWith('CASE')) return 'Matters';
  if (action.startsWith('EVENT') || action.startsWith('DEADLINE')) return 'Calendar & deadlines';
  return 'Administration';
}
/** Copy the event before the dashboard's existing twenty-record pruning runs. */
export async function captureFirmActivity(records: any[], session: ClientSession | null = null, now = new Date()) {
  const cutoff = firmActivityCutoff(now);
  const rows = records.filter(row => row._id && row.createdAt && +new Date(row.createdAt) >= +cutoff && +new Date(row.createdAt) <= +now);
  if (!rows.length) return;
  const sessionOptions = session ? { session } : {};
  const identities = await resolveFirmActivityIdentities(rows, session);
  await FirmStaffActivity.bulkWrite(rows.map((row, index) => ({ updateOne: {
    filter: { sourceId: row._id },
    update: { $setOnInsert: {
      sourceId: row._id, actorUserId: row.actorUserId, actorKey: row.actorKey, actorName: row.actorName,
      ...identities[index],
      action: row.action, category: firmActivityCategory(row.action), message: row.message, detail: row.detail,
      caseId: row.caseId, independentTaskId: row.independentTaskId, createdAt: row.createdAt,
      // A maximum-length TTL is a fallback; the exact calendar cutoff is enforced by cleanup and every read.
      // Two calendar months can span 62 days; keep the inclusive cutoff day as well.
      expiresAt: new Date(+new Date(row.createdAt) + 63 * 86400000),
    } }, upsert: true,
  } })), { ordered: true, ...sessionOptions });
}
export const pruneFirmActivity = (now = new Date()) => FirmStaffActivity.deleteMany({ createdAt: { $lt: firmActivityCutoff(now) } });
/** Repair retained report copies too: their source audit may already have been pruned. */
export async function repairFirmActivityIdentities(users?: any[], now = new Date()) {
  const people = users || await User.find().select('_id name role').lean();
  let batch: any[] = [];
  const flush = async () => {
    const identities = await resolveFirmActivityIdentities(batch, null, people);
    await FirmStaffActivity.bulkWrite(batch.map((row, index) => ({ updateOne: {
      filter: { _id: row._id, staffIdentityVersion: { $ne: FIRM_ACTIVITY_IDENTITY_VERSION } },
      update: { $set: identities[index]! },
    } })), { ordered: true });
    batch = [];
  };
  for await (const row of FirmStaffActivity.find({
    staffIdentityVersion: { $ne: FIRM_ACTIVITY_IDENTITY_VERSION }, createdAt: { $gte: firmActivityCutoff(now), $lte: now },
  }).select('_id actorUserId actorName action detail caseId').lean().cursor({ batchSize: 200 })) {
    batch.push(row);
    if (batch.length >= 200) await flush();
  }
  if (batch.length) await flush();
}
export async function backfillFirmActivity(source: Model<any>, now = new Date()) {
  // Initialize once at startup; ordinary audit writes never contend on a shared state document.
  await FirmReportState.updateOne({ key: 'activity' }, { $setOnInsert: { trackingStartedAt: now } }, { upsert: true });
  const users = await User.find().select('_id name').lean();
  // Resolve legacy name-only records on the copy, leaving dashboard source records untouched.
  await withAuditActorCache(async () => {
    let batch: any[] = [];
    // Recover missed copies after a restart without resending the retained
    // history to MongoDB. The unique sourceId still protects concurrent writes.
    const missing = source.aggregate([
      { $match: { createdAt: { $gte: firmActivityCutoff(now), $lte: now } } },
      { $lookup: { from: FirmStaffActivity.collection.name, localField: '_id', foreignField: 'sourceId', as: 'copies' } },
      { $match: { 'copies.0': { $exists: false } } },
      { $unset: 'copies' },
    ]).cursor({ batchSize: 300 });
    for await (const row of missing) {
      await assignAuditActor(row);
      batch.push(row);
      if (batch.length >= 300) { await captureFirmActivity(batch, null, now); batch = []; }
    }
    if (batch.length) await captureFirmActivity(batch, null, now);
  }, users);
  await FirmReportState.updateOne({ key: 'activity' }, { $setOnInsert: { trackingStartedAt: now }, $set: { backfilledAt: now } }, { upsert: true });
  await pruneFirmActivity(now);
  await repairFirmActivityIdentities(undefined, now);
}
