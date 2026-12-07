import WorkflowInstance from '../models/workflowInstanceModel';

/** Summarize every active Key Action, including queues beyond the displayed current step. */
export async function withWorkflowPendingCounts(cases: any[]) {
  if (!cases.length) return cases;
  const workflows = await WorkflowInstance.aggregate([
    { $match: { caseId: { $in: cases.map(matter => matter._id) } } },
    { $project: { caseId: 1, steps: { $filter: {
      input: '$steps', as: 'step', cond: { $ne: ['$$step.archivedFromTemplate', true] },
    } } } },
    { $project: { caseId: 1,
      review: { $size: { $filter: { input: '$steps', as: 'step', cond: { $eq: ['$$step.status', 'Awaiting Review'] } } } },
      approval: { $size: { $filter: { input: '$steps', as: 'step', cond: { $and: [
        { $not: [{ $ifNull: ['$$step.approvedAt', false] }] },
        { $or: [
          { $eq: ['$$step.status', 'Awaiting Approval'] },
          { $and: [{ $eq: ['$$step.status', 'Completed'] }, { $eq: ['$$step.completionBasis', 'review'] }] },
        ] },
      ] } } } },
    } },
  ]);
  const pending = new Map(workflows.map(workflow => [String(workflow.caseId), { review: workflow.review, approval: workflow.approval }]));
  return cases.map(matter => ({ ...matter, workflowPending: pending.get(String(matter._id)) || { review: 0, approval: 0 } }));
}
