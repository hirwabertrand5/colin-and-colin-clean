/** Real API regression checks on a disposable database; no production data/mail. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import managementRoutes from '../routes/caseManagement';
import notificationRoutes from '../routes/notifications';
import independentRoutes from '../routes/independentTasks';
import caseRoutes from '../routes/case';
import workflowRoutes from '../routes/workflows';
import Case from '../models/caseModel';
import User from '../models/userModel';
import Template from '../models/workflowTemplateModel';
import Workflow from '../models/workflowInstanceModel';
import Invoice from '../models/invoiceModel';
import Notification from '../models/notificationModel';
import Task from '../models/taskModel';
import Ledger from '../models/staffEarningsLedgerModel';
import { completeStepForCase } from '../controllers/workflowController';

async function main() {
  delete process.env.MONGO_URI;
  delete process.env.RESEND_API_KEY;
  process.env.JWT_SECRET = 'isolated-reviewed-completion-verification';
  const binary = path.resolve(__dirname, '../../node_modules/.cache/mongodb-memory-server/test-mongod.exe');
  const replica = await MongoMemoryReplSet.create({ binary: { version: '7.0.14', ...(existsSync(binary) ? { systemBinary: binary } : {}) },
    instanceOpts: [{ launchTimeout: 120000 }], replSet: { count: 1, storageEngine: 'wiredTiger' } });
  let server: ReturnType<express.Express['listen']> | undefined;
  let passed = 0;
  try {
    await mongoose.connect(replica.getUri(), { dbName: 'reviewed_completion_verification' });
    const users: Record<string, any> = {};
    for (const [name, role] of [['Owner', 'associate'], ['Reviewer', 'senior_associate'], ['Approver', 'partner'], ['Other', 'associate'], ['Delegate', 'senior_associate']] as const) {
      users[name!] = await User.create({ name, role, email: `${name!.toLowerCase()}@test.invalid`, passwordHash: 'verification-only' });
    }
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const app = express();
    app.use(express.json());
    app.use('/case-management', managementRoutes);
    app.use('/notifications', notificationRoutes);
    app.use('/cases', caseRoutes);
    app.use('/workflows', workflowRoutes);
    app.use(independentRoutes);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const request = async (name: string, url: string, body?: any, method?: string, status = 200) => {
      const response = await fetch(`${base}${url}`, { method: method || (body ? 'POST' : 'GET'),
        headers: { Authorization: `Bearer ${jwt.sign({ id: String(users[name]._id) }, process.env.JWT_SECRET!)}`, 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      const data = await response.json();
      assert.equal(response.status, status, `${url}: ${JSON.stringify(data)}`);
      return data;
    };
    const pass = (message: string) => console.log(`PASS ${++passed}: ${message}`);
    let number = 0;
    const fixture = async (quality?: number, count = 2) => {
      number++;
      const keys = count === 2 ? ['a', 'b'] : Array.from({ length: count }, (_, i) => `parallel-${i}`);
      const template = await Template.create({ name: `Review ${number}`, matterType: `Review ${number}`, caseType: 'Transactional Cases',
        stages: [{ key: 'delivery', title: 'Delivery', order: 1, percentage: 100 }],
        steps: keys.map((key, i) => ({ key, title: `Action ${key}`, stageKey: 'delivery', order: i + 1, percentage: 100 / count, actions: [], outputs: [] })) });
      const matter = await Case.create({ caseNo: `REVIEW-${number}`, parties: 'Isolated fixture', caseType: 'Transactional Cases', status: 'In Progress',
        assignedTo: 'Owner', caseAssignments: { initiator: 'Owner', reviewer: 'Reviewer', signerApprover: 'Approver' },
        budget: '1000000', workflowTemplateId: template._id, matterType: template.matterType,
        ...(quality === undefined ? {} : { caseManagement: { qualityScore: quality, qualityScoredBy: 'Reviewer', qualityScoredAt: new Date() } }) });
      const instance = await Workflow.create({ caseId: matter._id, templateId: template._id, steps: keys.map((stepKey, i) => ({
        stepKey, title: `Action ${stepKey}`, stageKey: 'delivery', stageTitle: 'Delivery', stageOrder: 1, order: i + 1, percentage: 100 / count,
        status: 'Done', doneAt: new Date(), startAt: new Date(Date.now() - 3600000), dueAt: new Date(Date.now() + 86400000),
      })) });
      await Invoice.create({ caseId: matter._id, invoiceNo: `REVIEW-INV-${number}`, year: 2026, seqYear: number, seqCase: 1, date: '2026-12-03', amount: 1000000, status: 'Paid' });
      return { matter, instance, url: `/case-management/cases/${matter._id}` };
    };
    const f = await fixture();
    await request('Owner', `${f.url}/request-review`, { stepKey: 'a' });
    await request('Owner', `${f.url}/request-review`, { stepKey: 'b' });
    assert.equal((await request('Reviewer', '/notifications/unread-count')).unread, 2);
    let state = await request('Reviewer', `${f.url}/request-approval`, { stepKey: 'a' });
    assert.equal(state.steps[0].status, 'Awaiting Approval');
    assert.equal(state.earnedFees.completedValue, 0);
    pass('Review without a quality score does not prematurely complete work');
    assert.equal((await request('Reviewer', '/notifications/unread-count')).unread, 1);
    const resolvedReview: any = await Notification.findOne({ caseId: f.matter._id, stepKey: 'a', type: 'CASE_MANAGEMENT_REVIEW_REQUESTED' }).lean();
    assert(resolvedReview.resolvedAt);
    assert(resolvedReview.isReadBy.some((id: any) => String(id) === String(users.Reviewer._id)));
    assert(resolvedReview.isOpenedBy.some((id: any) => String(id) === String(users.Reviewer._id)));
    assert.equal((await request('Reviewer', '/notifications?filter=unread')).length, 1);
    pass('Handled review alerts become read/opened, leaving the other action unread');
    await request('Owner', `${f.url}/quality-score`, { qualityScore: 90 }, 'PUT', 403);
    for (const qualityScore of ['', null, true, -1, 101]) await request('Reviewer', `${f.url}/quality-score`, { qualityScore }, 'PUT', 400);
    state = await request('Reviewer', `${f.url}/quality-score`, { qualityScore: 90 }, 'PUT');
    assert.equal(state.steps[0].status, 'Completed');
    assert.equal(state.steps[0].completionBasis, 'review');
    assert(!state.steps[0].approvedAt);
    assert.equal(state.steps[1].status, 'Awaiting Review');
    assert(state.earnedFees.team.find((m: any) => m.name === 'Owner').earnedFee > 0);
    assert(state.earnedFees.team.find((m: any) => m.name === 'Reviewer').earnedFee > 0);
    assert.equal(state.earnedFees.team.find((m: any) => m.role === 'Signer/Approver').earnedFee || 0, 0);
    assert(await Ledger.exists({ caseId: f.matter._id, staffName: 'Owner', earnedFee: { $gt: 0 } }));
    pass('Quality saved after review completes only reviewed work and persists earnings before approval');
    assert.equal((await request('Approver', '/notifications/unread-count')).unread, 1);
    pass('Optional sign-off request remains pending until the approver actually acts');
    const completionAt = state.steps[0].completedAt;
    const ownerFee = state.earnedFees.team.find((m: any) => m.name === 'Owner').earnedFee;
    state = await request('Approver', `${f.url}/approve`, { stepKey: 'a' });
    assert(state.steps[0].approvedAt);
    assert.equal(state.steps[0].completedAt, completionAt);
    assert.equal(state.earnedFees.team.find((m: any) => m.name === 'Owner').earnedFee, ownerFee);
    assert(state.earnedFees.team.find((m: any) => m.role === 'Signer/Approver').earnedFee > 0);
    assert.equal((await request('Approver', '/notifications/unread-count')).unread, 0);
    const approvedAt = state.steps[0].approvedAt;
    state = await request('Approver', `${f.url}/approve`, { stepKey: 'a' });
    assert.equal(state.steps[0].approvedAt, approvedAt);
    pass('Later approval records sign-off, clears its alert and preserves existing completion/earnings');
    state = await request('Reviewer', `${f.url}/request-approval`, { stepKey: 'b' });
    assert.equal(state.steps[1].status, 'Completed');
    assert.equal(state.workflowStatus, 'Completed');
    assert.equal((await Case.findById(f.matter._id))?.status, 'Closed');
    pass('Quality saved before review completes work at review; the workflow can finish without sign-off');
    state = await request('Approver', `${f.url}/return-for-corrections`, { stepKey: 'b', reason: 'Please correct the attachment.' });
    assert.equal(state.steps[1].status, 'In Progress');
    assert(!state.steps[1].completedAt && !state.steps[1].approvedAt);
    assert.equal((await Case.findById(f.matter._id))?.status, 'In Progress');
    const freshMatter = await Case.findById(f.matter._id);
    const freshInstance = await Workflow.findOne({ caseId: f.matter._id });
    await completeStepForCase({ actorName: 'Owner' }, freshMatter, freshInstance, 'b');
    await request('Owner', `${f.url}/request-review`, { stepKey: 'b' });
    assert.equal((await request('Owner', '/notifications?filter=unread')).filter((n: any) => n.type === 'CASE_MANAGEMENT_CHANGES_REQUESTED').length, 0);
    assert.equal((await request('Reviewer', '/notifications?filter=unread')).filter((n: any) => n.caseId === String(f.matter._id) && n.type === 'CASE_MANAGEMENT_REVIEW_REQUESTED').length, 1);
    pass('Returning completed work reopens its case; resubmission clears corrections and raises a fresh review');
    const zero = await fixture(0);
    await request('Owner', `${zero.url}/request-review`, { stepKey: 'a' });
    state = await request('Reviewer', `${zero.url}/request-approval`, { stepKey: 'a' });
    assert.equal(state.steps[0].status, 'Completed');
    assert.equal(state.earnedFees.team.find((m: any) => m.name === 'Owner').earnedFee, 0);
    pass('A genuine zero quality score is valid and completes work with zero earned fees');
    const delegated = await fixture(85);
    await request('Owner', `${delegated.url}/request-review`, { stepKey: 'a' });
    const due = new Date(Date.now() + 86400000 * 7).toISOString().slice(0, 10);
    const delegateTask = await request('Reviewer', '/independent-tasks', { title: 'Delegated review', assignee: 'Delegate', supervisor: 'Reviewer',
      startDate: '2026-12-03', dueDate: due, relatedMatterId: String(delegated.matter._id), caseRole: 'Reviewer', keyActionKeys: ['a'] }, undefined, 201);
    await request('Delegate', `/independent-tasks/${delegateTask._id}/transition`, { status: 'In Progress' });
    const result = await request('Delegate', `/independent-tasks/${delegateTask._id}/case-lifecycle`, {});
    assert.equal(result.status, 'Completed');
    assert(result.caseWork.earnedFee > 0);
    pass('Delegated reviewers complete and earn on the same reviewed-completion rule');
    const signoffTask = await request('Approver', '/independent-tasks', { title: 'Delegated sign-off', assignee: 'Approver', supervisor: 'Reviewer',
      startDate: '2026-12-03', dueDate: due, relatedMatterId: String(delegated.matter._id), caseRole: 'Signer/Approver', keyActionKeys: ['a'] }, undefined, 201);
    await request('Approver', `/independent-tasks/${signoffTask._id}/transition`, { status: 'In Progress' });
    assert.equal((await request('Approver', `/independent-tasks/${signoffTask._id}/case-lifecycle`, {})).status, 'Completed');
    pass('Delegated final approval still works after reviewed completion');
    const legacy = await fixture();
    await Workflow.updateOne({ _id: legacy.instance._id }, { $set: { 'steps.0.status': 'Awaiting Review', 'steps.0.submittedAt': new Date() } });
    const legacyAlert = await Notification.create({ type: 'CASE_MANAGEMENT_REVIEW_REQUESTED', title: 'Legacy review', message: 'Legacy fixture',
      caseId: legacy.matter._id, audienceUserIds: [users.Reviewer._id], dedupeKey: `CASE_REVIEW:${legacy.instance._id}:a:${new Date().toISOString()}` });
    await Notification.create({ type: 'WORKFLOW_NOTIFICATION', title: 'Keep this information', message: 'Unrelated fixture', audienceUserIds: [users.Reviewer._id] });
    await request('Reviewer', `${legacy.url}/request-approval`, { stepKey: 'a' });
    await request('Reviewer', '/notifications/unread-count');
    assert((await Notification.findById(legacyAlert._id))?.resolvedAt);
    assert(!(await Notification.findOne({ title: 'Keep this information' }))?.resolvedAt);
    pass('Legacy alerts resolve by exact action identity; unrelated information remains unread');
    const taskId = new mongoose.Types.ObjectId();
    await Task.collection.insertOne({ _id: taskId, title: 'Synthetic pending task', status: 'In Progress', workflowStage: 'Awaiting Review', approvalStatus: 'Pending' } as any);
    const taskAlert = await Notification.create({ type: 'TASK_APPROVAL_REQUESTED', taskId, title: 'Task needs review', message: 'Fixture', audienceUserIds: [users.Reviewer._id] });
    await request('Reviewer', '/notifications/unread-count');
    assert(!(await Notification.findById(taskAlert._id))?.resolvedAt);
    await Task.collection.updateOne({ _id: taskId }, { $set: { status: 'Completed', workflowStage: 'Completed', approvalStatus: 'Approved' } });
    await request('Reviewer', '/notifications/unread-count');
    assert((await Notification.findById(taskAlert._id))?.resolvedAt);
    pass('Task approval alerts remain pending through submission and clear after the decision');
    const reminder = await Notification.create({ type: 'TASK_DUE_REMINDER', caseId: legacy.matter._id, stepKey: 'a', title: 'Old deadline', message: 'Fixture', audienceUserIds: [users.Owner._id], emailQueueState: 'complete' });
    await request('Owner', '/notifications/unread-count');
    const handledReminder = await Notification.findById(reminder._id);
    assert(handledReminder?.resolvedAt);
    assert.equal(handledReminder.emailQueueState, 'complete');
    assert.equal((await request('Other', '/notifications')).length, 0);
    pass('Finished-work reminders clear without changing email state or another user’s alerts');

    const parallel = await fixture(undefined, 12);
    const stepKeys = parallel.instance.steps.map(step => step.stepKey);
    await Promise.all([
      ...stepKeys.map(stepKey => request('Owner', `${parallel.url}/request-review`, { stepKey })),
      request('Other', `${parallel.url}/request-review`, { stepKey: stepKeys[0] }, undefined, 403),
      request('Reviewer', `/workflows/cases/${parallel.matter._id}`),
    ]);
    let saved = await request('Reviewer', parallel.url);
    assert(saved.steps.every((step: any) => step.status === 'Awaiting Review'));
    let listed = (await request('Approver', '/cases')).find((item: any) => item._id === String(parallel.matter._id));
    assert.deepEqual(listed.workflowPending, { review: 12, approval: 0 });
    const reviewAlerts = await Notification.countDocuments({ caseId: parallel.matter._id, type: 'CASE_MANAGEMENT_REVIEW_REQUESTED' });
    await request('Owner', `${parallel.url}/request-review`, { stepKey: stepKeys[0] });
    assert.equal(await Notification.countDocuments({ caseId: parallel.matter._id, type: 'CASE_MANAGEMENT_REVIEW_REQUESTED' }), reviewAlerts);
    pass('Twelve simultaneous submissions persist after reloading, including concurrent Overview reads; denied actions do not cancel other requests');
    await Promise.all(stepKeys.map(stepKey => request('Reviewer', `${parallel.url}/request-approval`, { stepKey })));
    saved = await request('Reviewer', parallel.url);
    assert(saved.steps.every((step: any) => step.status === 'Awaiting Approval'));
    listed = (await request('Approver', '/cases')).find((item: any) => item._id === String(parallel.matter._id));
    assert.deepEqual(listed.workflowPending, { review: 0, approval: 12 });
    await request('Reviewer', `${parallel.url}/quality-score`, { qualityScore: 90 }, 'PUT');
    listed = (await request('Approver', '/cases')).find((item: any) => item._id === String(parallel.matter._id));
    assert.deepEqual(listed.workflowPending, { review: 0, approval: 12 }, 'Reviewed completion must retain optional pending sign-off');
    pass('Parallel reviews persist and matter queue counts cover every action, including optional final sign-off after quality scoring');
    const approved = await Promise.all(stepKeys.map(stepKey => request('Approver', `${parallel.url}/approve`, { stepKey })));
    saved = await request('Approver', parallel.url);
    assert(saved.steps.every((step: any) => step.status === 'Completed' && step.approvedAt));
    assert.equal(new Set(approved.map(result => result.workflowVersion)).size, 12);
    listed = (await request('Approver', '/cases')).find((item: any) => item._id === String(parallel.matter._id));
    assert.deepEqual(listed.workflowPending, { review: 0, approval: 0 });
    const locks = mongoose.connection.collection<{ _id: string; owner: string; expiresAt: Date }>('workflow_mutation_locks');
    const assertUnlocked = async () => {
      const deadline = Date.now() + 5000;
      while (await locks.countDocuments() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(await locks.countDocuments(), 0);
    };
    await assertUnlocked();
    pass('Twelve simultaneous approvals all survive refresh, produce ordered workflow versions and clear pending queues');

    const remote = await fixture(undefined, 1);
    await locks.insertOne({ _id: String(remote.matter._id), owner: 'other-server', expiresAt: new Date(Date.now() + 60000) });
    let acknowledged = false;
    const waiting = request('Owner', `${remote.url}/request-review`, { stepKey: 'parallel-0' }).then(result => { acknowledged = true; return result; });
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.equal(acknowledged, false, 'A live lease on another server must hold back writes');
    assert.equal((await Workflow.findById(remote.instance._id))!.steps[0]!.status, 'Done');
    await locks.deleteOne({ _id: String(remote.matter._id), owner: 'other-server' });
    assert.equal((await waiting).steps[0].status, 'Awaiting Review');
    await assertUnlocked();
    await locks.insertOne({ _id: String(remote.matter._id), owner: 'stopped-server', expiresAt: new Date(Date.now() - 1000) });
    await request('Reviewer', remote.url);
    await assertUnlocked();
    pass('Live leases protect writes across server instances and expired leases recover without losing actions');
    console.log(`Reviewed completion verification: ${passed} groups passed.`);
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    await mongoose.disconnect();
    await replica.stop();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
