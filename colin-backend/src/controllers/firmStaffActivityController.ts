import type { Response } from 'express';
import { Types } from 'mongoose';
import type { AuthRequest } from '../middleware/authMiddleware';
import Activity, { FirmReportState } from '../models/firmStaffActivityModel';
import User from '../models/userModel';
import Case from '../models/caseModel';
import { firmActivityCutoff, pruneFirmActivity, repairFirmActivityIdentities } from '../services/firmActivityService';
import { reportTimeZone, resolveOptionalReportRange } from '../utils/reportRange';

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export async function getFirmStaffActivity(req: AuthRequest, res: Response) {
  try {
    const now = new Date();
    const period = resolveOptionalReportRange(req.query);
    if (period && 'error' in period) return res.status(400).json({ message: period.error });
    const cutoff = firmActivityCutoff(now);
    const from = new Date(Math.max(+cutoff, period ? +period.from : +cutoff));
    const to = new Date(Math.min(+now, period ? +period.to : +now));
    const memberId = String(req.query.teamMemberId || '');
    if (memberId && !Types.ObjectId.isValid(memberId)) return res.status(400).json({ message: 'Invalid team member.' });
    const users = await User.find().select('_id name role isActive').lean();
    await pruneFirmActivity(now);
    await repairFirmActivityIdentities(users, now);
    const role = String(req.query.role || '');
    const match: any = { createdAt: { $gte: from, $lte: to } };
    if (memberId) match.staffUserId = new Types.ObjectId(memberId);
    if (role) {
      const ids = users.filter(user => user.role === role && (!memberId || String(user._id) === memberId)).map(user => user._id);
      match.staffUserId = { $in: ids };
    }
    if (req.query.category) match.category = String(req.query.category).slice(0, 100);
    if (req.query.action) match.action = String(req.query.action).slice(0, 100);
    const search = String(req.query.search || '').trim().slice(0, 150);
    if (search) {
      const pattern = new RegExp(escape(search), 'i');
      match.$or = [
        ...['staffName', 'actorName', 'message', 'detail', 'action'].map(field => ({ [field]: pattern })),
        { staffUserId: { $in: users.filter(user => pattern.test(user.name)).map(user => user._id) } },
      ];
    }
    const requestedSort = String(req.query.sort);
    const sortField = requestedSort === 'actorName' ? 'staffName' : ['createdAt', 'category', 'action', 'message'].includes(requestedSort) ? requestedSort : 'createdAt';
    const direction = req.query.direction === 'asc' ? 1 : -1;
    const requestedPage = Math.max(1, Math.min(1000000, Number(req.query.page) || 1)) | 0;
    const pageSize = Math.max(1, Math.min(100, Number(req.query.pageSize) || 25)) | 0;
    const total = await Activity.countDocuments(match);
    const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)));
    const exporting = req.query.export === 'true';
    if (exporting && total > 10000) return res.status(400).json({ message: 'Narrow the filters to export at most 10,000 activity records.' });
    const [rows, categories, actions, state] = await Promise.all([
      Activity.find(match).sort({ [sortField]: direction, _id: direction }).collation({ locale: 'en', strength: 2 })
        .skip(exporting ? 0 : (page - 1) * pageSize).limit(exporting ? 10000 : pageSize).lean(),
      Activity.distinct('category', { createdAt: { $gte: cutoff, $lte: now } }),
      Activity.distinct('action', { createdAt: { $gte: cutoff, $lte: now } }),
      FirmReportState.findOne({ key: 'activity' }).lean(),
    ]);
    const caseIds = rows.flatMap(row => row.caseId && String(row.caseId) !== '000000000000000000000000' ? [row.caseId] : []);
    const matters = await Case.find({ _id: { $in: caseIds } }).select('caseNo').lean();
    const references = new Map(matters.map(matter => [String(matter._id), matter.caseNo]));
    const people = new Map(users.map(user => [String(user._id), user]));
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ rows: rows.map(row => ({
      id: String(row._id), staffId: row.staffUserId ? String(row.staffUserId) : null,
      staff: people.get(String(row.staffUserId))?.name || row.staffName || row.actorName,
      role: people.get(String(row.staffUserId))?.role || row.staffRole || null,
      automated: row.automated === true,
      category: row.category, action: row.action, message: row.message, detail: row.detail || '',
      createdAt: row.createdAt, caseId: references.has(String(row.caseId)) ? String(row.caseId) : null,
      matter: references.get(String(row.caseId)) || null,
      independentTaskId: row.independentTaskId ? String(row.independentTaskId) : null,
    })), total, page, pageSize, categories: categories.sort(), actions: actions.sort(),
      roles: [...new Set(users.map(user => user.role))].sort(),
      range: { from, to, cutoff, timeZone: reportTimeZone() }, trackingStartedAt: state?.trackingStartedAt || null,
    });
  } catch (error) {
    console.error('[firm-staff-activity]', error);
    return res.status(500).json({ message: 'Unable to load staff activity. Please try again.' });
  }
}
