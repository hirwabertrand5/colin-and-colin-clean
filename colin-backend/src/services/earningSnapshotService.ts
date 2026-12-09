import mongoose, { ClientSession } from 'mongoose';
import Case from '../models/caseModel';
import User from '../models/userModel';
import Ledger from '../models/staffEarningsLedgerModel';
import AuditLog from '../models/auditLogModel';
import Workflow from '../models/workflowInstanceModel';
import Template from '../models/workflowTemplateModel';
import Task from '../models/taskModel';
import Invoice from '../models/invoiceModel';
import { CASE_ASSIGNMENT_ROLE_CONFIG } from '../utils/caseAssignmentContinuity';
import { AppliedTpaSnapshot, findAppliedTpa, resolveTpaAttribution } from '../utils/tpaAttribution';
import { baseMemberName, buildRoleByName, computeEarnedFee, resolveMemberTpa } from '../utils/workflowPercentages';
import { buildLedgerEntryKey, buildStaffEarningsRows } from '../utils/staffEarningsLedger';
import { withAuditActorCache } from '../utils/auditRetention';
import { consumeActivityRateContext } from '../utils/activityRateContext';

/** Called before the source document is saved, including within existing transactions. */
export async function captureActivityRates(doc: any, workflow: boolean) {
  if (!doc.caseId) return;
  const session: ClientSession | null = doc.$session();
  // MongoDB transactions must not run parallel operations on one session.
  const reads = [
    () => Case.findById(doc.caseId).session(session).lean(),
    () => User.find({}).select('name role tpaHistory').session(session).lean(),
    () => Ledger.find({ caseId: doc.caseId }).select('staffKey assignmentRole keyActionKey tpaPercent').batchSize(1000).session(session).lean(),
    () => doc.isNew ? Promise.resolve(null) : (workflow
      ? Workflow.findById(doc._id).select('steps.stepKey steps.status steps.completionBasis steps.approvedAt steps.tpaSnapshots').session(session).lean()
      : Task.findById(doc._id).select('tpaSnapshots').session(session).lean()),
  ];
  const preloaded = workflow ? consumeActivityRateContext(doc) : undefined;
  const values: any[] = preloaded ? [preloaded.matter, preloaded.users, preloaded.stored, preloaded.previous] : [];
  if (!preloaded && session) {
    for (const read of reads) values.push(await read());
  } else if (!preloaded) {
    values.push(...await Promise.all(reads.map(read => read())));
  }
  const [matter, users, stored, previous] = values;
  if (workflow) {
    const completedKeys = (record: any) => (record?.steps || []).filter((step: any) => step.status === 'Completed')
      .map((step: any) => `${step.stepKey}:${step.completionBasis || 'approval'}:${step.approvedAt ? +new Date(step.approvedAt) : ''}`).sort();
    doc.$locals.completedStepKeysUnchanged = JSON.stringify(completedKeys(previous)) === JSON.stringify(completedKeys(doc));
  }
  if (!matter) return;
  const roles = buildRoleByName(users);
  const previousByKey = new Map<string, any>();
  for (const step of previous?.steps || []) if (!previousByKey.has(step.stepKey)) previousByKey.set(step.stepKey, step);
  const storedByIdentity = new Map<string, any>();
  for (const entry of stored) {
    const key = JSON.stringify([entry.staffKey, entry.assignmentRole, typeof entry.keyActionKey, entry.keyActionKey]);
    if (!storedByIdentity.has(key)) storedByIdentity.set(key, entry);
  }
  const steps = workflow ? doc.steps : [undefined];
  for (const step of steps) {
    const target = step || doc;
    // Clients cannot replace or erase already-applied snapshots.
    const prior: any = previous;
    const oldTarget = workflow ? previousByKey.get(step.stepKey) : prior;
    const snapshots: AppliedTpaSnapshot[] = (oldTarget?.tpaSnapshots || []).map((saved: any) => ({ ...saved }));
    for (const { role } of CASE_ASSIGNMENT_ROLE_CONFIG) {
      const attribution = resolveTpaAttribution(matter, step, role, workflow ? undefined : doc.completedAt);
      if (!attribution.name || !attribution.at) continue;
      if (!workflow && doc.status !== 'Completed') continue;
      if (findAppliedTpa(snapshots, attribution.name, role, attribution.at)) continue;
      const actionKey = workflow ? step.stepKey : doc.workflowStepKey;
      const saved = storedByIdentity.get(JSON.stringify([baseMemberName(attribution.name), role, typeof actionKey, actionKey]));
      snapshots.push({ staffKey: baseMemberName(attribution.name), staffName: attribution.name, assignmentRole: role,
        activityAt: attribution.at, rate: saved?.tpaPercent ?? resolveMemberTpa(attribution.name, roles, attribution.at).tpaPercent, recordedAt: new Date() });
    }
    // Keep untouched arrays clean so ticking one action does not rewrite every
    // historical rate snapshot in a large workflow. Client edits still reset.
    if (JSON.stringify(target.tpaSnapshots || []) !== JSON.stringify(snapshots)) target.tpaSnapshots = snapshots;
  }
}

