import Case from '../models/caseModel';
import Workflow from '../models/workflowInstanceModel';
import { initialQualityMode } from '../utils/actionQuality';
import { caseQuality, perActionQuality } from '../utils/actionQuality';
import type { ClientSession } from 'mongoose';
export async function syncQualityAverage(caseId: unknown, keys: string[], session: ClientSession | null) {
  const matter = await Case.findById(caseId).select('caseManagement').session(session).lean();
  if (!perActionQuality(matter)) return;
  const average = caseQuality(matter, keys);
  await Case.collection.updateOne({ _id: matter!._id }, average === null ? { $unset: { 'caseManagement.qualityScore': '' } }
    : { $set: { 'caseManagement.qualityScore': average } }, session ? { session } : {});
}
/** One-time policy enrollment only. Never copy a case score into action reviews. */
export async function enrollQualityScoring() {
  await Case.collection.updateMany({ caseManagement: null }, { $set: { caseManagement: {} } });
  let writes: any[] = [];
  for await (const matter of Case.aggregate([
    { $match: { 'caseManagement.qualityScoringMode': { $exists: false } } },
    { $lookup: { from: Workflow.collection.name, localField: '_id', foreignField: 'caseId', pipeline: [{ $project: { status: 1 } }], as: '_qualityWorkflow' } },
    { $project: { status: 1, workflowProgress: 1, caseManagement: 1, _qualityWorkflow: 1 } },
  ]).cursor({ batchSize: 300 })) {
    const mode = initialQualityMode(matter, matter._qualityWorkflow[0]);
    writes.push({ updateOne: { filter: { _id: matter._id, 'caseManagement.qualityScoringMode': { $exists: false } }, update: {
      $set: { 'caseManagement.qualityScoringMode': mode,
        ...(mode === 'per-action' && matter.caseManagement?.qualityScore != null ? { 'caseManagement.legacyQualityReview': {
          score: matter.caseManagement.qualityScore, scoredBy: matter.caseManagement.qualityScoredBy, scoredAt: matter.caseManagement.qualityScoredAt,
        } } : {}) },
      ...(mode === 'per-action' ? { $unset: { 'caseManagement.qualityScore': '', 'caseManagement.qualityScoredBy': '', 'caseManagement.qualityScoredAt': '' } } : {}),
    } } });
    if (writes.length >= 300) { await Case.collection.bulkWrite(writes); writes = []; }
  }
  if (writes.length) await Case.collection.bulkWrite(writes);
}
