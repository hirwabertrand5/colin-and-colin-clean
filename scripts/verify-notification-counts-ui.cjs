/** Browser regressions using synthetic responses only. Never connects to the deployed API. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const express = require('../colin-backend/node_modules/express');
const { chromium } = require('../colin-backend/node_modules/playwright');

async function main() {
  const root = path.resolve(__dirname, '..');
  const model = fs.readFileSync(path.join(root, 'colin-backend/src/models/userModel.ts'), 'utf8');
  const roles = [...model.match(/export type UserRole =([\s\S]*?);/)[1].matchAll(/'([^']+)'/g)].map(match => match[1]);
  const app = express();
  app.use(express.static(path.join(root, 'build')));
  app.use((_req, res) => res.sendFile(path.join(root, 'build/index.html')));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-background-networking'] });
    for (const role of roles) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort());
      await page.addInitScript(({ role }) => {
        const id = '111111111111111111111111';
        localStorage.setItem('user', JSON.stringify({ id, name: 'Synthetic Account', email: 'counts@test.invalid', role }));
        localStorage.setItem('token', 'synthetic-offline-token');
        const notifications = Array.from({ length: 300 }, (_, i) => ({
          _id: String(i + 1).padStart(24, '0'), type: i < 8 ? 'TASK_ASSIGNED' : 'EVENT_CHANGED',
          title: `Synthetic alert ${i + 1}`, message: 'Offline count verification', severity: 'info',
          createdAt: new Date(Date.now() - i * 60000).toISOString(),
          isReadBy: i >= 66 && i < 200 ? [id] : [], isOpenedBy: [], link: '/notifications',
        }));
        const state = window.__countFixture = {
          notifications, failCounts: false, failLists: false, delayCategory: false, delayCount: false,
          deferredCategories: [], deferredCounts: [],
          resolveOld() {
            notifications.slice(200).forEach(n => { n.resolvedAt = new Date().toISOString(); n.isReadBy = [id]; n.isOpenedBy = [id]; });
          },
        };
        const original = window.fetch.bind(window);
        window.fetch = async (input, options = {}) => {
          const url = new URL(String(input), location.origin);
          if (!url.pathname.includes('/api/')) return original(input, options);
          const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
          const unread = () => notifications.filter(n => !n.resolvedAt && !n.isReadBy.includes(id)).length;
          if (url.pathname.endsWith('/notifications/unread-count')) {
            if (state.failCounts) return reply({ message: 'Synthetic count failure' }, 500);
            const body = { unread: unread() };
            // Deliberately ignore abort to exercise late responses after cancellation.
            if (state.delayCount) { state.delayCount = false; return new Promise(resolve => state.deferredCounts.push(() => resolve(reply(body)))); }
            return reply(body);
          }
          if (url.pathname.endsWith('/notifications/preferences/me')) return reply({ emailEnabled: true, deadlinesEnabled: true, taskAssignmentsEnabled: true, approvalsEnabled: true, pettyCashLowEnabled: true, taskDueReminderHours: 24, eventReminderHours: [24, 2] });
          if (url.pathname.endsWith('/notifications/read-all')) {
            notifications.forEach(n => { n.isReadBy = [id]; });
            return reply({ message: 'Marked all as read' });
          }
          if (/\/notifications\/[^/]+\/read$/.test(url.pathname)) {
            const n = notifications.find(n => n._id === url.pathname.split('/').at(-2));
            n.isReadBy = [id]; n.isOpenedBy = [id]; return reply(n);
          }
          if (url.pathname.endsWith('/notifications')) {
            if (state.failLists) return reply({ message: 'Synthetic history failure' }, 500);
            const filter = url.searchParams.get('filter') || 'all';
            const selected = notifications.filter(n => filter === 'all' || (filter === 'unread' ? !n.resolvedAt && !n.isReadBy.includes(id) : n.type === filter));
            const pageSize = Number(url.searchParams.get('pageSize') || 50);
            const page = Math.min(Number(url.searchParams.get('page') || 1), Math.max(1, Math.ceil(selected.length / pageSize)));
            const body = JSON.parse(JSON.stringify({ items: selected.slice((page - 1) * pageSize, page * pageSize), unreadCount: unread(), total: selected.length, page, pageSize, hasMore: page * pageSize < selected.length }));
            if (filter === 'TASK_ASSIGNED' && state.delayCategory) {
              state.delayCategory = false;
              return new Promise(resolve => state.deferredCategories.push(() => resolve(reply(body))));
            }
            return reply(body);
          }
          return reply([]);
        };
      }, { role });
      await page.goto(`${base}/notifications`);
      const bell = page.locator('a[title="Notifications"]');
      const expectCount = async count => {
        await page.getByRole('button', { name: `Unread (${count})`, exact: true }).waitFor();
        assert.equal(await bell.getAttribute('aria-label'), `Notifications, ${count} unread`);
        assert.equal((await bell.textContent()).trim(), count > 99 ? '99+' : count > 0 ? String(count) : '');
      };
      await expectCount(166);
      await page.waitForFunction(() => document.querySelectorAll('.notification-item').length === 50);
      assert.equal(await page.locator('.notification-item').count(), 50);
      await page.getByRole('button', { name: 'Task Assigned', exact: true }).click();
      await page.getByText('Showing 1–8 of 8 notifications', { exact: true }).waitFor();
      await expectCount(166);
      await page.getByRole('button', { name: 'Unread (166)', exact: true }).click();
      await page.getByText('Showing 1–50 of 166 notifications', { exact: true }).waitFor();
      await expectCount(166);

      if (role === 'managing_director') {
        await page.getByRole('button', { name: 'All', exact: true }).click();
        await page.getByText('Page 1 of 6', { exact: true }).waitFor();
        for (let n = 2; n <= 6; n++) {
          await page.getByRole('button', { name: 'Next', exact: true }).click();
          await page.getByText(`Page ${n} of 6`, { exact: true }).waitFor();
          await page.getByText(`Synthetic alert ${(n - 1) * 50 + 1}`, { exact: true }).waitFor();
          await expectCount(166);
        }
        await page.getByText('Synthetic alert 300', { exact: true }).waitFor();
        assert(await page.getByRole('button', { name: 'Next', exact: true }).isDisabled());

        await page.evaluate(() => { window.__countFixture.delayCategory = true; window.__countFixture.delayCount = true; });
        await page.getByRole('button', { name: 'Task Assigned', exact: true }).click();
        await page.waitForFunction(() => window.__countFixture.deferredCategories.length === 1);
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await page.waitForFunction(() => window.__countFixture.deferredCounts.length === 1);
        await page.evaluate(() => window.__countFixture.resolveOld());
        await page.getByRole('button', { name: 'Event Updates', exact: true }).click();
        await page.getByText('Showing 1–50 of 292 notifications', { exact: true }).waitFor();
        await expectCount(66);
        await page.evaluate(() => {
          window.__countFixture.deferredCategories.forEach(release => release());
          window.__countFixture.deferredCounts.forEach(release => release());
        });
        // Drain browser promise/render work before checking that old responses were discarded.
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await expectCount(66);
        assert.equal(await page.getByRole('button', { name: 'Event Updates', exact: true }).getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('.notification-item').count(), 50);
        console.log('PASS: Older history is accessible and late list/count responses cannot restore stale totals.');

        await page.evaluate(() => { window.__countFixture.failCounts = true; window.__countFixture.failLists = true; window.dispatchEvent(new Event('focus')); });
        await page.getByRole('button', { name: 'Retry unread count', exact: true }).waitFor();
        await page.getByRole('button', { name: 'Unread', exact: true }).waitFor();
        assert.equal(await bell.getAttribute('aria-label'), 'Notifications, unread count unavailable');
        assert.equal((await bell.textContent()).trim(), '');
        await page.evaluate(() => { window.__countFixture.failCounts = false; window.__countFixture.failLists = false; });
        await page.getByRole('button', { name: 'Retry unread count', exact: true }).click();
        await expectCount(66);
        console.log('PASS: Count failures are visible, hide stale badges and recover through retry.');

        await page.getByRole('button', { name: 'All', exact: true }).click();
        await page.getByText('Page 1 of 6', { exact: true }).waitFor();
        await page.locator('.notification-item').first().getByRole('button', { name: /Open/ }).click();
        await expectCount(65);
        await page.getByRole('button', { name: 'Unread (65)', exact: true }).click();
        await page.getByText('Page 1 of 2', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'Next', exact: true }).click();
        await page.getByText('Page 2 of 2', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'Mark all as read', exact: true }).click();
        await expectCount(0);
        await page.getByText('No notifications found.', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'All', exact: true }).click();
        await page.getByText('Showing 1–50 of 300 notifications', { exact: true }).waitFor();
        for (let n = 2; n <= 6; n++) {
          await page.getByRole('button', { name: 'Next', exact: true }).click();
          await page.getByText(`Page ${n} of 6`, { exact: true }).waitFor();
          await page.getByText(`Synthetic alert ${(n - 1) * 50 + 1}`, { exact: true }).waitFor();
        }
        assert.equal(await page.getByText('Handled · Automatically marked as read and opened', { exact: true }).count(), 50);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForFunction(() => document.querySelector('.app-shell-sidebar').getBoundingClientRect().right <= 1);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
        console.log('PASS: Opening/read-all immediately synchronizes both displays, empty unread pages recover, and handled history remains available on mobile.');
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log(`PASS: Bell and Notification Center stay consistent for all ${roles.length} staff roles using synthetic API fixtures.`);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
