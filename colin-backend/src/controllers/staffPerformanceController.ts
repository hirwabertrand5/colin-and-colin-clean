import type { Response } from 'express';
import { Types } from 'mongoose';
import type { AuthRequest } from '../middleware/authMiddleware';
import Document from '../models/documentModel';
import Prospect from '../models/prospectModel';
import ClientReport from '../models/clientReportModel';
import WorkflowTemplate from '../models/workflowTemplateModel';
import IndependentTask from '../modules/independentTasks/models/independentTaskModel';
import { buildCollectedKeyActionRows } from './firmReportsController';
import { loadStaffPerformanceInputs } from '../services/staffPerformanceInputs';
import { readFinanceCache } from '../services/financeReadCache';
import { buildStaffPerformance, rankStaffPerformance } from '../services/staffPerformanceService';
import { buildRoleByName } from '../utils/workflowPercentages';
import { reportTimeZone, resolveOptionalReportRange } from '../utils/reportRange';

export async function getStaffPerformance(req: AuthRequest, res: Response) {
  try {
    const period = resolveOptionalReportRange(req.query);
    if (period && 'error' in period) return res.status(400).json({ message: period.error });
    const member = String(req.query.teamMemberId || '');
    if (member && !Types.ObjectId.isValid(member)) return res.status(400).json({ message: 'Invalid team member.' });
    const comparison = req.query.comparison === 'all' ? 'all' : 'role';
    const key = `staff-performance:${period?.fromISO || 'all'}:${period?.toISO || 'all'}:${reportTimeZone()}`;
    const load = async () => {
      const dateMatch = period ? { createdAt: { $gte: period.from, $lt: period.toExclusive } } : {};
      const [inputs, independent, docs, prospects, reports] = await Promise.all([
        loadStaffPerformanceInputs(period),
        IndependentTask.find({ status: { $in: ['Completed', 'Closed'] }, completedAt: period ? { $gte: period.from, $lt: period.toExclusive } : { $ne: null } })
          .select('taskNumber title relatedMatterId caseRole keyActionKeys assignee assigneeUserId startDate dueDate completedAt assignmentHistory').lean(),
        Document.aggregate([{ $match: dateMatch }, { $group: { _id: '$uploadedBy', count: { $sum: 1 } } }]),
        Prospect.aggregate([{ $match: dateMatch }, { $group: { _id: '$createdBy', count: { $sum: 1 } } }]),
        ClientReport.aggregate([{ $match: { ...dateMatch, status: 'Sent', trigger: 'manual' } }, { $group: { _id: { id: '$generatedByUserId', name: '$generatedBy' }, count: { $sum: 1 } } }]),
      ]);
      const [matters, tasks, users, templates, instances, paid] = inputs;
      const templateIds = new Set(templates.map((template: any) => String(template._id)));
      const missing = instances.map((instance: any) => instance.templateId).filter((id: any) => id && !templateIds.has(String(id)));
      if (missing.length) templates.push(...await WorkflowTemplate.find({ _id: { $in: missing } }).select('_id stages steps').lean());
      const tasksByCaseId = new Map<string, any[]>();
      for (const task of tasks) { const id = String(task.caseId); const group = tasksByCaseId.get(id) || []; group.push(task); tasksByCaseId.set(id, group); }
      const collections = new Map(paid.map((item: any) => [String(item._id), item.total]));
      const keyActions = buildCollectedKeyActionRows({ matters, tasksByCaseId,
        templatesById: new Map(templates.map((template: any) => [String(template._id), template])),
        instancesByCaseId: new Map(instances.map((instance: any) => [String(instance.caseId), instance])),
        paidInvoicesByCaseId: collections, historicalCollectedByCaseId: collections,
        roleByName: buildRoleByName(users), fromDate: null, toDate: null, selectedMemberName: null,
      });
      const operations = [
        ...docs.map(item => ({ type: 'documents', userId: item._id, name: item._id, count: item.count })),
        ...prospects.map(item => ({ type: 'prospects', userId: item._id, count: item.count })),
        ...reports.map(item => ({ type: 'clientReports', userId: item._id?.id, name: item._id?.name, count: item.count })),
      ];
      return { ...buildStaffPerformance({ users, keyActions, independentTasks: independent, operations, period }), asOf: new Date().toISOString() };
    };
    // Manual refresh explicitly bypasses the short shared read cache.
    const snapshot = await readFinanceCache(key, load, req.query.refresh === 'true');
    // Comparison changes reuse the same financial snapshot; normalization is inexpensive.
    const result = comparison === 'all' ? { ...snapshot, rows: rankStaffPerformance(snapshot.rows, comparison) } : snapshot;
    const role = String(req.query.role || '');
    const status = String(req.query.status || 'all');
    const search = String(req.query.search || '').trim().toLowerCase().slice(0, 150);
    const includeWork = req.query.includeWork === 'true' && !!member;
    const rows = result.rows.filter(row => (!member || row.id === member) && (!role || row.role === role)
      && (status === 'all' || row.isActive === (status === 'active'))
      && (!search || `${row.name} ${row.role.replace(/_/g, ' ')}`.toLowerCase().includes(search)));
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ...result, rows: rows.map(({ work, ...row }) => ({ ...row, ...(includeWork ? { work } : {}) })),
      totalUsers: result.rows.length, rankedUsers: result.rows.filter(row => row.rank != null).length,
      roles: [...new Set(result.rows.map(row => row.role))].sort(), comparison,
      range: { from: period?.fromISO || null, to: period?.toISO || null, timeZone: reportTimeZone() },
    });
  } catch (error) {
    console.error('[staff-performance]', error);
    return res.status(500).json({ message: 'Unable to calculate staff performance. Please try again.' });
  }
}
