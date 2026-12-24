import type { ClientSession } from 'mongoose';
import User from '../models/userModel';
import Ledger from '../models/staffEarningsLedgerModel';
import { baseMemberName } from '../utils/workflowPercentages';

export const FIRM_ACTIVITY_IDENTITY_VERSION = 1;
const automaticSnapshot = (row: any) => row.action === 'EARNING_SNAPSHOT_REFRESHED'
  && !row.actorUserId && String(row.actorName || '').trim().toLowerCase() === 'automatic activity snapshot';
const entryKey = (row: any): string | null => {
  try {
    const detail = JSON.parse(row.detail || '{}');
    return typeof detail.entryKey === 'string' ? detail.entryKey : null;
  } catch { return null; }
};

/** Staff affected by an automatic earnings update is separate from the system recorder.
 * Match the exact ledger event, never today's matter assignment or the viewing user.
 */
export async function resolveFirmActivityIdentities(records: any[], session: ClientSession | null = null, knownUsers?: any[]) {
  const users = knownUsers || await User.find().select('_id name role').session(session).lean();
  const byId = new Map<string, any>(users.map((user: any) => [String(user._id), user]));
  const byName = new Map<string, any[]>();
  for (const user of users) {
    const key = baseMemberName(user.name);
    byName.set(key, [...(byName.get(key) || []), user]);
  }
  const keys = [...new Set(records.filter(automaticSnapshot).flatMap(row => entryKey(row) ? [entryKey(row)!] : []))];
  // One lookup for a whole batch, including inside the source transaction.
  const snapshots = keys.length ? await Ledger.find({ entryKey: { $in: keys } })
    .select('entryKey caseId staffName staffKey systemRole').session(session).lean() : [];
  const byEvent = new Map(snapshots.map(snapshot => [snapshot.entryKey, snapshot]));
  return records.map(row => {
    const automated = automaticSnapshot(row);
    const snapshot = automated ? byEvent.get(entryKey(row) || '') : null;
    // A malformed/cross-matter detail must never assign somebody else's staff identity.
    const matchingSnapshot = snapshot && String(snapshot.caseId) === String(row.caseId) ? snapshot : null;
    const recordedName = automated ? matchingSnapshot?.staffName || matchingSnapshot?.staffKey || '' : String(row.actorName || '');
    const candidates = byName.get(baseMemberName(recordedName)) || [];
    const person = !automated && row.actorUserId ? byId.get(String(row.actorUserId))
      : candidates.length === 1 ? candidates[0] : null;
    return {
      staffUserId: person?._id || (!automated ? row.actorUserId : null) || null,
      staffName: person?.name || recordedName || 'Staff not recorded',
      staffRole: person?.role || matchingSnapshot?.systemRole || null,
      automated,
      staffIdentityVersion: FIRM_ACTIVITY_IDENTITY_VERSION,
    };
  });
}
