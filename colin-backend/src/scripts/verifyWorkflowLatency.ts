/** Confirmed-save timings with synthetic matters and a controlled database RTT. No .env or real mail. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import app from '../app';
import User from '../models/userModel';
import Case from '../models/caseModel';
import Workflow from '../models/workflowInstanceModel';
import Template from '../models/workflowTemplateModel';
import Invoice from '../models/invoiceModel';
import Ledger from '../models/staffEarningsLedgerModel';
import { snapshotCaseEarnings } from '../services/earningSnapshotService';

async function main() {
  delete process.env.MONGO_URI;
  delete process.env.RESEND_API_KEY;
  process.env.NOTIFICATION_EMAIL_ENABLED = 'false';
  process.env.JWT_SECRET = 'isolated-confirmed-workflow-latency';
  const baseline = process.argv.includes('--baseline');
  const reportOnly = process.argv.includes('--report-only');
  const delayArgument = process.argv.find(value => value.startsWith('--database-delay-ms='));
  const injectedOneWayDelayMs = delayArgument ? Number(delayArgument.split('=')[1]) : 20;
  assert(Number.isFinite(injectedOneWayDelayMs) && injectedOneWayDelayMs >= 0 && injectedOneWayDelayMs <= 100);
  const count = process.argv.includes('--large') ? 200 : 60;
  const directory = path.resolve(__dirname, '../../../node_modules/.cache/workflow-latency');
  mkdirSync(directory, { recursive: true });
  const replica = await MongoMemoryReplSet.create({ binary: { version: '7.0.14', systemBinary: path.resolve(__dirname, '../../node_modules/.cache/mongodb-memory-server/test-mongod.exe') },
    replSet: { count: 1, storageEngine: 'wiredTiger' }, instanceOpts: [{ launchTimeout: 120000 }] });
  const realUrl = new URL(replica.getUri());
  const upstreamPort = Number(realUrl.port), upstreamHost = realUrl.hostname;
  let oneWayDelay = 0;
  const sockets = new Set<net.Socket>();
  const proxy = net.createServer(client => {
    const upstream = net.connect(upstreamPort, upstreamHost);
    client.setNoDelay(true); upstream.setNoDelay(true);
    sockets.add(client); sockets.add(upstream);
    const relay = (destination: net.Socket, chunk: Buffer) => {
      if (!oneWayDelay) { if (!destination.destroyed) destination.write(chunk); return; }
      setTimeout(() => { if (!destination.destroyed) destination.write(chunk); }, oneWayDelay);
    };
    client.on('data', chunk => relay(upstream, chunk));
    upstream.on('data', chunk => relay(client, chunk));
    client.on('error', () => upstream.destroy()); upstream.on('error', () => client.destroy());
    client.on('close', () => { sockets.delete(client); upstream.destroy(); });
    upstream.on('close', () => { sockets.delete(upstream); client.destroy(); });
  });
  proxy.listen(0, '127.0.0.1'); await once(proxy, 'listening');
  realUrl.port = String((proxy.address() as net.AddressInfo).port);
  realUrl.searchParams.set('directConnection', 'true');
  let server: ReturnType<typeof app.listen> | undefined;
  try {
    await mongoose.connect(realUrl.toString(), { dbName: 'workflow_latency_verification', monitorCommands: true });
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const users: any[] = await User.create([
      { name: 'Latency Owner', email: 'owner@latency.invalid', role: 'associate', passwordHash: 'synthetic-only' },
      { name: 'Latency Reviewer', email: 'reviewer@latency.invalid', role: 'senior_associate', passwordHash: 'synthetic-only' },
      { name: 'Latency Approver', email: 'approver@latency.invalid', role: 'partner', passwordHash: 'synthetic-only' },
    ]);
    const now = new Date();
    const template: any = await Template.create({ name: 'Latency fixture', matterType: 'Latency fixture', caseType: 'Litigation Cases', active: true,
      stages: [{ key: 'work', title: 'Work', order: 1, percentage: 100 }],
      steps: Array.from({ length: count }, (_, i) => ({ key: `step-${i}`, title: `Key Action ${i + 1}`, stageKey: 'work', order: i + 1, percentage: 100 / count, actions: [], outputs: [] })) });
    const matter: any = await Case.create({ caseNo: 'LATENCY-1', parties: 'Synthetic latency matter', caseType: 'Litigation Cases', status: 'In Progress',
      assignedTo: users[0].name, caseAssignments: { initiator: users[0].name, reviewer: users[1].name, signerApprover: users[2].name },
      budget: '1000000', workflowTemplateId: template._id, workflow: template.matterType, matterType: template.matterType,
      workflowProgress: { status: 'In Progress' }, caseManagement: { qualityScore: 90, qualityScoredBy: users[1].name, qualityScoredAt: now } });
    await Invoice.create({ caseId: matter._id, invoiceNo: 'LATENCY-INV', year: 2026, seqYear: 1, seqCase: 1, date: '2026-12-08', amount: 300000, status: 'Paid' });
    await Workflow.create({ caseId: matter._id, templateId: template._id, currentStepKey: `step-${count - 2}`, steps: template.steps.map((step: any, i: number) => ({
      stepKey: step.key, title: step.title, stageKey: 'work', stageTitle: 'Work', stageOrder: 1, order: i + 1, percentage: 100 / count, stagePercentage: 100,
      status: i < count - 2 ? 'Completed' : 'Not Started', startAt: new Date(+now - 3600000), dueAt: new Date(+now + 3600000),
      ...(i < count - 2 ? { doneAt: now, submittedAt: now, reviewedAt: now, approvedAt: now, completedAt: now, completionBasis: 'approval' } : {}),
    })) });
    server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/api`;
    const request = async (suffix: string, actor = 0, body?: any) => {
      const response = await fetch(base + suffix, { method: body ? 'POST' : 'GET', headers: {
        Authorization: `Bearer ${jwt.sign({ id: String(users[actor]._id) }, process.env.JWT_SECRET!)}`, 'Content-Type': 'application/json',
      }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const result = await response.json() as any;
      assert.equal(response.status, 200, `${suffix}: ${JSON.stringify(result)}`);
      return result;
    };
    const management = `/case-management/cases/${matter._id}`;
    const workflow = `/workflows/cases/${matter._id}`;
    await request(management); // Warm the template index; measured saves remain authoritative.
    const measuredDatabasePingMs = [];
    oneWayDelay = injectedOneWayDelayMs;
    for (let i = 0; i < 3; i++) { const started = performance.now(); await mongoose.connection.db!.command({ ping: 1 }); measuredDatabasePingMs.push(Math.round(performance.now() - started)); }
    oneWayDelay = 0;
    console.log(JSON.stringify({ measuredDatabasePingMs }));
    let commands: Record<string, number> | undefined;
    let actionStarted = 0;
    let trace: any[] = [];
    mongoose.connection.getClient().on('commandStarted', event => {
      if (commands && !['hello', 'ismaster', 'endSessions'].includes(event.commandName)) {
        commands[event.commandName] = (commands[event.commandName] || 0) + 1;
        trace.push({ operation: event.commandName, collection: event.command[event.commandName], atMs: Math.round(performance.now() - actionStarted) });
      }
    });
    const results: any[] = [];
    const timed = async (action: string, run: () => Promise<any>) => {
      commands = {}; oneWayDelay = injectedOneWayDelayMs;
      const started = performance.now();
      actionStarted = started; trace = [];
      let result: any;
      try { result = await run(); }
      finally { oneWayDelay = 0; }
      const elapsedMs = Math.round(performance.now() - started);
      results.push({ action, elapsedMs, commands, trace }); commands = undefined;
      console.log(JSON.stringify({ action, elapsedMs, commands: results[results.length - 1].commands }));
      return result;
    };
    const stepKey = `step-${count - 2}`;
    await timed('Overview tick', () => request(`${workflow}/steps/${stepKey}/complete`, 0, {}));
    await timed('Send to Reviewer', () => request(`${management}/request-review`, 0, { stepKey }));
    const reviewed = await timed('Complete Review / Send to Approver', () => request(`${management}/request-approval`, 1, { stepKey }));
    assert.equal(reviewed.steps.find((step: any) => step.stepKey === stepKey).status, 'Completed', 'Review plus quality scoring must still complete work');
    const approved = await timed('Approve / Complete', () => request(`${management}/approve`, 2, { stepKey }));
    assert(approved.steps.find((step: any) => step.stepKey === stepKey).approvedAt);
    await timed('Next Overview tick', () => request(`${workflow}/steps/step-${count - 1}/complete`, 0, {}));
    const saved = await request(workflow);
    assert.equal(saved.steps.find((step: any) => step.stepKey === stepKey).status, 'Completed');
    assert.equal(saved.steps.find((step: any) => step.stepKey === `step-${count - 1}`).status, 'Done');
    const ledgerBefore = await Ledger.find({ caseId: matter._id }).sort({ entryKey: 1 }).lean();
    await snapshotCaseEarnings(matter._id);
    assert.deepEqual(await Ledger.find({ caseId: matter._id }).sort({ entryKey: 1 }).lean(), ledgerBefore, 'The full financial snapshot must already be persisted before the response');
    const financialRows = ledgerBefore.map((entry: any) => ({ action: entry.keyActionKey, role: entry.assignmentRole,
      staff: entry.staffKey, rate: entry.tpaPercent, quality: entry.qualityScore, timeliness: entry.timelinessScore,
      base: entry.eligibleCollectedBase, fee: entry.earnedFee, revision: entry.revision, history: entry.inputHistory.length,
    })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const financialFingerprint = createHash('sha256').update(JSON.stringify(financialRows)).digest('hex');
    const report = { syntheticOnly: true, steps: count, injectedOneWayDelayMs, measuredDatabasePingMs, results, financialFingerprint, ledgerEntries: ledgerBefore.length };
    const baselinePath = path.join(directory, `baseline-${count}.json`);
    if (!baseline && existsSync(baselinePath)) {
      assert.equal(financialFingerprint, JSON.parse(readFileSync(baselinePath, 'utf8')).financialFingerprint, 'Amounts, frozen rates, revisions and history must match the original implementation');
    }
    writeFileSync(baseline ? baselinePath : path.join(directory, `updated-${count}-delay-${injectedOneWayDelayMs}.json`), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ...report, results: results.map(({ trace, ...result }) => result) }));
    if (!baseline && !reportOnly) assert(results.every(result => result.elapsedMs < 1000), 'Confirmed-save timings exceeded the one-second target; inspect the measured database ping and command trace');
  } finally {
    if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())); }
    await mongoose.disconnect();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => proxy.close(() => resolve()));
    await replica.stop();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
