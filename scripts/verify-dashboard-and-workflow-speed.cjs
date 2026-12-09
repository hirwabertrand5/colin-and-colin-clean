/** Local production-bundle tests with streamed data and deliberately slow saves. */
const assert = require('node:assert/strict');
const path = require('node:path');
const { once } = require('node:events');
const express = require('../colin-backend/node_modules/express');
const { chromium } = require('../colin-backend/node_modules/playwright');
const roles = ['managing_director', 'managing_partner', 'executive_managing_partner', 'senior_partner', 'partner', 'executive_partner', 'associate_partner', 'executive_associate_partner', 'senior_associate', 'senior_executive_assistant', 'associate', 'trainee_associate', 'executive_assistant', 'originating_attorney', 'intern'];
const user = role => ({ id: 'ui-user', name: 'Fixture User', email: `${role}@speed.invalid`, role });
const step = (n, status = 'Not Started') => ({ stepKey: `action_${n}`, title: `Key action ${n}`, stageKey: 'work', stageTitle: 'Work', stageOrder: 1, order: n,
  percentage: 30, stagePercentage: 100, status, startAt: '2026-11-01T08:00:00Z', dueAt: '2026-12-01T08:00:00Z', actions: [], outputs: [] });
const template = { _id: 'ui-template', name: 'Speed fixture', matterType: 'Speed fixture', caseType: 'Transactional Cases',
  stages: [{ key: 'work', title: 'Work', order: 1, percentage: 100 }], steps: [1, 2, 3].map(n => ({ key: `action_${n}`, title: `Key action ${n}`, stageKey: 'work', order: n, percentage: 30 })) };
const matter = { _id: 'ui-case', caseNo: 'MAT-FAST-1', parties: 'Rapid Client', caseType: 'Transactional Cases', status: 'In Progress', assignedTo: 'Fixture User',
  caseAssignments: { initiator: 'Fixture User', reviewer: 'Reviewer', signerApprover: 'Approver' }, workflowTemplateId: 'ui-template', workflow: template.matterType,
  matterType: template.matterType, budget: '1000000', workflowProgress: { status: 'In Progress', percent: 0 }, billingSettings: { currency: 'RWF' }, clientContacts: [] };
const freshWorkflow = () => ({ _id: 'ui-workflow', caseId: matter._id, templateId: 'ui-template', status: 'Active', currentStepKey: 'action_1', steps: [step(1, 'In Progress'), step(2), step(3)] });
const summary = () => ({ user: { name: 'Fixture User' }, currency: 'RWF', tpaPercent: 5, mattersAssigned: 1, mattersOutstanding: 1, mattersCompleted: 0, overdueSections: 0,
  averageTimelinessScore: 90, averageQualityScore: 90, feesEarnedTotal: 123450, collectedBaseTotal: 500000, rows: [],
  workByMatter: { 'ui-case': { caseId: 'ui-case', caseNo: matter.caseNo, parties: matter.parties, steps: [{ stepKey: 'work', title: 'Immediate dashboard work', status: 'Not Started', dueAt: '2026-12-01T08:00:00Z' }] } },
  period: { key: 'all', label: 'All Time', isAllTime: true, feesEarned: 123450, collectedValue: 500000, keyActionsChecked: 1, sectionsCompleted: 0, tasksCompleted: 0,
    tasksOutstanding: 1, mattersCompleted: 0, mattersWithActivity: 1, mattersCreatedInPeriod: 1, averageTimelinessScore: 90, averageQualityScore: 90, contractValue: 1000000 } });

