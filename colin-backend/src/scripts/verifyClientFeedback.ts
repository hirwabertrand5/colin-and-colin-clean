/** Actual API + optional browser checks on a disposable database. No production database is opened. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import feedbackRoutes from '../routes/clientExperience';
import User from '../models/userModel';
import Case from '../models/caseModel';
import FeedbackRequest from '../models/clientExperience/feedbackRequestModel';
import FeedbackResponse from '../models/clientExperience/feedbackResponseModel';
import RedFlag from '../models/clientExperience/redFlagModel';
import Complaint from '../models/clientExperience/complaintModel';
import Notification from '../models/notificationModel';
import EmailDelivery from '../models/emailDeliveryModel';
import { ClientIntakeSettings } from '../models/digitalIntakeModel';
import { processEmailDeliveries } from '../services/emailDeliveryService';
import { runClientFeedbackReminders } from '../jobs/clientFeedbackReminders';
import { brandedEmail, emailParagraph } from '../services/emailBranding';
import { sendEmailResend } from '../services/emailResendService';

async function main() {
  process.env.JWT_SECRET = 'disposable-client-feedback-verification';
  process.env.PUBLIC_CLIENT_URL = 'https://feedback.test.invalid';
  process.env.NOTIFICATION_EMAIL_ENABLED = 'false';
  delete process.env.RESEND_API_KEY; delete process.env.EMAIL_FROM; delete process.env.EMAIL_REPLY_TO;
  const binary = path.resolve(__dirname, '../../node_modules/.cache/mongodb-memory-server/test-mongod.exe');
  console.log('Starting disposable client experience database…');
  const replica = await MongoMemoryReplSet.create({ binary: { version: '7.0.14', ...(existsSync(binary) ? { systemBinary: binary } : {}) }, instanceOpts: [{ launchTimeout: 120000 }], replSet: { count: 1, storageEngine: 'wiredTiger' } });
  let server: ReturnType<express.Express['listen']> | undefined;
  const originalFetch = globalThis.fetch;
  let providerFails = false;
  const sent: Array<{ to: string[]; subject: string; html: string }> = [];
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    if (String(input).startsWith('https://api.resend.com/')) {
      if (providerFails) return new Response(JSON.stringify({ name: 'validation_error', message: 'Invalid recipient address' }), { status: 422, headers: { 'content-type': 'application/json' } });
      sent.push(JSON.parse(String(init?.body || '{}')));
      return new Response(JSON.stringify({ id: `feedback-fixture-${sent.length}` }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  }) as typeof fetch;
  try {
    await mongoose.connect(replica.getUri(), { dbName: 'client_feedback_verification' });
    const manager = await User.create({ name: 'Experience Coordinator', email: 'coordinator@test.invalid', role: 'executive_assistant', passwordHash: 'fixture' });
    const owner = await User.create({ name: 'Responsible Associate', email: 'owner@test.invalid', role: 'associate', passwordHash: 'fixture' });
    const other = await User.create({ name: 'Other Associate', email: 'other@test.invalid', role: 'associate', passwordHash: 'fixture' });
    const intern = await User.create({ name: 'Intern', email: 'intern@test.invalid', role: 'intern', passwordHash: 'fixture' });
    const inactive = await User.create({ name: 'Inactive Reviewer', email: 'inactive@test.invalid', role: 'associate', isActive: false, passwordHash: 'fixture' });
    const matter = await Case.create({ caseNo: 'CC-TEST-1', clientContacts: [{ name: 'Feedback Test Client', email: 'hirwabertrand10@gmail.com', isPrimary: true }], parties: 'Synthetic parties', caseType: 'Transactional Cases', assignedTo: owner.email, status: 'Active' });
    await ClientIntakeSettings.create({ key: 'portal', notificationEmail: 'intake@test.invalid' });
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const app = express(); app.use(express.json({ limit: '2mb' })); app.use('/api/client-experience', feedbackRoutes);
    app.use(express.static(path.resolve(__dirname, '../../../build'))); app.use((_req, res) => res.sendFile(path.resolve(__dirname, '../../../build/index.html')));
    server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const bearer = (actor: any) => jwt.sign({ id: String(actor._id) }, process.env.JWT_SECRET!);
    const req = async (route: string, body?: any, actor: any = manager, method?: string, token?: string) => {
      const response = await fetch(`${base}/api/client-experience${route}`, { method: method || (body !== undefined ? 'POST' : 'GET'), headers: { ...(actor ? { Authorization: `Bearer ${bearer(actor)}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { 'X-Feedback-Token': token } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, data: await response.json() };
    };
    const ok = async (...args: Parameters<typeof req>) => { const result = await req(...args); assert(result.status < 300, `${args[0]} returned ${result.status}: ${JSON.stringify(result.data)}`); return result.data; };
    const make = (extra: any = {}, actor: any = manager) => ok('/links', { clientName: 'Feedback Test Client', clientEmail: 'hirwabertrand10@gmail.com', feedbackType: 'GENERAL_FEEDBACK', reviewerId: String(owner._id), matterId: String(matter._id), expiryDays: 14, ...extra }, actor);
    const pub = (route: string, token: string, body: any = {}, method = 'POST') => req(`/public${route}`, body, null, method, token);
    const complete = (generated: any, answers: any = {}) => pub('/submit', generated.token, { version: 'client-experience-v1', acknowledged: true, answers: { overallRating: 5, wouldRecommend: true, wouldInstructAgain: true, comments: 'A thoughtful and professional experience.', ...answers } });
    let checks = 0;
    const pass = (label: string) => console.log(`PASS ${++checks}: ${label}`);

    assert.equal((await req('/workspace', undefined, null)).status, 401);
    assert.equal((await req('/workspace', undefined, intern)).status, 403);
    assert.equal((await req('/configuration', { notificationEmail: 'x@test.invalid', defaultExpiryDays: 7, lowRatingThreshold: 2 }, owner, 'PUT')).status, 403);
    assert.equal((await ok('/configuration')).settings.notificationEmail, 'hirwabertrand10@gmail.com');
    assert.equal((await ClientIntakeSettings.findOne({ key: 'portal' }))!.notificationEmail, 'intake@test.invalid');
    for (const expiryDays of [0, 31, 1.5]) assert.equal((await req('/links', { clientName: 'Fixture', feedbackType: 'GENERAL_FEEDBACK', expiryDays })).status, 400);
    assert.equal((await req('/links', { clientName: 'Fixture', feedbackType: 'GENERAL_FEEDBACK', reviewerId: String(inactive._id) })).status, 400);
    assert.equal((await req('/links', { clientName: 'Fixture', feedbackType: 'GENERAL_FEEDBACK', matterId: String(matter._id) }, other)).status, 404);
    pass('Authenticated roles, scoped matters, active reviewers, valid expiry and feature-only receiving email');

    const first = await make();
    assert.match(first.token, /^[A-Za-z0-9_-]{43}$/);
    assert(!JSON.stringify(await ok('/links')).includes(first.token));
    assert(!JSON.stringify(await ok('/links')).includes('tokenHash'));
    assert.equal((await ok('/links', undefined, other)).length, 0);
    const publicForm = await pub('/form', first.token); assert.equal(publicForm.status, 200);
    assert.equal(publicForm.data.clientName, 'Feedback Test Client'); assert(!JSON.stringify(publicForm.data).includes(owner.email));
    const draft = await pub('/draft', first.token, { revision: 0, answers: { overallRating: 4, wouldRecommend: false, comments: 'Saved draft.' } }, 'PUT');
    assert.equal(draft.status, 200); assert.equal(draft.data.revision, 1);
    assert.equal((await pub('/draft', first.token, { revision: 0, answers: { comments: 'Stale tab' } }, 'PUT')).status, 409);
    assert.equal((await pub('/form', first.token)).data.draft.wouldRecommend, false);
    assert.equal((await ok('/links'))[0].linkStatus, 'In progress');
    assert(!JSON.stringify(await ok('/links')).includes('Saved draft.'));
    pass('Private public form, token redaction, draft resume and stale-tab protection');

    let delivery = await ok(`/links/${first.link._id}/send`, { token: first.token });
    assert.equal(delivery.sent, false); assert.equal(delivery.link.emailStatus, 'Failed');
    process.env.RESEND_API_KEY = 're_synthetic_client_feedback'; process.env.EMAIL_FROM = 'Colin & Colin <experience@test.invalid>';
    delivery = await ok(`/links/${first.link._id}/send`, { token: first.token, subject: 'Feedback invitation test', message: 'Please share your experience.' });
    assert.equal(delivery.sent, true); assert.equal(delivery.link.emailStatus, 'Sent');
    assert(sent.at(-1)!.html.includes(first.url));
    providerFails = true; assert.equal((await ok(`/links/${first.link._id}/send`, { token: first.token })).sent, false); providerFails = false;
    pass('Invitation email composition, configuration errors, delivery failures and successful retry');

    for (const invalid of [{ overallRating: 0 }, { overallRating: 6 }, { wouldRecommend: 'yes' }, { comments: 'a'.repeat(5001) }]) assert.equal((await complete(first, invalid)).status, 400);
    assert.equal((await pub('/submit', first.token, { acknowledged: false, version: 'client-experience-v1', answers: {} })).status, 400);
    assert.equal((await pub('/submit', first.token, { acknowledged: true, version: 'old', answers: {} })).status, 409);
    assert.equal((await complete(first, { overallRating: 2, wouldRecommend: false, wouldInstructAgain: false })).status, 200);
    assert.equal((await complete(first)).status, 200);
    assert.equal(await FeedbackResponse.countDocuments({ feedbackRequestId: first.link._id }), 1);
    assert.equal(await Notification.countDocuments({ dedupeKey: `feedback:received:${first.link._id}` }), 1);
    assert.equal(await EmailDelivery.countDocuments({ feedbackRequestId: first.link._id }), 2);
    const publicSubmitted = (await pub('/form', first.token)).data;
    assert.equal(publicSubmitted.submitted, true); assert(!JSON.stringify(publicSubmitted).includes('wouldRecommend'));
    assert.equal((await pub('/draft', first.token, { revision: 1, answers: {} }, 'PUT')).status, 409);
    assert.equal((await req(`/links/${first.link._id}/regenerate`, {})).status, 409);
    assert.equal((await req(`/links/${first.link._id}/send`, { token: first.token })).status, 409);
    assert.equal(await RedFlag.countDocuments({ feedbackRequestId: first.link._id }), 1);
    pass('Validation, real negative answers, one-time submission, red flags and atomic notification/email outbox');

    const beforeMail = sent.length;
    await processEmailDeliveries(new Date(Date.now() + 1000), 50);
    assert.equal(sent.length, beforeMail + 2);
    assert.equal(await EmailDelivery.countDocuments({ feedbackRequestId: first.link._id, status: 'sent' }), 2);
    assert(sent.slice(beforeMail).every(mail => mail.to.length === 1 && mail.to[0] === 'hirwabertrand10@gmail.com'));
    assert(sent.slice(beforeMail).some(mail => mail.html.includes('Would recommend: No') && mail.html.includes('Overall rating: 2 / 5')));
    pass('Worker sends the receiving summary and client receipt even when general notification email rollout is disabled');

    const response: any = await FeedbackResponse.findOne({ feedbackRequestId: first.link._id }).lean();
    const review = { revision: response.revision, reviewStatus: 'Follow-up', reviewNotes: 'Call the client and clarify the concern.', recordComplaint: true, followUp: { assignedTo: String(other._id), dueDate: '2026-12-25', status: 'In progress', resolution: '' } };
    assert.equal((await req(`/responses/${response._id}/review`, review, other, 'PUT')).status, 404);
    const reviewed = await ok(`/responses/${response._id}/review`, review, owner, 'PUT');
    assert.equal(reviewed.followUp.assignedTo, String(other._id)); assert.equal(await Complaint.countDocuments({ _id: reviewed.complaintId }), 1);
    assert.equal((await ok('/workspace', undefined, other)).responses.length, 1);
    assert.equal((await req(`/responses/${response._id}/review`, review, owner, 'PUT')).status, 409);
    await runClientFeedbackReminders(new Date('2026-12-26T09:00:00Z'));
    const reminders = await Notification.countDocuments({ dedupeKey: { $regex: `^feedback:due:${response._id}:` } });
    await runClientFeedbackReminders(new Date('2026-12-26T09:00:00Z'));
    assert.equal(await Notification.countDocuments({ dedupeKey: { $regex: `^feedback:due:${response._id}:` } }), reminders); assert(reminders > 0);
    assert.equal((await req(`/responses/${response._id}/review`, { ...review, revision: reviewed.revision, reviewStatus: 'Resolved' }, other, 'PUT')).status, 400);
    const resolved = await ok(`/responses/${response._id}/review`, { ...review, revision: reviewed.revision, reviewStatus: 'Resolved', followUp: { ...review.followUp, status: 'Resolved', resolution: 'Client contacted; concern addressed and confirmed.' } }, other, 'PUT');
    assert.equal(resolved.reviewStatus, 'Resolved'); assert.equal((await RedFlag.findOne({ feedbackRequestId: first.link._id }))!.status, 'Resolved');
    assert.equal((await Complaint.findById(reviewed.complaintId))!.status, 'Resolved');
    pass('Assigned follow-up access, complaint register, stale review protection, deduplicated due reminders and required resolution');

    const rotate = await make({ clientEmail: '' });
    const replacement = await ok(`/links/${rotate.link._id}/regenerate`, {}); assert.notEqual(replacement.token, rotate.token);
    assert.equal((await pub('/form', rotate.token)).status, 404);
    assert.equal((await pub('/form', replacement.token)).status, 200);
    await ok(`/links/${rotate.link._id}/revoke`, {}); assert.equal((await pub('/form', replacement.token)).status, 404);
    const expired = await make(); await FeedbackRequest.updateOne({ _id: expired.link._id }, { $set: { expiresAt: new Date(0) } });
    assert.equal((await pub('/form', expired.token)).status, 410);
    const lost = await make({ feedbackType: 'LOST_PROSPECT_FEEDBACK' });
    assert.equal((await pub('/submit', lost.token, { version: 'client-experience-v1', acknowledged: true, answers: { primaryReasonCategory: 'Commercial', primaryReasonDetail: 'Fees or budget considerations', comments: 'A budget decision.' } })).status, 200);
    const positive = await make(); assert.equal((await complete(positive)).status, 200);
    const workspace = await ok('/workspace'); assert.equal(workspace.metrics.averageRating, 3.5); assert.equal(workspace.metrics.recommendationRate, 50); assert.equal(workspace.metrics.openFollowUps, 0);
    assert.equal((await ok(`/workspace?matterId=${matter._id}`)).links.length, workspace.links.length);
    pass('Replacement/revoked/expired links, separate lost-prospect questionnaire and analytics based on actual ratings');

    if (process.argv.includes('--ui')) {
      const { chromium } = await import('playwright');
      const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-background-networking'] });
      try {
        const errors: string[] = [];
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
        const setupRoutes = async (ctx: any) => {
          await ctx.route('**/*', async (route: any) => {
            const request = route.request(), url = new URL(request.url());
            if (url.pathname.includes('/api/client-experience/')) return route.fulfill({ response: await route.fetch({ url: `${base}${url.pathname}${url.search}` }) });
            if (url.pathname.includes('/api/')) return route.fulfill({ json: url.pathname.endsWith('/notifications/unread-count') ? { unread: 0 } : [] });
            if (request.url().startsWith(base)) return route.continue();
            return route.abort();
          });
        };
        await setupRoutes(context);
        await context.addInitScript(({ token, actor }: any) => { localStorage.setItem('token', token); localStorage.setItem('user', JSON.stringify(actor)); }, { token: bearer(manager), actor: { id: String(manager._id), role: manager.role, name: manager.name, email: manager.email } });
        const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
        await page.goto(`${base}/client-experience?tab=links`);
        await page.getByRole('button', { name: 'Generate Feedback Link', exact: true }).first().click();
        const dialog = page.getByRole('dialog'); await dialog.getByLabel('Client or organization').fill('Browser Feedback Client');
        await dialog.getByLabel('Client email').fill('hirwabertrand10@gmail.com');
        await dialog.getByRole('button', { name: 'Generate secure link', exact: true }).click();
        await dialog.getByRole('heading', { name: 'Your feedback invitation is ready' }).waitFor();
        const publicUrl = await dialog.locator('#cx-generated-url').inputValue(); const uiToken = publicUrl.split('/').at(-1)!;
        await dialog.getByLabel('Subject', { exact: true }).fill('Browser test invitation');
        await dialog.getByRole('button', { name: 'Send via email', exact: true }).click();
        await dialog.getByRole('button', { name: 'Send reminder', exact: true }).waitFor();
        await dialog.getByRole('button', { name: 'Done', exact: true }).click();
        await page.screenshot({ path: path.join(os.tmpdir(), 'client-experience-workspace.png'), fullPage: true });
        const clientContext = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' }); await setupRoutes(clientContext);
        const client = await clientContext.newPage(); client.on('pageerror', error => errors.push(error.message));
        await client.goto(`${base}/feedback/form/${uiToken}`);
        await client.getByRole('heading', { name: 'How was your experience?', exact: true }).waitFor();
        await client.locator('.cx-ratings label').nth(1).click();
        await client.locator('input[name="wouldRecommend"]').nth(1).check();
        await client.locator('input[name="wouldInstructAgain"]').nth(0).check();
        await client.getByLabel('Is there anything we could have done better?').fill('Please provide more frequent updates.');
        await client.getByRole('status').filter({ hasText: 'Progress saved' }).waitFor();
        await client.screenshot({ path: path.join(os.tmpdir(), 'client-experience-mobile-form.png'), fullPage: true });
        assert(await client.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        await client.reload();
        await client.getByRole('heading', { name: 'How was your experience?', exact: true }).waitFor();
        assert.equal(await client.locator('input[name="wouldRecommend"]').nth(1).isChecked(), true);
        await client.getByRole('checkbox').check();
        await client.getByRole('button', { name: 'Submit feedback', exact: true }).click();
        await client.getByRole('heading', { name: 'Thank you for sharing.', exact: true }).waitFor();
        await client.reload(); await client.getByRole('heading', { name: 'Thank you for sharing.', exact: true }).waitFor();
        await page.getByRole('button', { name: 'Refresh client experience', exact: true }).click();
        await page.locator('.cx-tabs').getByRole('button', { name: /^Responses/ }).click();
        await page.getByRole('button', { name: 'Browser Feedback Client', exact: true }).click();
        await dialog.getByRole('heading', { name: 'Browser Feedback Client', exact: true }).waitFor();
        assert.equal(await dialog.locator('dd').first().textContent(), 'No');
        await dialog.getByLabel('Review notes').fill('Contact client about update frequency.');
        await dialog.getByLabel('Action owner').selectOption(String(owner._id));
        await dialog.getByRole('button', { name: 'Save review', exact: true }).click();
        await dialog.getByRole('button', { name: 'Save review', exact: true }).waitFor({ state: 'visible' });
        const downloadPromise = page.waitForEvent('download');
        await dialog.getByRole('button', { name: 'Download PDF', exact: true }).click();
        assert.match((await downloadPromise).suggestedFilename(), /_feedback\.pdf$/);
        await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
        await page.getByRole('button', { name: 'Settings', exact: true }).click();
        assert.equal(await dialog.getByLabel('Feedback receiving email').inputValue(), 'hirwabertrand10@gmail.com');
        await page.keyboard.press('Escape');
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => document.documentElement.classList.add('dark'));
        await page.getByRole('button', { name: 'Feedback Links', exact: true }).click();
        await page.screenshot({ path: path.join(os.tmpdir(), 'client-experience-mobile-workspace.png'), fullPage: true });
        assert.deepEqual(errors, []);
        pass('Browser: generate/email, mobile form, saved draft, submit/confirmation, actual No response, review, PDF, settings and dark mode');
        console.log(`Screenshots: ${path.join(os.tmpdir(), 'client-experience-workspace.png')} | ${path.join(os.tmpdir(), 'client-experience-mobile-form.png')}`);
      } finally { await browser.close(); }
    }
    console.log(`${checks} client experience verification groups passed.`);
  } finally {
    globalThis.fetch = originalFetch;
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    await mongoose.disconnect(); await replica.stop();
  }
  if (process.argv.includes('--send-test-email')) {
    const { parse } = await import('dotenv');
    const envPath = path.resolve(__dirname, '../../.env');
    const configured = existsSync(envPath) ? parse(readFileSync(envPath)) : {};
    for (const key of ['RESEND_API_KEY', 'EMAIL_FROM', 'EMAIL_REPLY_TO']) { if (configured[key]) process.env[key] = configured[key]; else delete process.env[key]; }
    const result = await sendEmailResend(['hirwabertrand10@gmail.com'], 'Client Experience — notification delivery test', brandedEmail({ title: 'Your client experience notification test', eyebrow: 'CLIENT EXPERIENCE', preheader: 'A test of the feedback receiving email.', bodyHtml: emailParagraph('This is a test notification for the new Client Experience feature in Colin & Colin.') + emailParagraph('The feedback receiving address is currently hirwabertrand10@gmail.com. This setting applies only to client feedback. Intake and other firm email routing remain unchanged.') + emailParagraph('The workflow has been tested with a disposable database and synthetic responses. No real client information is included in this email.') }));
    if (!result.ok) throw new Error(`Test email could not be sent: ${result.error}`);
    console.log('Client Experience test email accepted by the email provider for hirwabertrand10@gmail.com.');
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
