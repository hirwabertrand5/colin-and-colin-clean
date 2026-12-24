/** Correctness comparison and timings on synthetic data in disposable MongoDB only. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import routes from '../routes/firmReports';
import User from '../models/userModel';
import Case from '../models/caseModel';
import Template from '../models/workflowTemplateModel';
import Workflow from '../models/workflowInstanceModel';
import Task from '../models/taskModel';
import Invoice from '../models/invoiceModel';
import { loadStaffProfitabilityInputs } from '../services/staffProfitabilityInputs';
import { loadStaffPerformanceInputs } from '../services/staffPerformanceInputs';
import { buildCollectedKeyActionRows } from '../controllers/firmReportsController';
import { buildStaffPerformance, rankStaffPerformance } from '../services/staffPerformanceService';
import { invalidateFinanceReads, invalidateFinanceReadsOnWrite } from '../services/financeReadCache';
import { buildRoleByName } from '../utils/workflowPercentages';
import { resolveOptionalReportRange } from '../utils/reportRange';

const oid = () => new mongoose.Types.ObjectId();
function calculate(inputs: any[], period: any, allUsers?: any[]) {
  const [matters, tasks, suppliedUsers, templates, instances, paid] = inputs;
  const users = allUsers || suppliedUsers;
  const tasksByCaseId = new Map<string, any[]>();
  for (const task of tasks) { const key = String(task.caseId); const group = tasksByCaseId.get(key) || []; group.push(task); tasksByCaseId.set(key, group); }
  const collections = new Map(paid.map((row: any) => [String(row._id), row.total]));
  const keyActions = buildCollectedKeyActionRows({ matters, tasksByCaseId,
    templatesById: new Map(templates.map((row: any) => [String(row._id), row])),
    instancesByCaseId: new Map(instances.map((row: any) => [String(row.caseId), row])),
    paidInvoicesByCaseId: collections, historicalCollectedByCaseId: collections,
    roleByName: buildRoleByName(users), fromDate: null, toDate: null, selectedMemberName: null });
  return buildStaffPerformance({ users, keyActions, independentTasks: [], operations: [], period });
}
async function main() {
  delete process.env.MONGO_URI; delete process.env.RESEND_API_KEY;
  process.env.APP_TIMEZONE = 'Africa/Kigali'; process.env.JWT_SECRET = 'isolated-ranking-performance';
  process.env.NOTIFICATION_EMAIL_ENABLED = 'false';
  const binary = path.resolve(__dirname, '../../node_modules/.cache/mongodb-memory-server/test-mongod.exe');
  assert(existsSync(binary));
  const replica = await MongoMemoryReplSet.create({ binary: { systemBinary: binary, version: '7.0.14' },
    replSet: { count: 1, storageEngine: 'wiredTiger' }, instanceOpts: [{ launchTimeout: 120000 }] });
  let server: ReturnType<express.Express['listen']> | undefined;
  try {
    await mongoose.connect(replica.getUri(), { dbName: 'staff_ranking_speed', monitorCommands: true });
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const manager = await User.create({ name: 'Speed Manager', email: 'manager@speed.invalid', role: 'managing_partner', passwordHash: 'test-only' });
    const alice = await User.create({ name: 'Speed Alice', email: 'alice@speed.invalid', role: 'associate', passwordHash: 'test-only' });
    const bob = await User.create({ name: 'Speed Bob', email: 'bob@speed.invalid', role: 'partner', passwordHash: 'test-only' });
    await User.create({ name: 'Inactive Staff', email: 'inactive@speed.invalid', role: 'intern', passwordHash: 'test-only', isActive: false });
    const stamp = new Date(Date.now() - 60000), historic = new Date('2010-01-10T10:00:00Z');
    const templateId = oid();
    const steps = Array.from({ length: 12 }, (_, i) => ({ key: `work_${i}`, title: `Work ${i}`, stageKey: 'work', order: i + 1, percentage: i === 11 ? 12 : 8, actions: [] }));
    await Template.collection.insertOne({ _id: templateId, name: 'Speed fixture', matterType: 'Speed fixture', stages: [{ key: 'work', title: 'Work', percentage: 100 }], steps });
    const cases: any[] = [], workflows: any[] = [], invoices: any[] = [], tasks: any[] = [];
    const make = (kind: 'idle' | 'historic' | 'recent' | 'string' | 'fallback' | 'checked' | 'undated' | 'taskOnly' | 'mixed' | 'legacyTask') => {
      const _id = oid(), seq = cases.length;
      const matter = { _id, caseNo: `SPEED-${seq}`, budget: '1000', assignedTo: alice.name,
        caseAssignments: { initiator: alice.name }, caseManagement: { qualityScore: 90 }, status: 'Open', workflowTemplateId: templateId,
        createdAt: historic, updatedAt: stamp };
      cases.push(matter);
      invoices.push({ _id: oid(), caseId: _id, invoiceNo: `SPEED-${seq}`, year: 2026, seqYear: seq + 1, seqCase: 1, amount: 1000, status: 'Paid' });
      if (kind !== 'taskOnly') workflows.push({ caseId: _id, templateId, status: 'Active', steps: steps.map((step, index) => ({
        stepKey: step.key, title: step.title, stageKey: step.stageKey, order: step.order, percentage: step.percentage,
        status: kind === 'idle' || kind === 'legacyTask' ? 'Not Started' : kind === 'checked' ? 'In Progress' : 'Completed',
        ...(kind === 'idle' || kind === 'fallback' || kind === 'checked' || kind === 'undated' ? {} : {
          completedAt: kind === 'string' || kind === 'legacyTask' ? stamp.toISOString() : kind === 'historic' || (kind === 'mixed' && index < 6) ? historic : stamp,
        }),
        startAt: new Date(+stamp - 3600000), dueAt: new Date(+stamp + 3600000),
        actions: kind === 'checked' ? [{ done: true, doneAt: stamp }] : [],
      })) });
      if (['fallback', 'checked', 'taskOnly', 'legacyTask'].includes(kind)) for (const step of steps) tasks.push({ _id: oid(), caseId: _id,
        taskNo: `SPEED-TASK-${seq}-${step.key}`,
        workflowStepKey: step.key, title: step.title, assignee: alice.name, status: kind === 'checked' ? 'In Progress' : 'Completed',
        completedAt: kind === 'fallback' || kind === 'taskOnly' ? stamp : kind === 'legacyTask' ? historic : undefined,
        updatedAt: stamp, qualityScore: 90, dueDate: stamp.toISOString(), createdAt: historic });
      return _id;
    };
    for (let i = 0; i < 500; i++) make('idle');
    for (let i = 0; i < 500; i++) make('historic');
    for (let i = 0; i < 12; i++) make('recent');
    for (const kind of ['string', 'fallback', 'checked', 'undated', 'taskOnly', 'mixed', 'legacyTask'] as const) make(kind);
    // Immutable handover context must still attribute old work to its original owner.
    const handoverId = make('recent');
    const handover = cases.find(row => row._id === handoverId)!;
    handover.assignedTo = bob.name; handover.caseAssignments.initiator = bob.name;
    handover.assignmentHandoverHistory = [{ role: 'Initiator', previousAssignee: alice.name, nextAssignee: bob.name, changedAt: new Date(+stamp + 1000) }];
    await Case.collection.insertMany(cases); await Workflow.collection.insertMany(workflows);
    await Invoice.collection.insertMany(invoices); await Task.collection.insertMany(tasks);
    const users = await User.find().select('_id name role isActive tpaHistory').lean();
    const period = resolveOptionalReportRange({ range: 'weekly' }); assert(period && !('error' in period));
    const beforeStart = performance.now();
    const beforeInputs = await loadStaffProfitabilityInputs(null, new Date(0), new Date());
    const baseline = calculate(beforeInputs, period, users);
    const beforeMs = performance.now() - beforeStart;
    const afterStart = performance.now();
    const afterInputs = await loadStaffPerformanceInputs(period);
    const optimized = calculate(afterInputs, period);
    const afterMs = performance.now() - afterStart;
    assert.deepEqual(optimized, baseline, 'Period scores, fees, ranks, diagnostics and individual work match the previous full-history calculation exactly');
    assert(afterInputs[0].length < beforeInputs[0].length / 10, 'Most unrelated matters must never be transferred or calculated');
    assert.equal(afterInputs[0].length, 20);
    assert(optimized.rows.find(row => row.id === String(alice._id))!.work.some(work => work.caseId === String(handoverId)), 'Handover owner remains credited');
    assert.deepEqual(rankStaffPerformance(rankStaffPerformance(optimized.rows, 'all'), 'role'), optimized.rows, 'Comparison changes never mutate measurements or accumulate weights');
    const oldWindow = resolveOptionalReportRange({ range: 'custom', from: '2010-01-01', to: '2010-01-31' }); assert(oldWindow && !('error' in oldWindow));
    assert.deepEqual(calculate(await loadStaffPerformanceInputs(oldWindow), oldWindow), calculate(beforeInputs, oldWindow, users));
    assert.deepEqual(calculate(await loadStaffPerformanceInputs(null), null), calculate(beforeInputs, null, users));
    console.log(JSON.stringify({ fixtureMatters: beforeInputs[0].length, mattersLoadedForPeriod: afterInputs[0].length,
      previousLoadAndCalculationMs: Math.round(beforeMs), optimizedLoadAndCalculationMs: Math.round(afterMs),
      reductionPercent: Math.round((1 - afterMs / beforeMs) * 100) }));
    console.log('PASS: baseline equivalence for current, historical and all-time windows, legacy dates/checklists/tasks, undated work, full-history allocations, inactive users and handovers');

    const app = express(); app.use(express.json()); app.use(invalidateFinanceReadsOnWrite); app.use('/api', routes);
    app.post('/test-write', async (_req, res) => { await Case.collection.updateOne({ _id: handoverId }, { $set: { 'caseManagement.qualityScore': 50 } }); res.json({ ok: true }); });
    server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address(); assert(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    const token = jwt.sign({ id: String(manager._id) }, process.env.JWT_SECRET!);
    let queries = 0, matterReads = 0;
    mongoose.connection.getClient().on('commandStarted', event => {
      if (['find', 'aggregate', 'distinct', 'getMore'].includes(event.commandName)) queries++;
      if (event.commandName === 'find' && event.command.find === Case.collection.name) matterReads++;
    });
    async function request(query = '', method = 'GET') {
      const started = performance.now(), response = await fetch(`${base}${method === 'GET' ? '/api/reports/staff-performance?range=weekly' + query : '/test-write'}`, {
        method, headers: { Authorization: `Bearer ${token}` },
      });
      const body: any = await response.json(); assert.equal(response.status, 200, body.message);
      return { body, ms: Math.round(performance.now() - started) };
    }
    invalidateFinanceReads(); queries = 0; matterReads = 0;
    const cold = await request(); assert.equal(matterReads, 1);
    queries = 0; matterReads = 0;
    const warm = await request(`&teamMemberId=${alice._id}`);
    assert.equal(matterReads, 0); assert.equal(queries, 1, 'Only the authentication check may query MongoDB for a warm report');
    assert.equal(warm.body.rows[0].rank, cold.body.rows.find((row: any) => row.id === String(alice._id)).rank);
    queries = 0;
    const comparison = await request('&comparison=all'); assert.equal(queries, 1, 'Normalization reuses the same financial snapshot');
    const roleAgain = await request(); assert.deepEqual(roleAgain.body, cold.body);
    await request('', 'POST');
    const fresh = await request();
    assert.notEqual(fresh.body.rows.find((row: any) => row.id === String(alice._id)).quality, cold.body.rows.find((row: any) => row.id === String(alice._id)).quality, 'Writes invalidate the cache');
    invalidateFinanceReads(); matterReads = 0;
    await Promise.all([request(), request('&comparison=all'), request(`&teamMemberId=${alice._id}`)]);
    assert.equal(matterReads, 1, 'Concurrent requests share the cold financial calculation');
    matterReads = 0; await request('&refresh=true'); assert.equal(matterReads, 1, 'Refresh recalculates current source data');
    console.log(JSON.stringify({ coldHttpMs: cold.ms, warmIndividualHttpMs: warm.ms, comparisonHttpMs: comparison.ms }));
    console.log('PASS: authentication, warm reads, comparison reuse, stable individual rank, write invalidation, concurrent cold reads and manual refresh');
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    await mongoose.disconnect(); await replica.stop();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