async function main() {
  let workflow = freshWorkflow(), fail = false, writes = [], workflowReads = 0, customNumber = 0;
  let managementRole = 'initiator', managementWrites = [], managementInFlight = 0;
  let managementQuality = null, managementResponseDelay = {}, managementReplyOrder = [];
  const managementState = () => ({ caseId: matter._id, caseNo: matter.caseNo, parties: matter.parties,
    workflowStatus: workflow.status, workflowVersion: workflow.__v || 0, members: [], myRole: managementRole, canEnterQualityScore: false,
    qualityScore: managementQuality, steps: workflow.steps, earnedFees: { currency: 'RWF', team: [], keyActions: [], stages: [], totals: {} } });
  const requests = [], errors = [], timings = [], auxiliarySent = new Map();
  const app = express(); app.use(express.json()); app.use(express.urlencoded({ extended: false }));
  app.use('/api', (req, _res, next) => { requests.push({ role: req.headers.authorization?.split(':')[1], path: req.path }); next(); });
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  app.post('/api/auth/login', (req, res) => { const role = req.body.email.split('@')[0]; setTimeout(() => res.json({ token: `fixture:${role}`, user: user(role) }), 30); });
  app.get('/api/dashboard/bootstrap', (req, res) => {
    const role = req.headers.authorization.split(':')[1]; auxiliarySent.set(role, false);
    res.setHeader('content-type', 'application/x-ndjson'); res.flushHeaders();
    const send = (section, value) => { if (!res.destroyed) res.write(JSON.stringify({ section, status: 'fulfilled', value }) + '\n'); };
    const management = ['managing_director', 'managing_partner', 'executive_managing_partner'].includes(role);
    setTimeout(() => {
      if (role === 'executive_assistant') {
        send('executive', { stats: { casesCreatedMTD: 17, documentsUploadedMTD: 3, scheduledEventsMTD: 4, tasksCoordinatedMTD: 5 }, today: { label: 'Today' }, todaySchedule: [], pendingFollowUp: [], recentCases: [] });
        return res.end();
      }
      send('cases', [matter]); send('tasks', []);
      if (management) {
        send('billing', { billed: 10000, collected: 5000, outstanding: 5000, collectionRate: 50, months: [] });
        send('invoices', []); send('fund', null); send('staff', []); send('audit', []); send('prospects', []);
      } else {
        send('summary', summary()); send('performance', {}); send('prospects', []); send('independent', { items: [] }); send('audit', { items: [], total: 0, pages: 1, page: 1 });
      }
    }, 80);
    // This source deliberately remains pending while core dashboard data renders.
    setTimeout(() => { auxiliarySent.set(role, true); send('events', []); if (!res.destroyed) res.end(); }, 2500);
  });
  app.get('/api/cases/ui-case', (_req, res) => res.json(matter));
  app.get('/api/workflows/cases/ui-case', (_req, res) => { workflowReads++; setTimeout(() => res.json(workflow), 80); });
  app.get('/api/workflows/templates/ui-template', (_req, res) => res.json(template));
  app.get('/api/workflows/cases/ui-case/earned-fees', (_req, res) => res.json({ currency: 'RWF', team: [], keyActions: [], stages: [], totals: {} }));
  app.use('/api/workflows/cases/ui-case/steps', async (req, res) => {
    const target = req.path.split('/')[1]; writes.push({ path: req.path, method: req.method });
    await new Promise(done => setTimeout(done, 1200));
    if (fail) return res.status(403).json({ message: 'Synthetic save refusal' });
    if (req.method === 'POST' && req.path === '/') workflow.steps.push({ ...step(4), stepKey: `custom-fast-${++customNumber}`, custom: true, title: req.body.title, percentage: req.body.percentage });
    else if (req.method === 'DELETE') workflow.steps = workflow.steps.filter(item => item.stepKey !== target);
    else if (req.path.endsWith('/complete')) { const item = workflow.steps.find(item => item.stepKey === target); item.status = 'Done'; item.doneAt = new Date().toISOString(); }
    else if (req.path.endsWith('/extend-deadline')) {
      const item = workflow.steps.find(item => item.stepKey === target); item.dueAt = req.body.newDueAt;
      item.extensionHistory = [{ previousDueAt: '2026-12-01T08:00:00Z', newDueAt: req.body.newDueAt, days: 1, grantedBy: 'Fixture User', grantedAt: new Date().toISOString(), mode: req.body.mode }];
    }
    res.json(workflow);
  });
  app.get('/api/case-management/cases/ui-case', async (_req, res) => {
    // Match the real backend's read barrier while accepted writes finish.
    while (managementInFlight) await new Promise(resolve => setTimeout(resolve, 10));
    res.json(managementState());
  });
  app.post('/api/case-management/cases/ui-case/:action', async (req, res) => {
    managementWrites.push({ action: req.params.action, stepKey: req.body.stepKey, receivedAt: Date.now() });
    managementInFlight++;
    await new Promise(done => setTimeout(done, 1200));
    if (fail === true || fail === req.body.stepKey) { managementInFlight--; return res.status(403).json({ message: 'Synthetic review refusal' }); }
    const target = workflow.steps.find(item => item.stepKey === req.body.stepKey);
    target.status = req.params.action === 'request-review' ? 'Awaiting Review' : req.params.action === 'approve' ? 'Completed' : 'Awaiting Approval';
    if (req.params.action === 'request-review') target.submittedAt = new Date().toISOString();
    if (req.params.action === 'request-approval') {
      target.reviewedAt = new Date().toISOString();
      if (managementQuality !== null) { target.status = 'Completed'; target.completionBasis = 'review'; target.completedAt = new Date().toISOString(); }
    }
    if (req.params.action === 'approve') {
      target.approvedAt = new Date().toISOString(); target.completedAt ||= target.approvedAt;
      target.completionBasis ||= 'approval'; target.doneAt ||= target.approvedAt;
    }
    workflow.__v = (workflow.__v || 0) + 1;
    managementInFlight--;
    const reply = structuredClone(managementState());
    if (managementResponseDelay[req.body.stepKey]) await new Promise(resolve => setTimeout(resolve, managementResponseDelay[req.body.stepKey]));
    managementReplyOrder.push(req.body.stepKey);
    res.json(reply);
  });
  const queuedMatter = (caseNo, review, approval) => ({ ...matter, _id: caseNo, caseNo, workflowPending: { review, approval } });
  app.get('/api/cases', (_req, res) => res.json([
    queuedMatter('PENDING-REVIEW', 3, 0), queuedMatter('PENDING-APPROVAL', 0, 4),
    queuedMatter('PENDING-BOTH', 1, 1), queuedMatter('NO-PENDING', 0, 0),
  ]));
  app.use('/api', (req, res) => res.json(req.path.includes('unread') ? { count: 0 } : []));
  app.use(express.static(path.resolve(__dirname, '../build')));
  app.use((_req, res) => res.sendFile(path.resolve(__dirname, '../build/index.html')));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  const redirectFetch = () => {
    const native = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(String(input), location.origin);
      return native(url.pathname.startsWith('/api/') ? `${location.origin}${url.pathname}${url.search}` : input, init);
    };
  };
  const waitUntil = async check => {
    const deadline = Date.now() + 10000;
    while (!check() && Date.now() < deadline) await new Promise(done => setTimeout(done, 50));
    assert(check(), 'Accepted queued changes must finish saving after switching tabs');
  };
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    for (const role of process.argv.includes('--workflow-only') ? [] : roles) {
      const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(redirectFetch);
      await page.addInitScript(() => { localStorage.removeItem('user'); localStorage.removeItem('token'); });
      await page.goto(`${origin}/login`);
      await page.getByLabel('Email Address').fill(`${role}@speed.invalid`);
      await page.getByLabel('Password', { exact: true }).fill('test-only');
      const started = Date.now();
      await page.getByRole('button', { name: 'Sign In', exact: true }).click();
      if (role === 'executive_assistant') await page.getByText('17', { exact: true }).first().waitFor();
      else if (['managing_director', 'managing_partner', 'executive_managing_partner'].includes(role)) await page.locator('.mp-metrics-grid').getByText('Active Matters', { exact: true }).waitFor();
      else await page.getByText('Immediate dashboard work', { exact: true }).first().waitFor();
      timings.push({ action: `dashboard data ${role}`, ms: Date.now() - started });
      if (role !== 'executive_assistant') assert.equal(auxiliarySent.get(role), false, 'A slow auxiliary section must not block primary dashboard data');
      assert.equal(requests.filter(item => item.role === role && item.path === '/dashboard/bootstrap').length, 1, 'Sign-in and dashboard share one data stream');
      assert(!requests.some(item => item.role === role && item.path.includes('/case-management/cases/')), 'Dashboard work must not fan out into per-matter requests');
      await page.close();
    }
    if (!process.argv.includes('--workflow-only')) console.log('PASS: sign-in and real visible dashboard data for every role; one stream; slow sources do not block core data; no per-matter request fan-out');

    async function openWorkflow(waitForChecklist = true) {
      const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(redirectFetch);
      await page.addInitScript(actor => { localStorage.setItem('user', JSON.stringify(actor)); localStorage.setItem('token', 'fixture:associate'); }, user('associate'));
      await page.goto(`${origin}/cases/ui-case`);
      if (waitForChecklist) await page.getByTitle('Click to mark Key Action as done', { exact: true }).first().waitFor();
      return page;
    }
    const page = await openWorkflow();
    const tick = page.getByTitle('Click to mark Key Action as done', { exact: true }).first();
    let started = Date.now(); await tick.click();
    await page.getByTitle('Click to reopen Key Action', { exact: true }).first().waitFor({ timeout: 800 });
    timings.push({ action: 'first tick feedback', ms: Date.now() - started });
    const nextTick = page.getByTitle('Click to mark Key Action as done', { exact: true }).first();
    assert(await nextTick.isEnabled(), 'Next Key Action unlocks before the first network save finishes');
    started = Date.now(); await nextTick.click();
    await page.waitForFunction(() => document.querySelectorAll('[title="Click to reopen Key Action"]').length === 2, undefined, { timeout: 800 });
    timings.push({ action: 'next tick feedback', ms: Date.now() - started });
    assert.equal(writes.length, 1, 'Dependent saves must be sent sequentially');
    await page.getByRole('status').filter({ hasText: 'Syncing' }).waitFor({ state: 'hidden' });
    assert.deepEqual(writes.map(item => item.path), ['/action_1/complete', '/action_2/complete']);
    assert.equal(workflowReads, 1, 'Ticking does not reload the workflow');

    await page.getByRole('button', { name: 'Add Key Action', exact: true }).click();
    await page.getByPlaceholder('Describe the Key Action to add to this stage').fill('Fast added action');
    await page.getByPlaceholder('e.g. 10', { exact: true }).fill('10');
    started = Date.now(); await page.getByRole('button', { name: 'Add Key Action', exact: true }).last().click();
    await page.getByText('Fast added action', { exact: true }).waitFor({ timeout: 800 });
    timings.push({ action: 'add feedback', ms: Date.now() - started });
    await page.getByRole('status').filter({ hasText: 'Syncing' }).waitFor({ state: 'hidden' });
    await page.getByTitle(/^Delete this Key Action from this matter/).last().click();
    started = Date.now(); await page.getByRole('button', { name: 'Delete Key Action', exact: true }).filter({ hasText: 'Delete Key Action' }).last().click();
    await page.getByText('Fast added action', { exact: true }).waitFor({ state: 'hidden', timeout: 800 });
    timings.push({ action: 'delete feedback', ms: Date.now() - started });
    await page.getByRole('status').filter({ hasText: 'Syncing' }).waitFor({ state: 'hidden' });

    await page.getByTitle('Amend deadline', { exact: true }).last().click();
    await page.locator('input[type=datetime-local]').fill('2030-01-01T12:00');
    started = Date.now(); await page.getByRole('button', { name: 'Amend deadline', exact: true }).click();
    await page.getByText(/2030/).first().waitFor({ timeout: 800 });
    timings.push({ action: 'deadline feedback', ms: Date.now() - started });
    await page.getByRole('status').filter({ hasText: 'Syncing' }).waitFor({ state: 'hidden' });
    assert.equal(workflowReads, 1, 'Adding, deleting and amending reuse the saved workflow');
    fail = true;
    await page.getByRole('button', { name: 'Add Key Action', exact: true }).click();
    await page.getByPlaceholder('Describe the Key Action to add to this stage').fill('Rejected new action');
    await page.getByPlaceholder('e.g. 10', { exact: true }).fill('10');
    await page.getByRole('button', { name: 'Add Key Action', exact: true }).last().click();
    await page.getByText('Rejected new action', { exact: true }).waitFor({ timeout: 800 });
    await page.getByRole('alert').filter({ hasText: 'Synthetic save refusal' }).waitFor();
    assert.equal(await page.getByText('Rejected new action', { exact: true }).count(), 0, 'Rejected additions restore the saved checklist');
    assert.equal(await page.getByPlaceholder('Describe the Key Action to add to this stage').inputValue(), 'Rejected new action', 'Rejected additions retain the entered form values');
    await page.close();

    workflow = freshWorkflow(); fail = true; writes = [];
    const rollback = await openWorkflow();
    await rollback.getByTitle('Click to mark Key Action as done', { exact: true }).first().click();
    await rollback.getByTitle('Click to mark Key Action as done', { exact: true }).first().click();
    await rollback.getByRole('alert').filter({ hasText: 'Synthetic save refusal' }).waitFor();
    assert.equal(writes.length, 1, 'Failure cancels the queued dependent tick');
    assert.equal(await rollback.getByTitle('Click to reopen Key Action', { exact: true }).count(), 0);
    assert(await rollback.getByTitle('Click to mark Key Action as done', { exact: true }).first().isEnabled());
    assert(await rollback.getByTitle(/^Complete ".*" first$/).count() > 0);
    await rollback.close();

    // Adding/deleting other actions must keep working while earlier edits save.
    workflow = freshWorkflow(); fail = false; writes = [];
    const rapid = await openWorkflow();
    for (const title of ['Queued addition one', 'Queued addition two']) {
      await rapid.getByRole('button', { name: 'Add Key Action', exact: true }).click();
      await rapid.getByPlaceholder('Describe the Key Action to add to this stage').fill(title);
      await rapid.getByPlaceholder('e.g. 10', { exact: true }).fill('10');
      started = Date.now();
      await rapid.getByRole('button', { name: 'Add Key Action', exact: true }).last().click();
      await rapid.getByText(title, { exact: true }).waitFor({ timeout: 800 });
      timings.push({ action: title, ms: Date.now() - started });
    }
    for (const title of ['Key action 1', 'Key action 2']) {
      await rapid.getByTitle(/^Delete this Key Action from this matter/).first().click();
      started = Date.now();
      await rapid.getByRole('button', { name: 'Delete Key Action', exact: true }).click();
      await rapid.getByText(title, { exact: true }).waitFor({ state: 'hidden', timeout: 800 });
      timings.push({ action: `queued delete ${title}`, ms: Date.now() - started });
    }
    await rapid.getByRole('button', { name: 'Case Management', exact: true }).click();
    await waitUntil(() => workflow.steps.length === 3 && workflow.steps.some(item => item.title === 'Queued addition two') && !workflow.steps.some(item => item.stepKey === 'action_2'));
    assert.deepEqual(workflow.steps.map(item => item.title), ['Key action 3', 'Queued addition one', 'Queued addition two']);
    assert.deepEqual(writes.map(item => item.method), ['POST', 'POST', 'DELETE', 'DELETE']);
    await rapid.close();

    async function openManagement(status, role, qualityScore = null) {
      workflow = freshWorkflow(); workflow.steps.forEach(item => { item.status = status; });
      if (status === 'Completed') workflow.steps.forEach(item => {
        item.completionBasis = 'review'; item.completedAt = '2026-12-08T09:00:00Z'; item.doneAt = item.completedAt; item.reviewedAt = item.completedAt;
      });
      managementRole = role; managementWrites = []; managementQuality = qualityScore;
      managementResponseDelay = {}; managementReplyOrder = [];
      const page = await openWorkflow(false);
      await page.getByRole('button', { name: 'Case Management', exact: true }).click();
      const firstLabel = status === 'Done' ? 'Send to Reviewer' : status === 'Awaiting Review' ? 'Complete Review & Send to Approver' : status === 'Completed' ? 'Approve / Sign Off' : 'Approve & Complete';
      await page.getByRole('button', { name: firstLabel, exact: true }).first().waitFor();
      return page;
    }
    for (const role of ['initiator', 'reviewer', 'approver']) {
      const initialStatus = role === 'initiator' ? 'Done' : role === 'approver' ? 'Awaiting Approval' : 'Awaiting Review';
      const savedStatus = role === 'initiator' ? 'Awaiting Review' : role === 'approver' ? 'Completed' : 'Awaiting Approval';
      const management = await openManagement(initialStatus, role);
      const label = role === 'initiator' ? 'Send to Reviewer' : role === 'approver' ? 'Approve & Complete' : 'Complete Review & Send to Approver';
      for (const theme of ['light', 'dark']) {
        await management.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme);
        const colors = await management.getByRole('button', { name: label, exact: true }).first().evaluate(button => ({ background: getComputedStyle(button).backgroundColor, color: getComputedStyle(button).color }));
        assert.equal(colors.color, 'rgb(255, 255, 255)', 'Workflow actions use clearly readable white text');
        assert.notEqual(colors.background, 'rgba(0, 0, 0, 0)', 'Workflow actions have a visible solid color');
      }
      for (let index = 0; index < 2; index++) {
        const button = management.getByRole('button', { name: label, exact: true }).first();
        assert(await button.isEnabled(), 'Another action remains available during a pending save');
        started = Date.now(); await button.click();
        await management.waitForFunction(({ label, count }) => [...document.querySelectorAll('button')].filter(button => button.textContent.trim() === label).length === count,
          { label, count: 2 - index }, { timeout: 800 });
        assert.equal(await management.locator(`[data-step-key="action_${index + 1}"]`).getAttribute('data-step-status'), savedStatus, 'The visible lifecycle updates before the server responds');
        assert.equal(await management.locator(`[data-step-key="action_${index + 1}"]`).getAttribute('aria-busy'), 'true', 'The immediate change remains explicitly provisional until acknowledged');
        timings.push({ action: `${label} ${index + 1}`, ms: Date.now() - started });
      }
      await waitUntil(() => managementWrites.length === 2);
      assert(managementWrites[1].receivedAt - managementWrites[0].receivedAt < 1000, 'Both clicks must reach the backend without waiting for an earlier response');
      assert(workflow.steps.slice(0, 2).every(item => item.status === initialStatus), 'The backend is still deliberately delayed while the UI has already responded');
      management.on('dialog', dialog => dialog.accept());
      await management.reload();
      await waitUntil(() => workflow.steps.slice(0, 2).every(item => item.status === savedStatus));
      assert.deepEqual(managementWrites.map(item => item.stepKey), ['action_1', 'action_2']);
      assert(workflow.steps.slice(0, 2).every(item => item.status === savedStatus));
      await management.getByRole('button', { name: 'Case Management', exact: true }).click();
      await management.waitForFunction(label => [...document.querySelectorAll('button')].filter(button => button.textContent.trim() === label).length === 1, label);
      assert.equal(await management.getByRole('button', { name: label, exact: true }).count(), 1, 'Refresh must retain both acknowledged changes');
      await management.close();
    }
    const signoff = await openManagement('Completed', 'approver');
    for (const theme of ['light', 'dark']) {
      await signoff.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme);
      for (const [label, background, color] of [['Approve / Sign Off', 'rgb(4, 120, 87)', 'rgb(255, 255, 255)'], ['Return for corrections', 'rgb(245, 158, 11)', 'rgb(17, 24, 39)']]) {
        const colors = await signoff.getByRole('button', { name: label, exact: true }).first().evaluate(button => ({ background: getComputedStyle(button).backgroundColor, color: getComputedStyle(button).color }));
        assert.equal(colors.background, background); assert.equal(colors.color, color);
      }
    }
    const originalCompletion = workflow.steps[0].completedAt;
    await signoff.getByRole('button', { name: 'Approve / Sign Off', exact: true }).first().click();
    assert.equal(await signoff.getByRole('button', { name: 'Approve / Sign Off', exact: true }).count(), 2, 'Optional sign-off responds immediately too');
    await signoff.getByRole('status').filter({ hasText: 'Syncing' }).waitFor({ state: 'hidden' });
    assert(workflow.steps[0].approvedAt);
    assert.equal(workflow.steps[0].completedAt, originalCompletion, 'Optional approval keeps the reviewed completion date');
    await signoff.close();
    const refused = await openManagement('Done', 'initiator'); fail = 'action_1';
    await refused.getByRole('button', { name: 'Send to Reviewer', exact: true }).first().click();
    await refused.getByRole('button', { name: 'Send to Reviewer', exact: true }).first().click();
    await refused.getByText(/Synthetic review refusal/).waitFor();
    await waitUntil(() => workflow.steps[1].status === 'Awaiting Review');
    await refused.waitForFunction(() => [...document.querySelectorAll('button')].filter(button => button.textContent.trim() === 'Send to Reviewer').length === 2);
    assert.equal(managementWrites.length, 2, 'A failed action must not cancel another independently submitted action');
    assert.equal(workflow.steps[0].status, 'Done', 'Refused work remains available to retry');
    assert.equal(await refused.locator('[data-step-key="action_1"]').getAttribute('data-step-status'), 'Done', 'The failed provisional change rolls back');
    assert.equal(await refused.locator('[data-step-key="action_2"]').getAttribute('data-step-status'), 'Awaiting Review', 'Another successful change stays in place');
    await refused.close();

    for (const qualityScore of [0, 90]) {
      fail = false;
      const scored = await openManagement('Awaiting Review', 'reviewer', qualityScore);
      await scored.getByRole('button', { name: 'Complete Review & Send to Approver', exact: true }).first().click();
      await scored.locator('[data-step-key="action_1"][data-step-status="Completed"][aria-busy="true"]').waitFor({ timeout: 800 });
      assert.equal(workflow.steps[0].status, 'Awaiting Review', 'Reviewed completion is immediate even while its save is pending');
      await scored.getByRole('status').filter({ hasText: 'Syncing' }).waitFor({ state: 'hidden' });
      assert.equal(workflow.steps[0].completionBasis, 'review');
      assert.equal(workflow.steps[0].approvedAt, undefined, 'The review display never substitutes for final sign-off');
      await scored.close();
    }
    const reordered = await openManagement('Done', 'initiator');
    managementResponseDelay = { action_1: 700 };
    await reordered.getByRole('button', { name: 'Send to Reviewer', exact: true }).first().click();
    await reordered.getByRole('button', { name: 'Send to Reviewer', exact: true }).first().click();
    await reordered.getByRole('status').filter({ hasText: 'Syncing' }).waitFor({ state: 'hidden' });
    assert.deepEqual(managementReplyOrder, ['action_2', 'action_1']);
    assert.equal(await reordered.locator('[data-step-status="Awaiting Review"]').count(), 2, 'An older response cannot undo a newer confirmed change');
    assert.equal(await reordered.getByRole('button', { name: 'Send to Reviewer', exact: true }).count(), 1);
    await reordered.close(); managementResponseDelay = {};

    const administrator = await openManagement('Done', 'admin');
    const administratorRow = administrator.locator('[data-step-key="action_1"]');
    for (const [label, status, nextLabel] of [
      ['Send to Reviewer', 'Awaiting Review', 'Complete Review & Send to Approver'],
      ['Complete Review & Send to Approver', 'Awaiting Approval', 'Approve & Complete'],
      ['Approve & Complete', 'Completed', null],
    ]) {
      await administratorRow.getByRole('button', { name: label, exact: true }).click();
      assert.equal(await administratorRow.getAttribute('data-step-status'), status, 'Administrators receive the same immediate transition');
      if (nextLabel) assert(await administratorRow.getByRole('button', { name: nextLabel, exact: true }).isDisabled(), 'A dependent stage still waits for confirmation of the previous stage');
      assert(await administrator.locator('[data-step-key="action_2"]').getByRole('button', { name: 'Send to Reviewer', exact: true }).isEnabled(), 'Unrelated administrator actions stay available');
      await administrator.getByRole('status').filter({ hasText: 'Syncing' }).waitFor({ state: 'hidden' });
      assert.equal(workflow.steps[0].status, status);
    }
    await administrator.close();

    // Large matters must provide the same immediate feedback as a short checklist.
    fail = false; writes = [];
    workflow = { ...freshWorkflow(), steps: Array.from({ length: 200 }, (_, i) => ({ ...step(i + 1), percentage: 0.5 })) };
    const largeOverview = await openWorkflow();
    started = Date.now();
    await largeOverview.getByTitle('Click to mark Key Action as done', { exact: true }).first().click();
    await largeOverview.getByTitle('Click to reopen Key Action', { exact: true }).first().waitFor({ timeout: 800 });
    timings.push({ action: 'Overview tick / 200 actions', ms: Date.now() - started });
    const unloadDialog = largeOverview.waitForEvent('dialog');
    const interruptedReload = largeOverview.reload().catch(() => {});
    const warning = await unloadDialog;
    assert.equal(warning.type(), 'beforeunload', 'A refresh must warn while ticks are still queued');
    await warning.dismiss();
    await interruptedReload;
    await largeOverview.getByRole('status').filter({ hasText: 'Syncing' }).waitFor({ state: 'hidden' });
    assert.equal(workflow.steps[0].status, 'Done');
    await largeOverview.close();
    for (const role of ['initiator', 'reviewer', 'approver']) {
      const status = role === 'initiator' ? 'Done' : role === 'reviewer' ? 'Awaiting Review' : 'Awaiting Approval';
      const label = role === 'initiator' ? 'Send to Reviewer' : role === 'reviewer' ? 'Complete Review & Send to Approver' : 'Approve & Complete';
      managementRole = role; managementWrites = []; managementQuality = null;
      workflow = { ...freshWorkflow(), steps: Array.from({ length: 200 }, (_, i) => ({ ...step(i + 1, status), percentage: 0.5 })) };
      const largeManagement = await openWorkflow(false);
      await largeManagement.getByRole('button', { name: 'Case Management', exact: true }).click();
      await largeManagement.getByRole('button', { name: label, exact: true }).first().waitFor();
      assert.equal(await largeManagement.getByRole('button', { name: label, exact: true }).count(), 200);
      started = Date.now();
      await largeManagement.getByRole('button', { name: label, exact: true }).first().click();
      const expectedStatus = role === 'initiator' ? 'Awaiting Review' : role === 'reviewer' ? 'Awaiting Approval' : 'Completed';
      await largeManagement.locator(`[data-step-key="action_1"][data-step-status="${expectedStatus}"]`).waitFor({ timeout: 800 });
      timings.push({ action: `${label} / 200 actions`, ms: Date.now() - started });
      await waitUntil(() => managementWrites.length === 1);
      assert(managementWrites[0].receivedAt - started < 1000, 'Large-matter requests must start promptly');
      assert.equal(workflow.steps[0].status, status, 'Large-matter status changes immediately while the backend is still pending');
      await largeManagement.getByRole('status').filter({ hasText: 'Syncing' }).waitFor({ state: 'hidden' });
      assert.equal(workflow.steps[0].status, role === 'initiator' ? 'Awaiting Review' : role === 'reviewer' ? 'Awaiting Approval' : 'Completed');
      await largeManagement.close();
    }

    const list = await context.newPage(); list.on('pageerror', error => errors.push(error.message));
    await list.addInitScript(redirectFetch);
    await list.addInitScript(actor => { localStorage.setItem('user', JSON.stringify(actor)); localStorage.setItem('token', 'fixture:associate'); }, user('associate'));
    await list.goto(`${origin}/matters`);
    const pending = list.getByLabel('Filter by pending work');
    await pending.waitFor();
    await list.getByText('NO-PENDING', { exact: true }).waitFor();
    const caseNumbers = () => list.locator('tbody tr td:nth-child(2)').allTextContents();
    await pending.selectOption('review');
    assert.deepEqual((await caseNumbers()).sort(), ['PENDING-BOTH', 'PENDING-REVIEW']);
    await pending.selectOption('approval');
    assert.deepEqual((await caseNumbers()).sort(), ['PENDING-APPROVAL', 'PENDING-BOTH']);
    await pending.selectOption('either');
    assert.equal((await caseNumbers()).length, 3);
    await list.getByPlaceholder('Search by case number, client name, or assigned user...').fill('BOTH');
    await list.waitForFunction(() => document.querySelectorAll('tbody tr').length === 1);
    assert.deepEqual(await caseNumbers(), ['PENDING-BOTH']);
    await list.getByPlaceholder('Search by case number, client name, or assigned user...').fill('');
    await pending.selectOption('all');
    await list.getByLabel('Sort matters').selectOption('pendingApproval');
    assert.equal((await caseNumbers())[0], 'PENDING-APPROVAL');
    await list.getByLabel('Sort matters').selectOption('pendingReview');
    assert.equal((await caseNumbers())[0], 'PENDING-REVIEW');
    await list.close();
    console.log('PASS: Active matters pending-review/approval filters, queue-count sorts and search work together.');
    assert.deepEqual(errors, [], 'No dashboard or workflow runtime errors');
    console.table(timings);
    assert(timings.filter(item => !item.action.startsWith('dashboard')).every(item => item.ms < 1000), 'Workflow feedback must remain under a second even when actual saves are deliberately delayed');
    console.log('PASS: Ticks and management statuses update immediately; background saves preserve review rules, survive refresh, isolate failures and ignore older responses.');
  } finally {
    if (browser) await browser.close();
    await new Promise(done => server.close(done));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
