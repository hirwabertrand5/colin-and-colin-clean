/** Production UI with synthetic responses only; never connects to a deployed API. */
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const express = require('../colin-backend/node_modules/express');
const { chromium } = require('../colin-backend/node_modules/playwright');

async function main() {
  const app = express();
  app.use(express.static(path.resolve(__dirname, '../build')));
  app.use((_req, res) => res.sendFile(path.resolve(__dirname, '../build/index.html')));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-background-networking'] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
    await page.addInitScript(() => {
      localStorage.setItem('user', JSON.stringify({ id: '111111111111111111111111', name: 'Janviere', role: 'executive_assistant', email: 'petty@test.invalid' }));
      localStorage.setItem('token', 'synthetic-offline-token');
      const state = window.__pettyFixture = { failFund: '', delayFund: '', pending: {}, requests: {} };
      const hasActive = localStorage.getItem('fixture-no-active') !== 'true';
      const funds = Array.from({ length: 9 }, (_, i) => ({
        _id: `fund-${i}`, name: i === 0 ? 'November 2026' : i === 1 ? 'October 2026' : `Historical fund ${i + 1}`,
        currency: 'RWF', initialAmount: i === 1 ? 5000000 : 1000000,
        spentAmount: i === 0 ? 90000 : i === 1 ? 70000 : i === 2 ? 0 : 1000,
        remainingAmount: i === 0 ? 910000 : i === 1 ? 4930000 : i === 2 ? 1000000 : 999000,
        status: i === 0 && hasActive ? 'active' : 'closed', lowBalancePercent: 20,
        createdByName: 'Janviere', createdAt: '2026-11-01T09:00:00.000Z', topUps: [],
      }));
      const original = window.fetch.bind(window);
      window.fetch = async (input, options) => {
        const url = new URL(String(input), location.origin);
        if (!url.pathname.includes('/api/')) return original(input, options);
        const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
        if (url.pathname.endsWith('/petty-cash/funds/active')) return reply(hasActive ? funds[0] : null);
        if (url.pathname.endsWith('/petty-cash/funds')) return reply(funds);
        const match = url.pathname.match(/\/petty-cash\/funds\/(fund-\d+)\/expenses$/);
        if (match) {
          const id = match[1], i = Number(id.split('-')[1]);
          state.requests[id] = (state.requests[id] || 0) + 1;
          if (state.failFund === id) return reply({ message: 'Synthetic ledger failure' }, 503);
          const rows = Array.from({ length: i === 1 ? 70 : i === 2 ? 0 : 1 }, (_, n) => ({
            _id: `${id}-expense-${n}`, fundId: id, date: '2026-10-18',
            title: i === 0 ? 'Active expense' : i === 1 ? `October expense ${n + 1}` : `Expense for ${id}`,
            amount: i === 0 ? 100000 : 1000, refundAmount: i === 0 ? 10000 : 0,
            receivedByUserId: 'recipient', createdByName: 'Janviere', chargeType: 'internal', receiptUrls: [],
          }));
          if (state.delayFund === id) return new Promise(resolve => { state.pending[id] = () => resolve(reply(rows)); });
          return reply(rows);
        }
        if (url.pathname.endsWith('/users')) return reply([{ _id: 'recipient', name: 'Ledger Recipient', role: 'executive_assistant', isActive: true }]);
        if (url.pathname.endsWith('/notifications/unread-count')) return reply({ unread: 0 });
        if (url.pathname.endsWith('/notifications/preferences/me')) return reply({ emailEnabled: true });
        return reply([]);
      };
    });
    await page.goto(`${origin}/petty-cash`);
    const row = name => page.getByRole('button', { name: `View ledger for ${name}`, exact: true });
    const pdf = name => page.getByRole('button', { name: `Download PDF for ${name}`, exact: true });
    const dialog = page.getByRole('dialog');
    const close = async () => {
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
    };
    const downloadBytes = async download => {
      const chunks = [];
      for await (const chunk of await download.createReadStream()) chunks.push(chunk);
      return Buffer.concat(chunks);
    };
    await row('Historical fund 9').waitFor();
    assert.equal(await page.getByRole('button', { name: /^View ledger for/ }).count(), 9);
    await row('November 2026').click();
    await dialog.getByText('Active expense', { exact: true }).waitFor();
    await dialog.getByText('Ledger Recipient', { exact: true }).waitFor();
    assert.equal(await dialog.getByText('RWF 910,000', { exact: true }).count(), 1);
    assert.equal(await dialog.getByText('RWF 90,000', { exact: true }).count(), 2);
    assert.equal(await page.evaluate(() => window.__pettyFixture.requests['fund-0']), 1);
    await page.keyboard.press('Tab');
    assert(await dialog.evaluate(node => node.contains(document.activeElement)));
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert(await row('November 2026').evaluate(node => node === document.activeElement));
    console.log('PASS: All nine funds, immediate active ledger, refunds, focus trapping and Escape dismissal.');

    await page.evaluate(() => { window.__pettyFixture.delayFund = 'fund-1'; });
    await row('October 2026').click();
    await dialog.getByRole('status').waitFor();
    assert(await dialog.getByRole('button', { name: 'Download PDF', exact: true }).isDisabled());
    await page.waitForFunction(() => !!window.__pettyFixture.pending['fund-1']);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await row('Historical fund 3').click();
    await dialog.getByText('No expenses recorded in this fund cycle.').waitFor();
    await page.evaluate(() => { window.__pettyFixture.delayFund = ''; window.__pettyFixture.pending['fund-1'](); });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await dialog.getByText('October expense 1', { exact: true }).count(), 0);
    const emptyDownload = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download PDF', exact: true }).click();
    assert((await downloadBytes(await emptyDownload)).toString('latin1').startsWith('%PDF-'));
    await close();
    console.log('PASS: Loading feedback, empty-fund PDF and protection against late responses from another fund.');

    await page.evaluate(() => { window.__pettyFixture.failFund = 'fund-3'; });
    await row('Historical fund 4').click();
    await dialog.getByRole('alert').filter({ hasText: 'Synthetic ledger failure' }).waitFor();
    assert(await dialog.getByRole('button', { name: 'Download PDF', exact: true }).isDisabled());
    await page.evaluate(() => { window.__pettyFixture.failFund = ''; });
    await dialog.getByRole('button', { name: 'Retry loading ledger', exact: true }).click();
    await dialog.getByText('Expense for fund-3', { exact: true }).waitFor();
    await close();

    await page.evaluate(() => { window.__pettyFixture.failFund = 'fund-1'; });
    await pdf('October 2026').click();
    await page.getByRole('alert').filter({ hasText: 'Synthetic ledger failure' }).waitFor();
    assert.equal(await dialog.count(), 0);
    await page.evaluate(() => { window.__pettyFixture.failFund = ''; window.__pettyFixture.delayFund = 'fund-1'; });
    const before = await page.evaluate(() => window.__pettyFixture.requests['fund-1']);
    const directDownload = page.waitForEvent('download');
    await pdf('October 2026').click();
    await page.waitForFunction(before => window.__pettyFixture.requests['fund-1'] === before + 1 && !!window.__pettyFixture.pending['fund-1'], before);
    assert(await pdf('October 2026').isDisabled());
    await pdf('October 2026').evaluate(node => node.click());
    assert.equal(await page.evaluate(() => window.__pettyFixture.requests['fund-1']), before + 1);
    await page.evaluate(() => { window.__pettyFixture.delayFund = ''; window.__pettyFixture.pending['fund-1'](); });
    const download = await directDownload;
    assert.equal(download.suggestedFilename(), 'October_2026_ledger.pdf');
    const contents = (await downloadBytes(download)).toString('latin1');
    assert(contents.startsWith('%PDF-'));
    assert(contents.includes('October expense 1') && contents.includes('October expense 70'));
    assert(contents.includes('RWF 4,930,000') && !contents.includes('Active expense'));
    assert((contents.match(/\/Type \/Page\b/g) || []).length > 1);
    assert.equal(await dialog.count(), 0);
    console.log('PASS: Ledger/PDF failure recovery, duplicate-click protection and correct multipage PDF without opening a modal.');

    await row('October 2026').click();
    await dialog.getByText('October expense 70', { exact: true }).waitFor();
    const excelDownload = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export Excel', exact: true }).click();
    assert.equal((await excelDownload).suggestedFilename(), 'October_2026.xlsx');
    await close();
    await row('Historical fund 3').click();
    await dialog.getByText('No expenses recorded in this fund cycle.').waitFor();
    await page.mouse.click(4, 4);
    await dialog.waitFor({ state: 'hidden' });
    console.log('PASS: Existing Excel export and click-outside dismissal.');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await row('October 2026').click();
    await dialog.getByText('October expense 70', { exact: true }).waitFor();
    const bounds = await dialog.boundingBox();
    assert(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 391 && bounds.y + bounds.height <= 845);
    assert.equal(await dialog.evaluate(node => getComputedStyle(node).animationName), 'none');
    assert(await dialog.locator('.petty-cash-ledger-table').evaluate(node => node.scrollWidth > node.clientWidth));
    const screenshot = path.join(os.tmpdir(), 'petty-cash-ledger-mobile.png');
    await page.screenshot({ path: screenshot });
    await close();
    await page.evaluate(() => localStorage.setItem('fixture-no-active', 'true'));
    await page.reload();
    await page.getByText('No active petty cash fund', { exact: true }).waitFor();
    await row('Historical fund 9').click();
    await dialog.getByText('Expense for fund-8', { exact: true }).waitFor();
    assert.equal(await dialog.getByRole('heading', { name: 'Historical fund 9', exact: true }).count(), 1);
    await close();
    assert.equal(await page.getByRole('button', { name: /^Download PDF for/ }).count(), 9);
    assert.deepEqual(errors, []);
    console.log('PASS: Mobile dialog, dark mode, reduced motion and closed-only history; no browser errors.');
    console.log(`Mobile screenshot: ${screenshot}`);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
