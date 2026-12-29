/** Disposable data only. Measure payloads before proxy or MongoDB wire compression. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { get } from 'node:http';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import app from '../app';
import User from '../models/userModel';
import Case from '../models/caseModel';
import Prospect from '../models/prospectModel';
import Workflow from '../models/workflowInstanceModel';
import Notification from '../models/notificationModel';
import Delivery from '../models/emailDeliveryModel';
import { runReminderScan } from '../jobs/reminderScheduler';
import { runBusinessReminders } from '../jobs/businessReminders';

async function main() {
  delete process.env.MONGO_URI;
  process.env.JWT_SECRET = 'bandwidth-isolated-test-only';
  process.env.NOTIFICATION_EMAIL_ENABLED = 'true';
  process.env.NOTIFICATION_EMAIL_ALLOWLIST = '';
  process.env.BANDWIDTH_METRICS = 'true';
  globalThis.fetch = async () => { throw new Error('External requests disabled'); };
  const binary = path.resolve(__dirname, '../../node_modules/.cache/mongodb-memory-server/test-mongod.exe');
  const db = await MongoMemoryReplSet.create({ binary: { version: '7.0.14', ...(existsSync(binary) ? { systemBinary: binary } : {}) },
    instanceOpts: [{ launchTimeout: 120000 }], replSet: { count: 1 } });
  let server: ReturnType<typeof app.listen> | undefined;
  try {
    await mongoose.connect(db.getUri(), { monitorCommands: true });
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const staff = await User.create({ name: 'Owner', role: 'associate', email: 'owner@test.invalid', passwordHash: 'test' });
    const manager = await User.create({ name: 'Manager', role: 'managing_director', email: 'manager@test.invalid', passwordHash: 'test' });
    const intern = await User.create({ name: 'Intern', role: 'intern', email: 'intern@test.invalid', passwordHash: 'test' });
    const now = new Date();
    const sample = Array.from({ length: 30 }, (_, i) => ({
      _id: new mongoose.Types.ObjectId(), caseNo: 'SAMPLE-' + i, caseType: 'Transactional Cases', parties: 'Example ' + i,
      assignedTo: staff.name, caseAssignments: { initiator: staff.name }, status: i < 15 ? 'In Progress' : i < 25 ? 'Closed' : 'Temporarily Closed',
      createdAt: new Date(+now - i * 1000), updatedAt: new Date(+now - i * 1000),
      clientContacts: [{ name: 'Example ' + i, email: 'test' + i + '@test.invalid' }],
      caseManagement: { keyActionQualityScores: [{ stepKey: 'example', score: 90 }] },
      workflowProgress: { currentStepTitle: 'First step', currentStepDueAt: new Date(+now + (i === 1 ? 4 : 12) * 86400000) },
    }));
    await Case.collection.insertMany(sample as any[]);
    const due = new Date(+now - 3600000);
    const steps = Array.from({ length: 60 }, (_, i) => ({ stepKey: 'key-' + i, title: 'Fixture action ' + i, status: 'In Progress',
      dueAt: i < 20 ? due : new Date(+now + 864000000) }));
    await Workflow.collection.insertOne({ caseId: sample[0]!._id, templateId: new mongoose.Types.ObjectId(), status: 'Active', steps } as any);
    await Prospect.collection.insertMany(Array.from({ length: 10 }, (_, i) => ({ prospectNo: 'P-' + i, clientName: 'Example',
      stage: 'New', isActive: true, assignedTo: staff._id, nextFollowUpDate: due })) as any[]);
    const scan = async () => { await runReminderScan(now); await runBusinessReminders(now); };
    await scan();
    assert.equal(await Notification.countDocuments(), 30);
    const deliveries = await Delivery.countDocuments();
    assert.equal(deliveries, 11);
    let commands = 0, writes = 0;
    mongoose.connection.getClient().on('commandStarted', ({ commandName, command }) => {
      if (commandName === 'find') commands++;
      if (['update', 'insert', 'findAndModify'].includes(commandName) && [Notification.collection.name, Delivery.collection.name].includes(command[commandName])) writes++;
    });
    await scan();
    assert.equal(writes, 0);
    assert(commands <= 15, 'Reads should scale with owners and batches, not the number of actions');
    console.log('PASS: unchanged scan', { reads: commands, writes, deliveries });
    assert.equal(await Notification.countDocuments(), 30);
    assert.equal(await Delivery.countDocuments(), deliveries);

    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as { port: number }).port;
    const request = (route: string, actor = manager, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; body: Buffer; headers: import('node:http').IncomingHttpHeaders }>((resolve, reject) => {
        get({ hostname: '127.0.0.1', port, path: '/api' + route, headers: {
          Authorization: 'Bearer ' + jwt.sign({ id: String(actor._id) }, process.env.JWT_SECRET!), ...headers,
        } }, res => {
          const chunks: Buffer[] = [];
          res.on('data', chunk => chunks.push(chunk));
          res.on('error', reject);
          res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
        }).on('error', reject);
      });
    const full = await request('/cases');
    const active = await request('/cases?view=active');
    assert.equal(active.status, 200);
    assert.equal(JSON.parse(full.body.toString()).length, 30);
    const rows = JSON.parse(active.body.toString());
    assert.equal(rows.length, 15);
    assert.equal(rows[0].caseNo, sample[0]!.caseNo);
    assert.equal(rows[0].clientContacts, undefined);
    assert.equal(rows[0].caseManagement, undefined);
    assert.equal(rows[0].workflowProgress.currentStepTitle, 'First step');
    assert.equal(JSON.parse((await request('/cases?view=temporarily-closed')).body.toString()).length, 5);
    assert.equal(JSON.parse((await request('/cases?view=closed&compact=1')).body.toString()).length, 10);
    assert(active.body.length < full.body.length);
    assert.match(active.headers.vary || '', /Authorization/);
    assert.match(active.headers['cache-control'] || '', /private, no-cache/);
    assert(active.headers.etag);
    const check = { 'If-None-Match': active.headers.etag };
    const unchanged = await request('/cases?view=active', manager, check);
    assert.equal(unchanged.status, 304);
    assert.equal(unchanged.body.length, 0);
    const allowed = await request('/cases?view=active', intern, check);
    assert.equal(allowed.status, 200);
    assert.deepEqual(JSON.parse(allowed.body.toString()).map((row: any) => row.caseNo), ['SAMPLE-1']);
    await Workflow.collection.updateOne({ caseId: sample[0]!._id }, { $set: { 'steps.0.status': 'Awaiting Review' } });
    const changed = await request('/cases?view=active', manager, check);
    assert.equal(changed.status, 200);
    assert.equal(JSON.parse(changed.body.toString())[0].workflowPending.review, 1);
    console.log('PASS: permissions, lifecycle, pending counts and revalidation', { full: full.body.length, active: active.body.length, unchanged: unchanged.body.length });

    const plain = await request('/dashboard/bootstrap', manager, { 'Accept-Encoding': 'identity' });
    const zipped = await request('/dashboard/bootstrap', manager, { 'Accept-Encoding': 'gzip' });
    assert.equal(plain.status, 200);
    assert.equal(zipped.status, 200);
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(zipped.headers['content-encoding'], 'gzip');
    const sections = (data: Buffer) => Object.fromEntries(data.toString().trim().split('\n').map(line => {
      const item = JSON.parse(line);
      return [item.section, item];
    }));
    const decoded = sections(gunzipSync(zipped.body));
    const original = sections(plain.body);
    assert.equal(original.cases.value.length, 30);
    assert.deepEqual(decoded.cases, original.cases);
    assert.deepEqual(Object.keys(decoded).sort(), Object.keys(original).sort());
    assert(zipped.body.length < plain.body.length);
    console.log('PASS: dashboard stream with and without gzip', { raw: plain.body.length, gzip: zipped.body.length });
  } finally {
    server?.close();
    await mongoose.disconnect();
    await db.stop();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