/** Reuse the report engine; no alternate collection, quality or timeliness formula. */
async function loadEarningInputs(caseIds?: string[], session: ClientSession | null = null, withSnapshots = false) {
  // A workflow save snapshots one matter. Load its financial inputs in ONE
  // transaction read; separate queries previously required six network trips.
  if (caseIds?.length === 1 && mongoose.isValidObjectId(caseIds[0])) {
    const records: any[] = await Case.aggregate([
      { $match: { _id: new mongoose.Types.ObjectId(caseIds[0]) } },
      { $lookup: { from: Workflow.collection.name, localField: '_id', foreignField: 'caseId', as: '_earningInstances' } },
      { $lookup: { from: Template.collection.name, localField: 'workflowTemplateId', foreignField: '_id', as: '_earningTemplates' } },
      { $lookup: { from: Task.collection.name, localField: '_id', foreignField: 'caseId', as: '_earningTasks' } },
      { $lookup: { from: Invoice.collection.name, localField: '_id', foreignField: 'caseId',
        pipeline: [{ $match: { status: 'Paid' } }, { $project: { amount: 1, invoiceNo: 1, paidAt: 1, updatedAt: 1 } }], as: '_earningInvoices' } },
      { $lookup: { from: User.collection.name, pipeline: [{ $project: { name: 1, role: 1, tpaHistory: 1 } }], as: '_earningUsers' } },
      ...(withSnapshots ? [{ $lookup: { from: Ledger.collection.name, localField: '_id', foreignField: 'caseId',
        pipeline: [{ $project: { inputHistory: 0 } }], as: '_earningSnapshots' } }] : []),
    ]).session(session);
    const record = records[0];
    if (!record) return { rows: [], existingSnapshots: withSnapshots ? [] : undefined, actorUsers: [] };
    const { _earningInstances: instances, _earningTemplates: templates, _earningTasks: tasks,
      _earningInvoices: invoices, _earningUsers: users, _earningSnapshots: existingSnapshots, ...matter } = record;
    const caseId = String(matter._id);
    return { rows: buildStaffEarningsRows({ matters: [matter], users,
      templatesById: new Map(templates.map((t: any) => [String(t._id), t])),
      instancesByCaseId: new Map(instances.map((i: any) => [String(i.caseId), i])),
      tasksByCaseId: new Map([[caseId, tasks]]),
      paidInvoicesByCaseId: new Map([[caseId, invoices.map((invoice: any) => ({ invoiceNo: invoice.invoiceNo, amount: invoice.amount, paidAt: invoice.paidAt || invoice.updatedAt }))]]),
      from: new Date(0), to: new Date('9999-12-31T23:59:59Z'), timeZone: 'Africa/Kigali' }), existingSnapshots, actorUsers: users };
  }
  const matters: any[] = await Case.find(caseIds ? { _id: { $in: caseIds } } : {}).session(session).lean();
  const ids = matters.map(m => m._id);
  const instances = await Workflow.find({ caseId: { $in: ids } }).session(session).lean();
  const templates = await Template.find({ _id: { $in: matters.map(m => m.workflowTemplateId).filter(Boolean) } }).session(session).lean();
  const tasks = await Task.find({ caseId: { $in: ids } }).session(session).lean();
  const invoices = await Invoice.find({ caseId: { $in: ids }, status: 'Paid' }).session(session).lean();
  const users = await User.find({}).select('name role tpaHistory').session(session).lean();
  const tasksByCaseId = new Map<string, any[]>();
  for (const task of tasks) tasksByCaseId.set(String(task.caseId), [...(tasksByCaseId.get(String(task.caseId)) || []), task]);
  const paidInvoicesByCaseId = new Map<string, any[]>();
  for (const invoice of invoices) paidInvoicesByCaseId.set(String(invoice.caseId), [...(paidInvoicesByCaseId.get(String(invoice.caseId)) || []),
    { invoiceNo: invoice.invoiceNo, amount: invoice.amount, paidAt: invoice.updatedAt }]);
  return { rows: buildStaffEarningsRows({ matters, users, templatesById: new Map(templates.map(t => [String(t._id), t])),
    instancesByCaseId: new Map(instances.map(i => [String(i.caseId), i])), tasksByCaseId, paidInvoicesByCaseId,
    from: new Date(0), to: new Date('9999-12-31T23:59:59Z'), timeZone: 'Africa/Kigali' }), existingSnapshots: undefined, actorUsers: users };
}

