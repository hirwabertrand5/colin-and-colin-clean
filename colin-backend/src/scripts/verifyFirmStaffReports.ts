/** Disposable database and synthetic users only. Never loads .env or sends email. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import reports from '../routes/firmReports';
import User from '../models/userModel';
import Audit from '../models/auditLogModel';
import Activity from '../models/firmStaffActivityModel';
import Case from '../models/caseModel';
import Template from '../models/workflowTemplateModel';
import Workflow from '../models/workflowInstanceModel';
import Invoice from '../models/invoiceModel';
import Ledger from '../models/staffEarningsLedgerModel';
import { resolveFirmActivityIdentities } from '../services/firmActivityIdentityService';
import { buildStaffPerformance, staffIdentityResolver } from '../services/staffPerformanceService';
import { backfillFirmActivity, captureFirmActivity, firmActivityCutoff, pruneFirmActivity } from '../services/firmActivityService';
import { getMyAuditTrail } from '../controllers/auditFeedController';
import { localISODate, resolveOptionalReportRange } from '../utils/reportRange';

const oid = () => new mongoose.Types.ObjectId();
async function main() {
  delete process.env.MONGO_URI; delete process.env.RESEND_API_KEY;
  process.env.JWT_SECRET = 'isolated-firm-staff-reports'; process.env.APP_TIMEZONE = 'Africa/Kigali';
  process.env.NOTIFICATION_EMAIL_ENABLED = 'false';
  for (const [today, expected] of [['2026-12-23', '2026-10-23'], ['2026-04-30', '2026-02-28'], ['2024-04-30', '2024-02-29'], ['2026-01-31', '2025-11-30']]) {
    assert.equal(localISODate(firmActivityCutoff(new Date(`${today}T12:00:00Z`))), expected);
  }
  assert.equal(localISODate(firmActivityCutoff(new Date('2026-12-22T23:00:00Z'))), '2026-10-23');
  const pureUsers = [{ _id: 'a', name: 'Alice Example', role: 'associate' }, { _id: 'b', name: 'Bob Example', role: 'associate', isActive: false },
    { _id: 'c', name: 'No Evidence', role: 'intern' }, { _id: 'd', name: 'Alice Other', role: 'associate' }];
  assert.equal(staffIdentityResolver(pureUsers)(null, 'Alice'), null);
  assert.equal(staffIdentityResolver(pureUsers)('a', 'Renamed Person'), 'a');
  const completedAt = new Date(Date.now() - 60000).toISOString();
  const raw = (staff: string, id: string, key: string) => ({ id: `${id}:${key}`, staff, caseId: id, keyActionKey: key, task: key,
    matter: id, assignmentRole: 'Initiator', completedAt, qualityScore: 80, timelinessScore: 60, feeEarned: 20 });
  const pure = buildStaffPerformance({ users: pureUsers, keyActions: [raw('Alice Example', 'one', 'k1'), raw('Alice Example', 'one', 'k2'), raw('Bob Example', 'two', 'k1'), raw('Bob Example', 'two', 'k2')], independentTasks: [], operations: [], period: null });
  assert.equal(pure.rows[0]!.qualitySamples, 1, 'Repeated action rows do not inflate quality samples');
  assert.equal(pure.rows[0]!.fees, 40); assert.equal(pure.rows[0]!.coverage, 90);
  assert.equal(pure.rows[0]!.score, 80); assert.equal(pure.rows[0]!.rank, 1); assert.equal(pure.rows[1]!.rank, 1, 'Equal rounded scores share rank');
  assert.equal(pure.rows[2]!.score, null); assert.equal(pure.rows[2]!.rank, null);
  assert.equal(pure.rows[1]!.isActive, false, 'Inactive staff remain visible');
  const unreviewed = buildStaffPerformance({ users: pureUsers, keyActions: [{ ...raw('Alice Example', 'one', 'k1'), qualityScore: null, timelinessScore: null, feeEarned: null }], independentTasks: [], operations: [], period: null });
  assert.equal(unreviewed.rows[0]!.score, null); assert.equal(unreviewed.rows[0]!.fees, null);
  const operational = buildStaffPerformance({ users: pureUsers, keyActions: [raw('Alice Example', 'one', 'k1')],
    independentTasks: [{ _id: 'delegated', title: 'Delegated action', taskNumber: 'IT-1', assignee: 'Bob Example', assigneeUserId: 'b',
      relatedMatterId: 'one', caseRole: 'Initiator', keyActionKeys: ['k1'], startDate: '2026-12-01', dueDate: '2026-12-10', completedAt,
      assignmentHistory: [{ role: 'Assignee', previousAssignee: 'Alice Example', nextAssignee: 'Bob Example', reassignedAt: new Date(Date.now() + 60000) }] }],
    operations: [{ type: 'documents', userId: 'a', count: 2 }, { type: 'clientReports', userId: 'a', count: 1 }, { type: 'prospects', userId: 'missing', count: 1 }], period: null });
  assert.equal(operational.rows[0]!.completed, 1, 'Delegated case work is not counted twice');
  assert.equal(operational.rows[0]!.independentTasks, 1, 'Historical owner retains completion credit');
  assert.equal(operational.rows[1]!.completed, 0);
  assert.equal(operational.rows[0]!.operations, 3); assert.equal(operational.diagnostics.unattributed, 1);
  console.log('PASS: calendar retention boundaries, unique identities, shared samples, weights, missing evidence, ties and inactive users');
  const binary = path.resolve(__dirname, '../../node_modules/.cache/mongodb-memory-server/test-mongod.exe');
  assert(existsSync(binary));
  const replica = await MongoMemoryReplSet.create({ binary: { version: '7.0.14', systemBinary: binary },
    replSet: { count: 1, storageEngine: 'wiredTiger' }, instanceOpts: [{ launchTimeout: 120000 }] });
  let server: ReturnType<express.Express['listen']> | undefined;
  try {
    await mongoose.connect(replica.getUri(), { dbName: 'firm_staff_reports_test' });
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const manager = await User.create({ name: 'Report Manager', email: 'manager@staff-reports.invalid', role: 'managing_partner', passwordHash: 'test-only' });
    const alice = await User.create({ name: 'Alice Example', email: 'alice@staff-reports.invalid', role: 'associate', passwordHash: 'test-only' });
    const bob = await User.create({ name: 'Bob Example', email: 'bob@staff-reports.invalid', role: 'associate', passwordHash: 'test-only' });
    await User.create({ name: 'Inactive Staff', email: 'inactive@staff-reports.invalid', role: 'intern', isActive: false, passwordHash: 'test-only' });
    const caseId = oid(), templateId = oid();
    const stamp = new Date(completedAt);
    await Case.collection.insertOne({ _id: caseId, caseNo: 'STAFF-REPORT-001', parties: 'Synthetic client', status: 'Closed',
      assignedTo: alice.name, caseAssignments: { initiator: alice.name }, budget: '1000', workflowTemplateId: templateId,
      caseManagement: { qualityScore: 80 }, createdAt: stamp, billingSettings: { currency: 'RWF' } });
    await Template.collection.insertOne({ _id: templateId, name: 'Staff report fixture', matterType: 'Fixture', stages: [{ key: 'work', title: 'Work', percentage: 100, order: 1 }],
      steps: [{ key: 'action', title: 'Approved work', stageKey: 'work', percentage: 100, order: 1, actions: [] }] });
    await Workflow.collection.insertOne({ caseId, templateId, status: 'Completed', steps: [{ stepKey: 'action', title: 'Approved work', stageKey: 'work', percentage: 100, order: 1,
      status: 'Completed', startAt: new Date(+stamp - 3600000), dueAt: new Date(+stamp + 3600000), completedAt: stamp, doneAt: stamp, submittedAt: stamp, actions: [] }] });
    await Invoice.collection.insertOne({ caseId, invoiceNo: 'STAFF-1', year: 2026, seqYear: 1, seqCase: 1, amount: 1000, status: 'Paid', date: localISODate(stamp), paidAt: stamp, createdAt: stamp });
    const fixture = (index: number, user = alice) => ({ caseId, actorUserId: user._id, actorName: user.name, action: 'CASE_UPDATED' as const, message: `Report activity ${String(index).padStart(2, '0')}` });
    await Audit.insertMany(Array.from({ length: 31 }, (_, i) => fixture(i)));
    assert.equal(await Audit.countDocuments({ actorUserId: alice._id }), 20);
    assert.equal(await Activity.countDocuments({ actorUserId: alice._id }), 31, 'Projection captures before dashboard pruning');
    await new Audit(fixture(32)).save();
    assert.equal(await Activity.countDocuments({ actorUserId: alice._id }), 32);
    const session = await mongoose.startSession();
    try {
      session.startTransaction();
      await Audit.insertMany([fixture(40, bob), fixture(41, bob)], { session });
      assert.equal(await Activity.countDocuments({ actorUserId: bob._id }).session(session), 2);
      await session.abortTransaction();
      assert.equal(await Activity.countDocuments({ actorUserId: bob._id }), 0, 'Aborted bulk source transaction leaves no report events');
      session.startTransaction();
      await Audit.create([fixture(42, bob)], { session });
      await session.abortTransaction();
      assert.equal(await Activity.countDocuments({ actorUserId: bob._id }), 0, 'Aborted save leaves no report events');
      await session.withTransaction(async () => { await Audit.insertMany([fixture(43, bob)], { session }); });
      assert.equal(await Activity.countDocuments({ actorUserId: bob._id }), 1);
    } finally { await session.endSession(); }
    await Promise.all(Array.from({ length: 4 }, (_, i) => Audit.create(fixture(50 + i))));
    assert.equal(await Audit.countDocuments({ actorUserId: alice._id }), 20);
    assert.equal(await Activity.countDocuments({ actorUserId: alice._id }), 36);
    const boundaryId = oid();
    await captureFirmActivity([{ _id: boundaryId, ...fixture(70), createdAt: new Date('2027-06-30T22:00:00Z') }], null, new Date('2027-09-01T12:00:00Z'));
    const boundaryCopy = await Activity.findOne({ sourceId: boundaryId }).lean();
    assert(boundaryCopy && +boundaryCopy.expiresAt > +new Date('2027-09-01T21:59:59Z'), 'TTL cannot remove the inclusive boundary day early after two 31-day months');
    await Activity.deleteOne({ sourceId: boundaryId });
    const oldId = oid(), oldDate = new Date(+firmActivityCutoff() - 1);
    await Audit.collection.insertOne({ _id: oldId, ...fixture(90, bob), createdAt: oldDate });
    await Activity.collection.insertOne({ sourceId: oldId, actorUserId: bob._id, actorName: bob.name, action: 'CASE_UPDATED', category: 'Matters', message: 'Expired report copy', createdAt: oldDate, expiresAt: new Date(Date.now() + 86400000) });
    await pruneFirmActivity();
    assert.equal(await Activity.countDocuments({ sourceId: oldId }), 0);
    assert.equal(await Audit.countDocuments({ _id: oldId }), 1, 'Report cleanup leaves dashboard/source history untouched');
    const count = await Activity.countDocuments();
    await backfillFirmActivity(Audit); await backfillFirmActivity(Audit);
    assert.equal(await Activity.countDocuments(), count, 'Backfill is idempotent and does not restore expired events');
    await captureFirmActivity([{ _id: oid(), ...fixture(91), createdAt: oldDate }]);
    assert.equal(await Activity.countDocuments(), count);
    let feed: any;
    await getMyAuditTrail({ user: { id: String(alice._id), name: alice.name }, query: {} } as any, { json: (body: any) => { feed = body; }, status() { return this; } } as any);
    assert.equal(feed.total, 20, 'Existing dashboard feed still returns its original twenty records');
    const legacyId = oid();
    await Audit.collection.insertOne({ _id: legacyId, caseId, actorName: bob.name, action: 'CASE_UPDATED', message: 'Legacy source', createdAt: stamp });
    await backfillFirmActivity(Audit);
    assert.equal(String((await Activity.findOne({ sourceId: legacyId }).lean())?.actorUserId), String(bob._id));
    assert(!(await Audit.findById(legacyId).lean())?.actorUserId, 'Identity resolution updates only the report copy');
    await Activity.deleteOne({ sourceId: legacyId }); await Audit.deleteOne({ _id: legacyId });
    console.log('PASS: save/bulk capture, transaction commit/rollback, concurrency, dashboard retention and scoped cleanup/backfill');

    const app = express(); app.use(express.json()); app.use('/api', reports);
    app.get('/api/users/staff', async (_req, res) => res.json(await User.find().select('_id name email role isActive').lean()));
    const dist = path.resolve(__dirname, '../../../build');
    app.use(express.static(dist)); app.get(/.*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
    server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address(); assert(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    const bearer = (user: any) => jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET!, { expiresIn: '1h' });
    async function request(route: string, actor: any = manager) {
      const response = await fetch(`${base}/api/reports/${route}`, { headers: actor ? { Authorization: `Bearer ${bearer(actor)}` } : {} });
      return { status: response.status, data: await response.json() };
    }
    assert.equal((await request('staff-activity', null)).status, 401);
    assert.equal((await request('staff-performance', alice)).status, 403);
    assert.equal((await request('staff-activity?range=custom&from=bad&to=bad')).status, 400);
    assert.equal((await request('staff-performance?teamMemberId=bad')).status, 400);
    const page1 = await request(`staff-activity?range=all&teamMemberId=${alice._id}&pageSize=10&sort=message&direction=asc`);
    assert.equal(page1.status, 200); assert.equal(page1.data.total, 36); assert.equal(page1.data.rows.length, 10);
    assert(page1.data.rows.every((row: any) => row.staffId === String(alice._id)));
    assert.equal(page1.data.rows[0].message, 'Report activity 00');
    const exported = await request(`staff-activity?range=all&teamMemberId=${alice._id}&export=true`);
    assert.equal(exported.data.rows.length, 36);
    assert.equal((await request('staff-activity?range=all&search=%5B')).data.total, 0, 'Search is escaped');
    assert.equal((await request('staff-activity?range=all&role=intern')).data.total, 0);
    const performance = await request('staff-performance?range=all');
    assert.equal(performance.status, 200);
    assert.equal(performance.data.rows.length, 4);
    const aliceRow = performance.data.rows.find((row: any) => row.id === String(alice._id));
    assert.equal(aliceRow.completed, 1); assert.equal(aliceRow.quality, 80); assert.equal(aliceRow.timeliness, 50);
    assert.equal(aliceRow.fees, 20, '1000 collected × 5% TPA × 50% timely × 80% quality');
    assert(!('work' in aliceRow), 'Summary response avoids transferring full histories');
    const individual = await request(`staff-performance?range=all&teamMemberId=${alice._id}&includeWork=true`);
    assert.equal(individual.data.rows.length, 1); assert.equal(individual.data.rows[0].rank, aliceRow.rank);
    assert.equal(individual.data.rows[0].work.length, 1);
    assert.equal((await request('staff-performance?range=all&status=inactive')).data.rows.length, 1);
    const past = await request('staff-performance?range=custom&from=2000-01-01&to=2000-01-02');
    assert(past.data.rows.every((row: any) => row.score == null && row.completed === 0));
    console.log('PASS: real HTTP authorization, dates, escaped search, staff/role/status filters, pagination, full export, shared earnings, stable individual rank');

    // Reproduce the exact bug: system recorder, real beneficiary, and an already-pruned source.
    const snapshotEntryKey = `${caseId}:identity-fixture:bob example:Initiator`;
    const ledgerId = oid(), historicalSourceId = oid();
    await Ledger.collection.insertOne({ _id: ledgerId, entryKey: snapshotEntryKey, caseId,
      staffKey: 'bob example', staffName: bob.name, systemRole: 'associate' });
    const automatic = { caseId, actorName: 'Automatic activity snapshot', action: 'EARNING_SNAPSHOT_REFRESHED',
      message: 'Snapshot identity fixture', detail: JSON.stringify({ entryKey: snapshotEntryKey, revision: 2 }) };
    const freshSnapshot = await Audit.create(automatic);
    const freshCopy = await Activity.findOne({ sourceId: freshSnapshot._id }).lean();
    assert.equal(String(freshCopy?.staffUserId), String(bob._id));
    assert.equal(freshCopy?.staffName, bob.name);
    assert.equal(freshCopy?.actorName, 'Automatic activity snapshot', 'Original system recorder stays accurate');
    assert(freshCopy?.automated);
    await Activity.collection.insertOne({ sourceId: historicalSourceId, ...automatic, category: 'Administration',
      createdAt: stamp, expiresAt: new Date(Date.now() + 86400000) });
    assert.equal(await Audit.countDocuments({ _id: historicalSourceId }), 0);
    const snapshots = await request(`staff-activity?range=all&teamMemberId=${bob._id}&action=EARNING_SNAPSHOT_REFRESHED&sort=actorName&direction=asc`);
    assert.equal(snapshots.status, 200); assert.equal(snapshots.data.total, 2);
    assert(snapshots.data.rows.every((row: any) => row.staff === bob.name && row.role === 'associate' && row.automated));
    assert.equal((await request(`staff-activity?range=all&teamMemberId=${alice._id}&action=EARNING_SNAPSHOT_REFRESHED`)).data.total, 0,
      'Snapshot staff comes from its ledger event, not the current matter assignee or report viewer');
    const snapshotExport = await request('staff-activity?range=all&action=EARNING_SNAPSHOT_REFRESHED&role=associate&search=Bob&export=true');
    assert.equal(snapshotExport.data.rows.length, 2);
    assert(snapshotExport.data.rows.every((row: any) => row.staffId === String(bob._id)));
    const manualSnapshot = await Audit.create({ ...automatic, actorName: manager.name, actorUserId: manager._id });
    assert.equal(String((await Activity.findOne({ sourceId: manualSnapshot._id }).lean())?.staffUserId), String(manager._id),
      'Manual refresh retains the staff member who performed the action');
    const unknown = await resolveFirmActivityIdentities([{ ...automatic, detail: 'malformed JSON' }]);
    assert.equal(unknown[0]!.staffName, 'Staff not recorded'); assert.equal(unknown[0]!.staffUserId, null);
    const wrongMatter = await resolveFirmActivityIdentities([{ ...automatic, caseId: oid() }]);
    assert.equal(wrongMatter[0]!.staffUserId, null, 'Cross-matter metadata cannot assign another event owner');
    const duplicates = await resolveFirmActivityIdentities([automatic], null,
      [{ _id: oid(), name: bob.name, role: 'associate' }, { _id: oid(), name: bob.name, role: 'associate' }]);
    assert.equal(duplicates[0]!.staffUserId, null, 'Duplicate names are never guessed');
    assert.equal(duplicates[0]!.staffName, bob.name, 'Recorded historical name remains visible');
    await User.collection.updateOne({ _id: bob._id }, { $set: { name: 'Bob Renamed' } });
    assert((await request(`staff-activity?range=all&teamMemberId=${bob._id}&action=EARNING_SNAPSHOT_REFRESHED`)).data.rows.every((row: any) => row.staff === 'Bob Renamed'));
    assert.equal((await request('staff-activity?range=all&action=EARNING_SNAPSHOT_REFRESHED&search=Bob%20Renamed')).data.total, 2);
    await User.collection.updateOne({ _id: bob._id }, { $set: { name: bob.name } });
    const rollback = await mongoose.startSession();
    let rolledBackId: any;
    try {
      rollback.startTransaction();
      const [event] = await Audit.create([automatic], { session: rollback }); rolledBackId = event!._id;
      assert.equal(String((await Activity.findOne({ sourceId: rolledBackId }).session(rollback).lean())?.staffUserId), String(bob._id));
      await rollback.abortTransaction();
      assert.equal(await Activity.countDocuments({ sourceId: rolledBackId }), 0);
    } finally { await rollback.endSession(); }
    const snapshotFixtureIds = [freshSnapshot._id, manualSnapshot._id, historicalSourceId];
    await Activity.deleteMany({ sourceId: { $in: snapshotFixtureIds } });
    await Audit.deleteMany({ _id: { $in: snapshotFixtureIds } });
    await Ledger.deleteOne({ _id: ledgerId });
    console.log('PASS: automatic snapshot names, existing orphaned-copy repair, filters/export, manual actors, renamed staff, ambiguous identities and rollback');

    if (process.argv.includes('--ui')) {
      await Ledger.collection.insertOne({ _id: oid(), entryKey: snapshotEntryKey, caseId, staffKey: 'bob example', staffName: bob.name, systemRole: 'associate' });
      await Audit.create(automatic);
      const { chromium } = await import('playwright');
      const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-background-networking'] });
      try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
        let firmCalls = 0, rankingCalls = 0;
        await context.route('**/*', async route => {
          const req = route.request(), url = new URL(req.url());
          if (url.pathname.startsWith('/api/reports/') || url.pathname === '/api/users/staff') {
            if (url.pathname === '/api/reports/firm') firmCalls++;
            if (url.pathname === '/api/reports/staff-performance') rankingCalls++;
            return route.fulfill({ response: await route.fetch({ url: `${base}${url.pathname}${url.search}` }) });
          }
          if (url.pathname.includes('/api/')) return route.fulfill({ json: url.pathname.endsWith('/notifications/unread-count') ? { unread: 0 } : [] });
          if (req.url().startsWith(base)) return route.continue();
          return route.abort();
        });
        await context.addInitScript(({ token, actor }) => { localStorage.setItem('token', token); localStorage.setItem('user', JSON.stringify(actor)); },
          { token: bearer(manager), actor: { id: String(manager._id), name: manager.name, role: manager.role, email: manager.email } });
        const page = await context.newPage(), errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(`${base}/reports`);
        await page.getByRole('button', { name: 'Staff Activity Trails', exact: true }).click();
        const activity = page.getByRole('region', { name: 'Staff Activity Trails', exact: true });
        await activity.getByText('38 matching records.', { exact: false }).waitFor();
        const automaticRow = activity.locator('tbody tr').filter({ hasText: 'Automatic update' });
        assert.match(await automaticRow.textContent() || '', /Bob Example/);
        assert.doesNotMatch(await automaticRow.textContent() || '', /Automatic activity snapshot|Unlinked user/);
        const calls = firmCalls;
        await activity.getByRole('button', { name: 'Next', exact: true }).click();
        await activity.getByText('26–38 of 38', { exact: true }).waitFor();
        await activity.getByRole('searchbox').fill('Report activity 43');
        await activity.getByText('1 matching records.', { exact: false }).waitFor();
        const download = page.waitForEvent('download');
        await activity.getByRole('button', { name: 'PDF', exact: true }).click();
        assert.match((await download).suggestedFilename(), /Staff_Activity_Trails.*\.pdf$/);
        await page.getByRole('button', { name: 'Performance Rankings', exact: true }).click();
        const ranking = page.getByRole('region', { name: 'Performance Rankings', exact: true });
        await ranking.getByRole('button', { name: 'Alice Example', exact: true }).waitFor();
        await ranking.getByRole('button', { name: 'Alice Example', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByText('Approved work', { exact: true }).waitFor();
        await dialog.getByRole('searchbox').fill('missing work');
        await dialog.getByText('No completed work matches these filters.', { exact: true }).waitFor();
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        const loadedRankingCalls = rankingCalls;
        await page.getByLabel('Team member', { exact: true }).selectOption(String(alice._id));
        await ranking.getByRole('button', { name: 'Alice Example', exact: true }).waitFor();
        assert.equal(await ranking.locator('tbody tr').count(), 1);
        await ranking.getByRole('searchbox').fill('No matching person');
        await ranking.getByText('No staff match these filters.', { exact: true }).waitFor();
        await ranking.getByRole('searchbox').fill('');
        await ranking.getByLabel(/^User status/).selectOption('inactive');
        await ranking.getByText('No staff match these filters.', { exact: true }).waitFor();
        await ranking.getByLabel(/^User status/).selectOption('all');
        await ranking.getByLabel(/^Role/).selectOption('managing_partner');
        await ranking.getByText('No staff match these filters.', { exact: true }).waitFor();
        await ranking.getByLabel(/^Role/).selectOption('');
        await ranking.getByRole('button', { name: 'Alice Example', exact: true }).waitFor();
        assert.equal(rankingCalls, loadedRankingCalls, 'Member, search, status and role filters respond locally without server requests');
        assert.equal(firmCalls, calls, 'New tab filters do not reload unrelated reports');
        const rankingPdf = page.waitForEvent('download');
        await ranking.getByRole('button', { name: 'PDF', exact: true }).click();
        assert.match((await rankingPdf).suggestedFilename(), /Staff_Performance_Rankings.*\.pdf$/);
        const rankingExcel = page.waitForEvent('download');
        await ranking.getByRole('button', { name: 'Excel', exact: true }).click();
        assert.match((await rankingExcel).suggestedFilename(), /Staff_Performance_Rankings.*\.xlsx$/);
        await page.screenshot({ path: path.join(os.tmpdir(), 'firm-staff-performance-desktop.png'), fullPage: true });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => document.documentElement.classList.add('dark'));
        await page.screenshot({ path: path.join(os.tmpdir(), 'firm-staff-performance-mobile.png'), fullPage: true, animations: 'disabled' });
        assert.deepEqual(errors, []);
        console.log('PASS: browser tabs, activity search/pagination/PDF, performance details/search/Escape, member filtering, isolated requests, mobile/dark rendering');
      } finally { await browser.close(); }
    }
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    await mongoose.disconnect(); await replica.stop();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
