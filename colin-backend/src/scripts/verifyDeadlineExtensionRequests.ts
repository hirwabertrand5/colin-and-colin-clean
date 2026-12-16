/** Real handlers, a disposable replica set and a fake email provider. Never uses production data. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { chromium } from 'playwright';
import workflowRoutes from '../routes/workflows';
import caseRoutes from '../routes/case';
import notificationRoutes from '../routes/notifications';
import User from '../models/userModel';
import Case from '../models/caseModel';
import Template from '../models/workflowTemplateModel';
import Workflow from '../models/workflowInstanceModel';
import Request from '../models/deadlineExtensionRequestModel';
import Notification from '../models/notificationModel';
import Preferences from '../models/notificationPreferencesModel';
import Email from '../models/emailDeliveryModel';
import Audit from '../models/auditLogModel';
import { queueNotificationEmail, processEmailDeliveries } from '../services/emailDeliveryService';
import { DEADLINE_AMENDMENT_ROLES, DEADLINE_EXTENSION_TYPES } from '../utils/deadlineAmendmentPolicy';

async function main() {
  delete process.env.MONGO_URI;
  process.env.JWT_SECRET = 'deadline-extension-disposable-test';
  process.env.NOTIFICATION_EMAIL_ENABLED = 'false';
  delete process.env.NOTIFICATION_EMAIL_ALLOWLIST;
  process.env.RESEND_API_KEY = 're_isolated_deadline_extension_test';
  process.env.EMAIL_FROM = 'Verification <firm@verification.invalid>';
  const binary = path.resolve(__dirname, '../../node_modules/.cache/mongodb-memory-server/test-mongod.exe');
  assert(existsSync(binary), 'Requires the existing local database binary.');
  const database = await MongoMemoryReplSet.create({ binary: { systemBinary: binary, version: '7.0.14' }, replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 120000 }] });
  let server: ReturnType<express.Express['listen']> | undefined;
  const realFetch = globalThis.fetch, emails: any[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input instanceof globalThis.Request ? input.url : input);
    if (url.startsWith('https://api.resend.com/emails')) {
      emails.push({ body: JSON.parse(String(init?.body)), headers: init?.headers });
      return new Response(JSON.stringify({ id: 'synthetic-email-' + emails.length }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    assert(url.startsWith('http://127.0.0.1:'), 'Verification must never contact an external service: ' + url);
    return realFetch(input, init);
  };
  let groups = 0;
  const pass = (message: string) => console.log(`PASS ${++groups}: ${message}`);
  try {
    await mongoose.connect(database.getUri(), { dbName: 'deadline_extension_verification' });
    const users: Record<string, any> = {};
    for (const [name, role] of [['Director', 'managing_director'], ['Manager', 'managing_partner'], ['Assistant', 'executive_assistant'], ['ExecutivePartner', 'executive_managing_partner'], ['Partner', 'partner'], ['Owner', 'associate'], ['Reviewer', 'senior_associate'], ['Other', 'associate']] as const) {
      users[name] = await User.create({ name, role, email: `${name.toLowerCase()}@verification.invalid`, passwordHash: 'synthetic-only' });
      await Preferences.create({ userId: users[name]._id, emailEnabled: false, approvalsEnabled: false, deadlinesEnabled: false });
    }
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const app = express(); app.use(express.json()); app.use('/api/workflows', workflowRoutes); app.use('/api/cases', caseRoutes); app.use('/api/notifications', notificationRoutes);
    const root = path.resolve(__dirname, '../../..');
    app.use(express.static(path.join(root, 'build'))); app.use((_req, res) => res.sendFile(path.join(root, 'build/index.html')));
    server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
    process.env.PUBLIC_CLIENT_URL = origin;
    const token = (name: string) => jwt.sign({ id: String(users[name]._id) }, process.env.JWT_SECRET!);
    const call = async (name: string, url: string, body?: object, expected = 200, method?: string) => {
      const response = await fetch(origin + '/api' + url, { method: method || (body ? 'POST' : 'GET'), headers: { Authorization: 'Bearer ' + token(name), 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const data = await response.json();
      assert.equal(response.status, expected, `${name} ${url}: ${JSON.stringify(data)}`); return data;
    };
    const template = await Template.create({ name: 'Extension workflow', matterType: 'Extension workflow', caseType: 'Transactional Cases', stages: [{ key: 'delivery', title: 'Delivery', order: 1, sla: { max: 3, unit: 'days' } }], steps: ['a', 'b', 'c'].map((key, index) => ({ key, title: `Action ${key}`, stageKey: 'delivery', order: index + 1, percentage: 30, actions: [], outputs: [] })) });
    let sequence = 0;
    const originalDue = new Date(Date.now() + 86400000).toISOString(), proposed = new Date(Date.now() + 3 * 86400000).toISOString();
    const fixture = async () => {
      const matter = await Case.create({ caseNo: `EXT-${++sequence}`, parties: 'Extension Client', caseType: 'Transactional Cases', matterType: template.matterType, status: 'In Progress', assignedTo: 'Owner', caseAssignments: { initiator: 'Owner', reviewer: 'Reviewer', signerApprover: 'Partner' }, budget: '1000000', workflowStartDate: new Date(), workflowTemplateId: template._id });
      const instance = await Workflow.create({ caseId: matter._id, templateId: template._id, currentStepKey: 'a', steps: ['a', 'b', 'c'].map((stepKey, index) => ({ stepKey, title: `Action ${stepKey}`, stageKey: 'delivery', stageOrder: 1, order: index + 1, percentage: 30, status: index ? 'Not Started' : 'In Progress', startAt: new Date(Date.now() - 86400000), dueAt: new Date(originalDue) })) });
      await Case.updateOne({ _id: matter._id }, { $set: { workflowInstanceId: instance._id } });
      return { matter, instance, base: `/workflows/cases/${matter._id}`, action: `/workflows/cases/${matter._id}/steps/a` };
    };
    const body = { reason: 'Awaiting client documents.', newDueAt: proposed, riskConfirmed: true };
    let requestAlertId: any;
    if (!process.argv.includes('--browser-only')) {
    const first = await fixture();
    for (const name of ['Owner', 'Reviewer', 'Partner', 'ExecutivePartner', 'Other']) {
      await call(name, first.action + '/extend-deadline', { newDueAt: proposed }, 403);
      await call(name, first.action + '/amendments/0/revoke', {}, 403);
    }
    for (const name of ['Director', 'Manager', 'Assistant']) {
      const f = await fixture();
      const result = await call(name, f.action + '/extend-deadline', { newDueAt: proposed, mode: 'fixed' });
      assert.equal(result.steps[0].dueAt, proposed); assert.equal(result.steps[1].dueAt, originalDue);
      await call(name, f.action + '/amendments/0/revoke', { reason: 'Verification reversal' });
    }
    await call('Partner', '/cases/' + first.matter._id, { workflowStartDate: '2031-01-01' }, 403, 'PUT');
    await call('Partner', '/cases/' + first.matter._id, { workflowStartDate: null } as any, 403, 'PUT');
    pass('Only the exact three roles amend/revoke directly; matter rescheduling cannot bypass the restriction');
    await call('Other', first.action + '/deadline-requests', body, 403);
    await call('Owner', first.action + '/deadline-requests', { ...body, riskConfirmed: false }, 400);
    await call('Owner', first.action + '/deadline-requests', { ...body, reason: '' }, 400);
    await call('Owner', first.action + '/deadline-requests', { ...body, newDueAt: 'bad-date' }, 400);
    await call('Owner', first.action + '/deadline-requests', { ...body, newDueAt: originalDue }, 400);
    const requested = await call('Owner', first.action + '/deadline-requests', { ...body, matterName: 'Forged', requesterId: users.Other._id } as any, 201);
    assert.equal(requested.matterName, 'Extension Client'); assert.equal(requested.stepTitle, 'Action a'); assert.equal(requested.requesterId, String(users.Owner._id));
    await call('Owner', first.action + '/deadline-requests', body);
    await call('Owner', first.action + '/deadline-requests', { ...body, reason: 'Different proposal' }, 409);
    assert.equal(await Request.countDocuments({ caseId: first.matter._id }), 1);
    const retryCase = await fixture();
    const duplicateResponses = await Promise.all([1, 2].map(() => fetch(origin + '/api' + retryCase.action + '/deadline-requests', { method: 'POST', headers: { Authorization: 'Bearer ' + token('Owner'), 'Content-Type': 'application/json' }, body: JSON.stringify(body) })));
    assert.deepEqual(duplicateResponses.map(response => response.status).sort(), [200, 201]);
    assert.equal(await Request.countDocuments({ caseId: retryCase.matter._id }), 1);
    assert.equal((await Workflow.findById(first.instance._id))!.steps[0]!.dueAt!.toISOString(), originalDue);
    const alert: any = await Notification.findOne({ dedupeKey: `DEADLINE_EXTENSION_REQUESTED:${requested._id}` }).lean();
    requestAlertId = alert._id;
    assert.deepEqual(alert.audienceUserIds.map(String).sort(), ['Director', 'Manager', 'Assistant'].map(name => String(users[name]._id)).sort());
    for (const name of ['Director', 'Manager', 'Assistant']) assert((await call(name, '/notifications?filter=DEADLINE_EXTENSION_REQUESTED')).some((item: any) => item._id === String(alert._id)));
    for (const name of ['Owner', 'Partner', 'ExecutivePartner', 'Other']) assert(!(await call(name, '/notifications')).some((item: any) => item._id === String(alert._id)));
    pass('Requests auto-fill trusted matter/action data, validate the proposal, prevent duplicates and notify only authorized approvers');
    const decisionUrl = first.action + '/deadline-requests/' + requested._id + '/decision';
    await call('Partner', decisionUrl, { decision: 'grant', riskConfirmed: true }, 403);
    await call('Assistant', decisionUrl, { decision: 'grant' }, 400);
    await call('Assistant', decisionUrl, { decision: 'grant', riskConfirmed: true });
    const granted = await call('Assistant', decisionUrl, { decision: 'grant', riskConfirmed: true });
    assert.equal(granted.request.status, 'approved');
    assert.equal((await Workflow.findById(first.instance._id))!.steps[0]!.dueAt!.toISOString(), originalDue);
    const grantAlert: any = await Notification.findOne({ dedupeKey: `DEADLINE_EXTENSION_APPROVED:${requested._id}` }).lean();
    assert.deepEqual(grantAlert.audienceUserIds.map(String), [String(users.Owner._id)]);
    assert((await Notification.findById(alert._id))!.resolvedAt);
    const applyUrl = first.action + '/deadline-requests/' + requested._id + '/apply';
    await call('Reviewer', applyUrl, {}, 403);
    await call('Owner', first.base + '/steps/b/deadline-requests/' + requested._id + '/apply', {}, 404);
    await call('Owner', first.action + '/extend-deadline', { newDueAt: proposed }, 403);
    const applied = await call('Owner', applyUrl, { newDueAt: '2099-01-01', mode: 'standard', stepKey: 'b' });
    assert.equal(applied.request.status, 'applied'); assert.equal(applied.workflow.steps[0].dueAt, proposed);
    assert.equal(applied.workflow.steps[1].dueAt, originalDue);
    assert.equal(applied.workflow.steps[0].extensionHistory[0].mode, 'fixed');
    await call('Owner', applyUrl, {});
    assert.equal((await Workflow.findById(first.instance._id))!.steps[0]!.extensionHistory!.length, 1);
    pass('Grant approval leaves the date unchanged until the requester applies the exact proposal once; other people, actions and dates are blocked');
    const second = await fixture();
    const toApply = await call('Owner', second.action + '/deadline-requests', body, 201);
    const done = await call('Manager', `${second.action}/deadline-requests/${toApply._id}/decision`, { decision: 'apply', riskConfirmed: true });
    assert.equal(done.workflow.steps[0].dueAt, proposed); assert.equal(done.workflow.steps[1].dueAt, originalDue);
    const third = await fixture();
    const toReject = await call('Owner', third.action + '/deadline-requests', body, 201);
    await call('Director', `${third.action}/deadline-requests/${toReject._id}/decision`, { decision: 'reject' }, 400);
    const rejected = await call('Director', `${third.action}/deadline-requests/${toReject._id}/decision`, { decision: 'reject', reason: 'The existing deadline must be met.' });
    assert.equal(rejected.request.status, 'rejected'); assert.equal(rejected.workflow.steps[0].dueAt, originalDue);
    assert(await Notification.exists({ type: 'DEADLINE_EXTENSION_REJECTED', audienceUserIds: users.Owner._id }));
    pass('Managers can approve and apply immediately or reject with an explanation; requesters receive the decision');
    const staleCase = await fixture();
    const old = await call('Owner', staleCase.action + '/deadline-requests', body, 201);
    await call('Assistant', staleCase.action + '/extend-deadline', { newDueAt: new Date(Date.now() + 2 * 86400000).toISOString(), mode: 'fixed' });
    await call('Director', `${staleCase.action}/deadline-requests/${old._id}/decision`, { decision: 'apply', riskConfirmed: true }, 409);
    assert((await call('Owner', staleCase.base + '/deadline-requests'))[0].isStale);
    const fresh = await call('Owner', staleCase.action + '/deadline-requests', body, 201);
    assert.equal((await Request.findById(old._id))!.status, 'superseded'); assert.notEqual(fresh._id, old._id);
    await Workflow.updateOne({ _id: staleCase.instance._id }, { $set: { 'steps.0.status': 'Completed' } });
    await call('Director', `${staleCase.action}/deadline-requests/${fresh._id}/decision`, { decision: 'grant', riskConfirmed: true }, 409);
    pass('Stale proposals and completed actions cannot be approved; a changed deadline requires a fresh request');
    const concurrent = await fixture();
    const copies = await Promise.all([call('Owner', concurrent.action + '/deadline-requests', body, 201), call('Reviewer', concurrent.action + '/deadline-requests', body, 201)]);
    await call('Assistant', `${concurrent.action}/deadline-requests/${copies[0]._id}/decision`, { decision: 'apply', riskConfirmed: true });
    await call('Manager', `${concurrent.action}/deadline-requests/${copies[1]._id}/decision`, { decision: 'apply', riskConfirmed: true }, 409);
    pass('Concurrent requests cannot overwrite an already applied deadline');
    const rollback = await fixture();
    const rollbackRequest = await call('Owner', rollback.action + '/deadline-requests', body, 201);
    const originalInsert = Notification.collection.insertOne;
    (Notification.collection as any).insertOne = async () => { throw new Error('Synthetic outbox failure'); };
    try { await call('Director', `${rollback.action}/deadline-requests/${rollbackRequest._id}/decision`, { decision: 'apply', riskConfirmed: true }, 500); }
    finally { Notification.collection.insertOne = originalInsert; }
    assert.equal((await Request.findById(rollbackRequest._id))!.status, 'pending');
    assert.equal((await Workflow.findById(rollback.instance._id))!.steps[0]!.dueAt!.toISOString(), originalDue);
    pass('A failed notification write rolls back both the decision and deadline change');
    }

    if (process.argv.includes('--ui') || process.argv.includes('--browser-only')) {
      const browser = await chromium.launch({ channel: 'msedge', headless: true });
      const pages: any[] = [];
      const output = path.join(root, 'node_modules/.cache/deadline-extension-requests'); mkdirSync(output, { recursive: true });
      try {
        const ui = await fixture();
        const errors: string[] = [];
        const pageFor = async (name: string, width = 1440) => {
          const page = await browser.newPage({ viewport: { width, height: 1000 }, timezoneId: 'Africa/Kigali', reducedMotion: 'reduce' }); pages.push(page);
          page.on('pageerror', error => errors.push(error.message));
          await page.addInitScript(({ user, token }) => { localStorage.setItem('user', JSON.stringify(user)); localStorage.setItem('token', token); }, { user: { id: String(users[name]._id), name, email: users[name].email, role: users[name].role }, token: token(name) });
          await page.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (!url.pathname.includes('/api/')) return url.origin === origin ? route.continue() : route.abort();
            const endpoint = url.pathname.slice(url.pathname.indexOf('/api/') + 4);
            if (endpoint.startsWith('/workflows/') || endpoint.startsWith('/cases/') || endpoint.startsWith('/notifications')) {
              const response = await fetch(origin + '/api' + endpoint + url.search, { method: route.request().method(), headers: { Authorization: 'Bearer ' + token(name), 'Content-Type': 'application/json' }, ...(route.request().postData() ? { body: route.request().postData()! } : {}) });
              return route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() });
            }
            return route.fulfill({ json: endpoint.includes('expenses/batch') ? {} : endpoint.includes('dashboard/staff-summary') ? { user: users[name].toObject(), rows: [], period: { isAllTime: true, label: 'All time' } } : [] });
          });
          return page;
        };
        const owner = await pageFor('Owner');
        await owner.goto(origin + '/cases/' + ui.matter._id + '?tab=overview');
        const buttons = owner.getByRole('button', { name: 'Request extension', exact: true });
        await buttons.first().waitFor(); assert.equal(await owner.getByRole('button', { name: 'Amend', exact: true }).count(), 0);
        await buttons.first().click();
        const form = owner.getByRole('dialog', { name: 'Request for extension of time', exact: true });
        await form.getByText('Extension Client', { exact: false }).waitFor();
        assert(await form.getByText('Action a', { exact: true }).isVisible());
        assert.equal(await form.locator('input,textarea').count(), 3);
        await form.getByLabel('Reason', { exact: true }).fill(body.reason);
        // Use a fixed future local timestamp to avoid host-timezone assumptions.
        await form.getByLabel('Timeline', { exact: false }).fill('2030-12-20T16:00');
        assert(await form.getByRole('button', { name: 'Confirm and send request' }).isDisabled());
        await form.getByRole('checkbox').check();
        await owner.screenshot({ path: path.join(output, 'request-desktop.png') });
        await form.getByRole('button', { name: 'Confirm and send request' }).click();
        await form.waitFor({ state: 'hidden' });
        const uiRequest: any = await Request.findOne({ caseId: ui.matter._id }).lean(); assert(uiRequest);
        const manager = await pageFor('Assistant');
        await manager.goto(origin + '/notifications');
        const openAlert = async (page: any, title: string) => {
          const card = page.locator('.notification-item').filter({ has: page.getByText(title, { exact: true }) }).filter({ hasText: ui.matter.caseNo });
          await card.getByRole('button', { name: /Open/ }).click();
        };
        await openAlert(manager, 'Extension requested: Action a');
        const review = manager.getByRole('dialog', { name: 'Request for extension of time', exact: true }); await review.waitFor();
        assert(await review.getByText(body.reason, { exact: true }).isVisible());
        await review.getByRole('checkbox').check();
        await manager.screenshot({ path: path.join(output, 'approval-desktop.png') });
        await review.getByRole('button', { name: 'Approve — allow requester', exact: true }).click(); await review.waitFor({ state: 'hidden' });
        await owner.goto(origin + '/notifications');
        await openAlert(owner, 'Extension approved: Action a');
        const approved = owner.getByRole('dialog', { name: 'Request for extension of time', exact: true }); await approved.waitFor();
        await approved.getByRole('button', { name: 'Apply approved extension', exact: true }).click(); await approved.waitFor({ state: 'hidden' });
        let saved: any = await Workflow.findById(ui.instance._id).lean(); assert.equal(saved.steps[0].dueAt.toISOString(), '2030-12-20T14:00:00.000Z'); assert.equal(saved.steps[1].dueAt.toISOString(), originalDue);
        await owner.reload();
        await owner.getByRole('button', { name: 'Request extension', exact: true }).first().waitFor();
        saved = await Request.findById(uiRequest._id).lean(); assert.equal(saved.status, 'applied');
        await owner.setViewportSize({ width: 390, height: 844 });
        await owner.getByRole('button', { name: 'Request extension', exact: true }).last().click();
        const mobile = owner.getByRole('dialog', { name: 'Request for extension of time', exact: true }); await mobile.waitFor();
        assert(await mobile.evaluate(element => element.scrollWidth <= element.clientWidth + 2));
        await owner.screenshot({ path: path.join(output, 'request-mobile.png') });
        await owner.keyboard.press('Escape'); await mobile.waitFor({ state: 'hidden' });
        await owner.setViewportSize({ width: 1440, height: 1000 });
        for (const [action, decision] of [['b', 'apply'], ['c', 'reject']] as const) {
          await owner.getByRole('button', { name: 'Request extension', exact: true }).nth(action === 'b' ? 1 : 2).click();
          const nextForm = owner.getByRole('dialog', { name: 'Request for extension of time', exact: true });
          await nextForm.getByLabel('Reason', { exact: true }).fill(`Extension for action ${action}.`);
          await nextForm.getByLabel('Timeline', { exact: false }).fill('2030-12-20T16:00');
          await nextForm.getByRole('checkbox').check();
          await nextForm.getByRole('button', { name: 'Confirm and send request' }).click(); await nextForm.waitFor({ state: 'hidden' });
          await manager.goto(origin + '/notifications'); await openAlert(manager, `Extension requested: Action ${action}`);
          const decisionForm = manager.getByRole('dialog', { name: 'Request for extension of time', exact: true });
          if (decision === 'apply') {
            await decisionForm.getByRole('checkbox').check();
            await decisionForm.getByRole('button', { name: 'Approve and apply now', exact: true }).click();
          } else {
            await decisionForm.getByLabel('Decision note', { exact: false }).fill('The original deadline must be met.');
            await decisionForm.getByRole('button', { name: 'Reject request', exact: true }).click();
          }
          await decisionForm.waitFor({ state: 'hidden' });
          await owner.goto(origin + '/notifications'); await openAlert(owner, `Extension ${decision === 'apply' ? 'applied' : 'rejected'}: Action ${action}`);
          const resultForm = owner.getByRole('dialog', { name: 'Request for extension of time', exact: true }); await resultForm.waitFor();
          assert.equal(await resultForm.getByRole('button', { name: 'Apply approved extension', exact: true }).count(), 0);
          if (decision === 'reject') assert(await resultForm.getByText('The original deadline must be met.', { exact: false }).isVisible());
          await owner.keyboard.press('Escape'); await resultForm.waitFor({ state: 'hidden' });
          saved = await Workflow.findById(ui.instance._id).lean();
          assert.equal(saved.steps[action === 'b' ? 1 : 2].dueAt.toISOString(), decision === 'apply' ? '2030-12-20T14:00:00.000Z' : originalDue);
        }
        assert.deepEqual(errors, []);
        pass('Real browser: automatic fields, approval and immediate apply, one-use grant and apply, rejection, notification links, reload persistence, mobile modal and no page errors');
      } catch (error) {
        for (const [index, page] of pages.entries()) await page.screenshot({ path: path.join(output, `failure-${index}.png`), fullPage: true }).catch(() => {});
        throw error;
      } finally { await browser.close(); }
    }
    for (const notification of await Notification.find({ type: { $in: DEADLINE_EXTENSION_TYPES } }).lean()) { await queueNotificationEmail(notification); await queueNotificationEmail(notification); }
    await processEmailDeliveries(new Date(Date.now() + 1000), 200);
    const sampleAlert = requestAlertId || (await Notification.findOne({ type: 'DEADLINE_EXTENSION_REQUESTED' }).lean())!._id;
    const requestMail = await Email.find({ notificationId: sampleAlert }).lean();
    assert.equal(requestMail.length, DEADLINE_AMENDMENT_ROLES.length); assert(requestMail.every(mail => mail.status === 'sent'));
    assert.deepEqual(requestMail.map(mail => mail.to).sort(), ['assistant', 'director', 'manager'].map(name => `${name}@verification.invalid`).sort());
    for (const type of ['DEADLINE_EXTENSION_APPROVED', 'DEADLINE_EXTENSION_REJECTED', 'DEADLINE_EXTENSION_APPLIED']) {
      const notifications = await Notification.find({ type }).lean(); assert(notifications.length);
      for (const notification of notifications) { const deliveries = await Email.find({ notificationId: notification._id }).lean(); assert.equal(deliveries.length, 1); assert.equal(deliveries[0]!.status, 'sent'); assert.equal(deliveries[0]!.to, 'owner@verification.invalid'); }
    }
    assert(emails.length > 0); assert(await Audit.exists({ action: 'DEADLINE_EXTENSION_APPLIED' }));
    pass('Real email worker sends requests to exactly the three approvers and decisions to the requester, even with optional alert preferences off; queue retries are deduplicated');
    console.log(`All ${groups} deadline extension groups passed${process.argv.includes('--ui') || process.argv.includes('--browser-only') ? ', including the real browser flow' : ''}.`);
  } finally {
    globalThis.fetch = realFetch;
    if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())); }
    await mongoose.disconnect(); await database.stop();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