export async function loadEarningRows(caseIds?: string[], session: ClientSession | null = null) {
  return (await loadEarningInputs(caseIds, session)).rows;
}

/** Event identity is unique. Frozen rates never change as further payments arrive. */
export async function persistEarningSnapshots(rows: any[], recordedBy: string, session: ClientSession | null = null, preloadedSnapshots?: any[], actorUsers?: any[]) {
  if (!session && rows.some(row => row.completionAt)) {
    const owned = await mongoose.startSession();
    try {
      let result = { created: 0, superseded: 0, persisted: 0 };
      await owned.withTransaction(async () => { result = await persistEarningSnapshots(rows, recordedBy, owned); });
      return result;
    } finally { await owned.endSession(); }
  }
  let created = 0;
  let superseded = 0;
  const completedRows = rows.filter(row => row.completionAt);
  // One read for the entire matter instead of a round-trip for each staff
  // member on every action, even when all existing snapshots are unchanged.
  const existingRows = preloadedSnapshots || (completedRows.length
    ? await Ledger.find({ entryKey: { $in: completedRows.map(buildLedgerEntryKey) } }).select('-inputHistory').session(session).lean()
    : []);
  const existingByKey = new Map(existingRows.map(entry => [entry.entryKey, entry]));
  const seenKeys = new Set<string>();
  // Separate event identities are independent, but duplicate identities retain
  // the original sequential read-after-write path. All batches stay inside the
  // existing transaction and are validated before a database write is issued.
  const batched = Boolean(session) && new Set(completedRows.map(buildLedgerEntryKey)).size === completedRows.length;
  const inserts: any[] = [], corrections: any[] = [], correctionAudits: any[] = [];
  for (const row of rows) {
    if (!row.completionAt) continue;
    const entryKey = buildLedgerEntryKey(row);
    // Repeated identities retain the original sequential read-after-write
    // behavior; unique rows use the batched snapshot from this transaction.
    const existing: any = seenKeys.has(entryKey)
      ? await Ledger.findOne({ entryKey }).session(session).lean()
      : existingByKey.get(entryKey);
    seenKeys.add(entryKey);
    const inputs = {
      contractValue: row.contractValue, keyActionPercent: row.keyActionPercent, grossActionValue: row.grossActionValue,
      collectedAmount: row.collectedAmount, eligibleCollectedBase: row.eligibleCollectedBase,
      tpaPercent: existing?.tpaPercent ?? row.tpaPercent,
      timelinessScore: row.timelinessScore, qualityScore: row.qualityScore,
      earnedFee: computeEarnedFee(row.eligibleCollectedBase, existing?.tpaPercent ?? row.tpaPercent, row.timelinessScore, row.qualityScore),
      rateActivityAt: existing?.rateActivityAt || (row.rateActivityAt ? new Date(row.rateActivityAt) : null),
      currency: row.currency, completionAt: new Date(row.completionAt), statusNote: row.statusNote,
    };
    if (!existing) {
      if (batched) {
        const stamp = new Date();
        const document = { ...row, ...inputs, entryKey, revision: 1, recordedBy, createdAt: stamp, updatedAt: stamp };
        await new Ledger(document).validate();
        // Matched inserts must be true no-ops, so the batch's modified count
        // remains an exact fence for revision-guarded corrections.
        inserts.push({ updateOne: { filter: { entryKey }, update: { $setOnInsert: document }, upsert: true, timestamps: false } });
        continue;
      }
      const result = await Ledger.updateOne({ entryKey }, { $setOnInsert: { ...row, ...inputs, entryKey, revision: 1, recordedBy } }, { ...(session ? { session } : {}), upsert: true, runValidators: true });
      if (result.upsertedCount) created++;
      continue;
    }
    const changed = Object.entries(inputs).some(([key, value]) => (key === 'completionAt' || key === 'rateActivityAt')
      ? (existing[key] ? +new Date(existing[key]) : null) !== (value ? +new Date(value as Date) : null) : (existing[key] ?? null) !== (value ?? null));
    if (!changed) continue;
    if (batched) {
      const correctionReason = 'Collection or scoring inputs changed; original applied TPA retained.';
      const validation = Ledger.hydrate(existing);
      validation.set({ ...inputs, recordedBy, correctionReason, revision: existing.revision + 1 });
      await validation.validate([...Object.keys(inputs), 'recordedBy', 'correctionReason', 'revision']);
      corrections.push({ updateOne: { filter: { entryKey, revision: existing.revision }, update: {
        $set: { ...inputs, recordedBy, correctionReason }, $inc: { revision: 1 },
        $push: { inputHistory: { ...existing, _id: undefined, inputHistory: undefined, retainedAt: new Date() } },
      } } });
      correctionAudits.push({ caseId: row.caseId, actorName: recordedBy, action: 'EARNING_SNAPSHOT_REFRESHED',
        message: 'Collection/scoring inputs refreshed with original TPA retained', detail: JSON.stringify({ entryKey, revision: existing.revision + 1 }) });
      continue;
    }
    const result = await Ledger.updateOne({ entryKey, revision: existing.revision }, {
      $set: { ...inputs, recordedBy, correctionReason: 'Collection or scoring inputs changed; original applied TPA retained.' },
      $inc: { revision: 1 }, $push: { inputHistory: { ...existing, _id: undefined, inputHistory: undefined, retainedAt: new Date() } },
    }, { ...(session ? { session } : {}), runValidators: true });
    if (!result.modifiedCount) throw new Error('Earning snapshot changed concurrently. Retry the activity.');
    await AuditLog.create([{ caseId: row.caseId, actorName: recordedBy, action: 'EARNING_SNAPSHOT_REFRESHED',
      message: 'Collection/scoring inputs refreshed with original TPA retained', detail: JSON.stringify({ entryKey, revision: existing.revision + 1 }) }], { session });
    superseded++;
  }
  if (inserts.length || corrections.length) {
    const result = await Ledger.bulkWrite([...inserts, ...corrections], { ...(session ? { session } : {}), ordered: true });
    created += result.upsertedCount;
    if (result.modifiedCount !== corrections.length) throw new Error('Earning snapshot changed concurrently. Retry the activity.');
  }
  if (corrections.length) {
    await withAuditActorCache(() => AuditLog.insertMany(correctionAudits, { session, ordered: true }), actorUsers);
    superseded += corrections.length;
  }
  return { created, superseded, persisted: rows.filter(row => row.completionAt).length };
}

export async function snapshotCaseEarnings(caseId: unknown, session: ClientSession | null = null) {
  if (!caseId || !mongoose.isValidObjectId(caseId)) return;
  if (session) {
    const { rows, existingSnapshots, actorUsers } = await loadEarningInputs([String(caseId)], session, true);
    await persistEarningSnapshots(rows, 'Automatic activity snapshot', session, existingSnapshots, actorUsers);
    return;
  }
  const owned = await mongoose.startSession();
  try {
    await owned.withTransaction(async () => {
      const { rows, existingSnapshots, actorUsers } = await loadEarningInputs([String(caseId)], owned, true);
      await persistEarningSnapshots(rows, 'Automatic activity snapshot', owned, existingSnapshots, actorUsers);
    });
  } finally { await owned.endSession(); }
}
