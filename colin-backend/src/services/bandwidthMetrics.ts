import type { RequestHandler } from 'express';

// Bounded, process-local totals. Never retain paths, query parameters,
// identifiers, headers, documents or request bodies.
const enabled = () => process.env.BANDWIDTH_METRICS === 'true' ||
  (process.env.RENDER === 'true' && process.env.BANDWIDTH_METRICS !== 'false');
const areas = new Set(['cases', 'case-management', 'dashboard', 'notifications', 'documents',
  'reports', 'workflows', 'invoices', 'tasks', 'client-experience', 'independent-tasks',
  'petty-cash', 'prospects', 'calendar', 'digital-intake', 'billing']);
const http = new Map<string, { requests: number; bytes: number; unchanged: number }>();
let uploadBytes = 0;
let reminderCandidates = 0;
let alreadyQueued = 0;

export const measureResponses: RequestHandler = (req, res, next) => {
  if (enabled()) {
    const socket = req.socket;
    const before = socket.bytesWritten;
    const path = req.path;
    const area = path.split('/')[2] || '';
    const group = path.startsWith('/uploads/') ? 'downloads'
      : path === '/api/cases' ? 'matter-lists'
      : path.startsWith('/api/') && areas.has(area) ? area : 'other';
    res.once('finish', () => {
      const total = http.get(group) || { requests: 0, bytes: 0, unchanged: 0 };
      total.requests++;
      total.bytes += Math.max(0, socket.bytesWritten - before);
      if (res.statusCode === 304) total.unchanged++;
      http.set(group, total);
    });
  }
  next();
};

export function recordDatabaseUpload(bytes: number) {
  if (enabled()) uploadBytes += bytes;
}
export function recordReminderChecks(candidates: number, skipped: number) {
  if (enabled()) { reminderCandidates += candidates; alreadyQueued += skipped; }
}

/** App-to-proxy estimates and workload indicators, not Render billing figures. */
export function startBandwidthSummary() {
  if (!enabled()) return;
  setInterval(() => {
    if (!http.size && !uploadBytes && !reminderCandidates) return;
    console.info('[bandwidth]', JSON.stringify({
      minutes: 15, http: Object.fromEntries(http), gridFsInputBytes: uploadBytes, reminderCandidates, alreadyQueued,
    }));
    http.clear();
    uploadBytes = reminderCandidates = alreadyQueued = 0;
  }, 15 * 60_000).unref();
}
