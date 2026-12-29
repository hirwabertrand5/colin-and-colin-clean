import assert from 'node:assert/strict';
import { startVisibleRefresh } from '../src/services/visibleRefresh.ts';
import { navigationFetch, prepareNavigationRequest, clearNavigationRequests, getDataRevision, subscribeDataChanges } from '../src/services/navigationRequest.ts';

const native = globalThis.fetch;
// Simulate browser visibility without waiting for real 30-second intervals.
const intervals = new Map();
let timerId = 0;
globalThis.window = Object.assign(new EventTarget(), {
  setInterval(fn, delay) { assert.equal(delay, 30000); intervals.set(++timerId, fn); return timerId; },
  clearInterval(id) { intervals.delete(id); },
});
globalThis.document = Object.assign(new EventTarget(), { hidden: false });
try {
  let refreshes = 0;
  const stop = startVisibleRefresh(() => refreshes++);
  assert.equal(intervals.size, 1);
  const tick = [...intervals.values()][0];
  tick();
  assert.equal(refreshes, 1);
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(intervals.size, 0);
  tick(); // A previously queued callback may still run after clearInterval.
  window.dispatchEvent(new Event('focus'));
  assert.equal(refreshes, 1);
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
  assert.equal(refreshes, 2);
  assert.equal(intervals.size, 1);
  window.dispatchEvent(new Event('focus'));
  assert.equal(refreshes, 3, 'A separate focus must still recheck the current data');
  stop();
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(refreshes, 3);
  assert.equal(intervals.size, 0);
  console.log('PASS: foreground interval, hidden-tab suspension, one catch-up refresh and cleanup.');
} finally {
  delete globalThis.document;
  delete globalThis.window;
}
const auth = { headers: { Authorization: 'Bearer account-a' } };
let calls = 0;
let version = 1;
let fail = false;
let release;
let delayed = false;
let forbidden = false;
globalThis.fetch = async (_url, init) => {
  calls++;
  if (forbidden) return Response.json({ message: 'Forbidden' }, { status: 403 });
  const captured = version;
  if (init?.method === 'POST') { version++; return Response.json({ saved: true }); }
  if (delayed) { delayed = false; await new Promise(resolve => { release = resolve; }); }
  if (fail) { fail = false; throw new Error('offline'); }
  return Response.json({ version: captured });
};
try {
  await prepareNavigationRequest('https://api.invalid/cases?b=2&a=1', auth);
  assert.deepEqual(await (await navigationFetch('https://api.invalid/cases?a=1&b=2', auth)).json(), { version: 1 });
  assert.equal(calls, 1, 'Navigation consumes one prepared response');
  await navigationFetch('https://api.invalid/cases?a=1&b=2', auth);
  assert.equal(calls, 2, 'Subsequent reads stay fresh');
  delayed = true;
  const first = navigationFetch('https://api.invalid/tasks', auth);
  const second = navigationFetch('https://api.invalid/tasks', auth);
  release();
  assert.deepEqual(await (await first).json(), await (await second).json(), 'Concurrent callers have independently readable bodies');
  assert.equal(calls, 3);
  await prepareNavigationRequest('https://api.invalid/cases', auth);
  await navigationFetch('https://api.invalid/tasks', { ...auth, method: 'POST' });
  assert.deepEqual(await (await navigationFetch('https://api.invalid/cases', auth)).json(), { version: 2 }, 'Writes invalidate prepared data');
  delayed = true;
  const preparing = prepareNavigationRequest('https://api.invalid/late', auth);
  const waiting = navigationFetch('https://api.invalid/late', auth);
  await navigationFetch('https://api.invalid/tasks', { ...auth, method: 'POST' });
  release();
  await preparing;
  assert.equal((await (await waiting).json()).version, 3, 'A response started before a write cannot repopulate the cache');
  fail = true;
  await prepareNavigationRequest('https://api.invalid/retry', auth);
  assert.equal((await (await navigationFetch('https://api.invalid/retry', auth)).json()).version, 3);
  await prepareNavigationRequest('https://api.invalid/private', auth);
  const beforeAccount = calls;
  await navigationFetch('https://api.invalid/private', { headers: { Authorization: 'Bearer account-b' } });
  assert.equal(calls, beforeAccount + 1, 'Account changes never reuse another account’s response');
  await prepareNavigationRequest('https://api.invalid/fresh', auth);
  const beforeNoStore = calls;
  await navigationFetch('https://api.invalid/fresh', { ...auth, cache: 'no-store' });
  assert.equal(calls, beforeNoStore + 1, 'No-store reads bypass preparation');
  const revision = getDataRevision();
  let notifications = 0;
  const unsubscribe = subscribeDataChanges(() => notifications++);
  forbidden = true;
  await navigationFetch('https://api.invalid/unrelated-poll', auth);
  assert.equal(getDataRevision(), revision, 'A forbidden polling read must not restart every open report');
  assert.equal(notifications, 0);
  forbidden = false;
  await navigationFetch('https://api.invalid/tasks', { ...auth, method: 'POST' });
  assert(getDataRevision() > revision, 'Successful writes still invalidate report data');
  assert(notifications > 0);
  unsubscribe();
  clearNavigationRequests();
  console.log('PASS: speculative reads, concurrent body isolation, fresh repeat reads, write invalidation, late-response races, retries, account separation, and no-store behavior.');
} finally { globalThis.fetch = native; clearNavigationRequests(); }
