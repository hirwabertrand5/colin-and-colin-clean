import User from '../models/userModel';
import Workflow from '../models/workflowInstanceModel';
import Task from '../models/taskModel';
import type { ResolvedReportRange } from '../utils/reportRange';
import { loadStaffProfitabilityInputs } from './staffProfitabilityInputs';

/** Select potential contributing matters in MongoDB before transferring their histories.
 * Keep legacy/missing dates conservatively; the shared engine still decides completion,
 * attribution, timestamps and financial allocation from each matter's full history.
 */
export async function loadStaffPerformanceInputs(period: ResolvedReportRange | null) {
  const completeStep = { $or: [
    { status: /^completed$/i },
    { 'actions.0': { $exists: true }, actions: { $not: { $elemMatch: { done: { $in: [false, null] } } } } },
  ] };
  const completeTask = { $or: [
    { status: /^completed$/i },
    { 'checklist.0': { $exists: true }, checklist: { $not: { $elemMatch: { completed: { $in: [false, null] } } } } },
  ] };
  const window = period ? { $gte: period.from, $lt: period.toExclusive } : null;
  const [workflowIds, taskIds, users] = await Promise.all([
    Workflow.distinct('caseId', window ? { $or: [
      // A completed task may use its corresponding instance step's timestamp.
      { 'steps.completedAt': window },
      { steps: { $elemMatch: { completedAt: { $exists: true, $ne: null, $not: { $type: 'date' } } } } },
      { steps: { $elemMatch: { ...completeStep, completedAt: { $not: { $type: 'date' } } } } },
    ] } : { steps: { $elemMatch: completeStep } }),
    Task.distinct('caseId', { ...completeTask, ...(window ? { $and: [{ $or: [
      { completedAt: window }, { completedAt: { $not: { $type: 'date' } } },
    ] }] } : {}) }),
    User.find().select('_id name role isActive tpaHistory').lean(),
  ]);
  const caseIds = [...new Map([...workflowIds, ...taskIds].filter(Boolean).map(id => [String(id), id])).values()];
  // Deliberately request all history for these matters: older actions determine
  // current fee allocation, frozen TPA and historical ownership inside the window.
  return loadStaffProfitabilityInputs(null, new Date(0), new Date(), { caseIds, users });
}
