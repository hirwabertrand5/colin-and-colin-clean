/** Isolated API regression checks. Never loads .env, real accounts or email providers. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../app';
import User from '../models/userModel';
import Notification from '../models/notificationModel';
import Workflow from '../models/workflowInstanceModel';
import Task from '../models/taskModel';
import IndependentTask from '../modules/independentTasks/models/independentTaskModel';
import Delivery from '../models/emailDeliveryModel';

async function main() {
  delete process.env.MONGO_URI;
  process.env.JWT_SECRET = 'isolated-notification-count-verification';
  process.env.NOTIFICATION_EMAIL_ENABLED = 'false';
  const binary = path.resolve(__dirname, '../../node_modules/.cache/mongodb-memory-server/test-mongod.exe');
  const database = await MongoMemoryServer.create({ binary: { version: '7.0.14', ...(existsSync(binary) ? { systemBinary: binary } : {}) } });
  let server: ReturnType<typeof app.listen> | undefined;
  const nativeFetch = globalThis.fetch;
  let providerCalls = 0;
  globalThis.fetch = (input, options) => {
    if (!String(input).startsWith('http://127.0.0.1:')) {
      providerCalls++;
      throw new Error('External calls are forbidden in this verification');
    }
    return nativeFetch(input, options);
  };
  try {
    await mongoose.connect(database.getUri(), { dbName: 'notification_count_verification' });
    const roles = (User.schema.path('role') as any).enumValues as string[];
    const users = await User.insertMany(roles.map((role, i) => ({ name: `Count account ${i}`, email: `counts-${i}@test.invalid`, role, passwordHash: 'test-only' })));
    const userIds = users.map(user => user._id);
    const owner = users[0]!;
    const other = users[1]!;
    const ids = Array.from({ length: 300 }, () => new mongoose.Types.ObjectId()).reverse();
    const oldDate = Date.now() - 86400000;
    await Notification.insertMany(ids.map((_id, i) => ({
      _id, type: i < 8 ? 'TASK_ASSIGNED' : 'EVENT_CHANGED', title: `Count fixture ${i}`, message: 'Synthetic history',
      audienceRoles: roles, audienceUserIds: i === 0 ? [owner._id] : [],
      isReadBy: i >= 66 && i < 200 ? userIds : [],
      // Tied timestamps exercise the secondary sort and page boundaries.
      createdAt: new Date(oldDate - Math.floor(i / 10) * 1000),
    })));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
    const request = async (user: any, route: string, method = 'GET', expected = 200) => {
      const response = await fetch(`${base}${route}`, { method, headers: { Authorization: `Bearer ${jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET!)}` } });
      assert.equal(response.status, expected, `${method} ${route}`);
      const data: any = await response.json();
      return data;
    };
    const count = async (user: any) => (await request(user, '/notifications/unread-count')).unread as number;

    for (const user of users) {
      const all = await request(user, '/notifications?page=1&pageSize=200');
      assert.equal(all.total, 300); assert.equal(all.items.length, 200);
      assert.equal(all.items.filter((n: any) => !n.isReadBy.includes(String(user._id))).length, 66);
      assert.equal(all.unreadCount, 166); assert.equal(await count(user), 166);
      const category = await request(user, '/notifications?filter=TASK_ASSIGNED&page=1');
      assert.equal(category.total, 8); assert.equal(category.unreadCount, 166);
      const unread = await request(user, '/notifications?filter=unread&page=1');
      assert.equal(unread.total, 166); assert.equal(unread.unreadCount, 166);
    }
    console.log(`PASS: All ${roles.length} roles use the full unread total across filters, including overlapping user/role audiences.`);

    const collected: string[] = [];
    for (let page = 1; page <= 6; page++) {
      const result = await request(owner, `/notifications?page=${page}`);
      assert.equal(result.page, page); assert.equal(result.hasMore, page < 6);
      collected.push(...result.items.map((item: any) => item._id));
    }
    assert.deepEqual(collected, ids.map(String));
    assert.equal(new Set(collected).size, 300);
    assert(Array.isArray(await request(owner, '/notifications')));
    for (const query of ['page=0', 'page=-1', 'page=wat', 'page=1&pageSize=0', 'page=1&pageSize=201', 'page=1&page=2']) {
      await request(owner, `/notifications?${query}`, 'GET', 400);
    }
    assert.equal((await request(owner, '/notifications?page=999')).page, 6);
    console.log('PASS: Every older alert is accessible with stable pages; invalid pages are rejected and legacy clients retain array responses.');

    const privateAlert = await Notification.create({ type: 'EVENT_CHANGED', title: 'Private', message: 'Only owner', audienceUserIds: [owner._id] });
    await request(other, `/notifications/${privateAlert._id}/read`, 'POST', 404);
    await request(owner, `/notifications/${ids[0]}/read`, 'POST');
    assert.equal(await count(owner), 166); // 166 shared - 1 opened + 1 private
    assert.equal(await count(other), 166);
    await request(owner, '/notifications/read-all', 'POST');
    assert.equal(await count(owner), 0); assert.equal(await count(other), 166);
    assert.equal((await request(owner, '/notifications?page=999&filter=unread')).page, 1);
    assert.equal((await request(owner, '/notifications?page=1')).total, 301);
    console.log('PASS: Opening and marking all read update the full account, preserve history and leave other recipients untouched.');

    await Notification.insertMany(Array.from({ length: 250 }, (_, i) => ({
      type: 'EVENT_CHANGED', title: `Older unread ${i}`, message: 'Beyond the old limit',
      audienceUserIds: [owner._id], createdAt: new Date(oldDate - 86400000 - i * 1000),
    })));
    const largeUnread = await request(owner, '/notifications?filter=unread&page=1&pageSize=200');
    assert.equal(largeUnread.items.length, 200); assert.equal(largeUnread.total, 250);
    assert.equal(largeUnread.unreadCount, 250); assert.equal(await count(owner), 250);
    const remaining = await request(owner, '/notifications?filter=unread&page=2&pageSize=200');
    assert.equal(remaining.items.length, 50); assert.equal(remaining.unreadCount, 250);
    await request(owner, '/notifications/read-all', 'POST');
    assert.equal(await count(owner), 0);
    console.log('PASS: More than 200 unread alerts retain their full total and remain accessible across unread pages.');

    const caseId = new mongoose.Types.ObjectId();
    const step = (stepKey: string, extra: any) => ({ stepKey, title: stepKey, status: 'In Progress', ...extra });
    await Workflow.collection.insertOne({ caseId, steps: [
      step('review-done', { status: 'Awaiting Approval', reviewedAt: new Date() }),
      step('approval-done', { status: 'Completed', approvedAt: new Date() }),
      step('correction-done', { status: 'Awaiting Review', correctionRequest: { resolvedAt: new Date() } }),
      step('reminder-done', { status: 'Done' }),
      step('review-pending', { status: 'Awaiting Review' }),
      step('approval-pending', { status: 'Awaiting Approval' }),
      step('correction-pending', { correctionRequest: { requestedAt: new Date() } }),
    ] } as any);
    const completedTask = new mongoose.Types.ObjectId();
    const approvedTask = new mongoose.Types.ObjectId();
    const correctedTask = new mongoose.Types.ObjectId();
    const startedTask = new mongoose.Types.ObjectId();
    const readBeforeHandling = new mongoose.Types.ObjectId();
    await IndependentTask.collection.insertMany([
      { _id: completedTask, taskNumber: 'COUNT-COMPLETED', status: 'Completed' },
      { _id: startedTask, taskNumber: 'COUNT-STARTED', status: 'In Progress' },
    ] as any);
    await Task.collection.insertMany([
      { _id: approvedTask, taskNo: 'COUNT-APPROVED', status: 'Completed', approvalStatus: 'Approved' },
      { _id: correctedTask, taskNo: 'COUNT-CORRECTED', status: 'Awaiting Review', approvalStatus: 'Pending' },
      { _id: readBeforeHandling, taskNo: 'COUNT-READ-FIRST', status: 'Awaiting Review', approvalStatus: 'Pending' },
    ] as any);
    const handledSpecs: any[] = [
      { type: 'CASE_MANAGEMENT_REVIEW_REQUESTED', caseId, stepKey: 'review-done' },
      { type: 'CASE_MANAGEMENT_APPROVAL_REQUESTED', caseId, stepKey: 'approval-done' },
      { type: 'CASE_MANAGEMENT_CHANGES_REQUESTED', caseId, stepKey: 'correction-done' },
      { type: 'TASK_DUE_REMINDER', caseId, stepKey: 'reminder-done' },
      { type: 'TASK_DUE_REMINDER', taskId: completedTask },
      { type: 'TASK_APPROVAL_REQUESTED', taskId: approvedTask },
      { type: 'CASE_MANAGEMENT_CHANGES_REQUESTED', taskId: correctedTask },
      { type: 'TASK_ASSIGNED', taskId: startedTask },
      { type: 'TASK_APPROVAL_REQUESTED', taskId: readBeforeHandling, isReadBy: userIds },
      { type: 'EVENT_CHANGED', resolvedAt: new Date() },
    ];
    const pendingSpecs: any[] = [
      { type: 'CASE_MANAGEMENT_REVIEW_REQUESTED', caseId, stepKey: 'review-pending' },
      { type: 'CASE_MANAGEMENT_APPROVAL_REQUESTED', caseId, stepKey: 'approval-pending' },
      { type: 'CASE_MANAGEMENT_CHANGES_REQUESTED', caseId, stepKey: 'correction-pending' },
      { type: 'TASK_DUE_REMINDER', taskId: new mongoose.Types.ObjectId() },
      { type: 'EVENT_CHANGED', taskId: completedTask },
    ];
    const fixtures = await Notification.insertMany([...handledSpecs, ...pendingSpecs].map((spec, i) => ({
      title: `Automatic handling ${i}`, message: 'Synthetic lifecycle fixture', audienceRoles: roles,
      createdAt: new Date(Date.now() - 60000), ...spec,
    })));
    const manuallyRead = fixtures[8]!;
    await count(owner);
    assert.equal((await Notification.findById(manuallyRead._id))!.resolvedAt, undefined);
    await Task.collection.updateOne({ _id: readBeforeHandling }, { $set: { status: 'Completed', approvalStatus: 'Approved' } });
    await Delivery.insertMany(['pending', 'sent', 'failed'].map((status, i) => ({
      key: `preserved-delivery-${i}`, notificationId: fixtures[i]!._id, to: `safe-${i}@test.invalid`,
      category: fixtures[i]!.type, subject: 'Preserve delivery', html: '<p>Synthetic</p>', status,
    })));
    const emailBefore = JSON.stringify(await Delivery.find().sort({ _id: 1 }).lean());
    const historySize = await Notification.countDocuments();

    for (const user of users) {
      const expected = String(user._id) === String(owner._id) ? 5 : 171;
      // Alternate which endpoint first triggers reconciliation.
      if (user.role === 'managing_director') {
        assert.equal((await request(user, '/notifications?page=1')).unreadCount, expected);
      }
      assert.equal(await count(user), expected);
      const history = await request(user, '/notifications?page=1');
      assert.equal(history.unreadCount, expected);
      const unread = await request(user, '/notifications?filter=unread&page=1&pageSize=200');
      assert.equal(unread.total, expected);
      for (const notification of fixtures.slice(0, handledSpecs.length)) {
        assert(!unread.items.some((item: any) => item._id === String(notification._id)));
        const saved = await Notification.findById(notification._id);
        assert(saved?.resolvedAt);
        assert(saved.isReadBy.some(id => String(id) === String(user._id)));
        assert(saved.isOpenedBy.some(id => String(id) === String(user._id)));
        assert(history.items.some((item: any) => item._id === String(notification._id)));
      }
    }
    for (const notification of fixtures.slice(handledSpecs.length)) {
      const saved = await Notification.findById(notification._id);
      assert.equal(saved?.resolvedAt, undefined);
      assert.equal(saved!.isReadBy.length, 0);
    }
    assert.equal(await Notification.countDocuments(), historySize);
    assert.equal(JSON.stringify(await Delivery.find().sort({ _id: 1 }).lean()), emailBefore);
    assert.equal(providerCalls, 0);
    console.log(`PASS: Handled reviews, approvals, corrections and finished-work reminders become read/opened across all ${roles.length} roles, including previously read requests.`);
    console.log('PASS: Pending work and informational alerts stay unread, history is retained, and email delivery records are unchanged.');
  } finally {
    globalThis.fetch = nativeFetch;
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    await mongoose.disconnect();
    await database.stop();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
