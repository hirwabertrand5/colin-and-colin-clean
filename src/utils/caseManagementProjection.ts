import type { CaseManagementState, CaseManagementStep } from '../services/caseManagementService';

export type PendingCaseManagementAction = {
  kind: 'review' | 'approval' | 'approve';
  stepKey: string;
  at: string;
};

/** Provisional display only. Permissions, earnings and durable state stay server-owned. */
export function projectCaseManagement(state: CaseManagementState, pending: Iterable<PendingCaseManagementAction>): CaseManagementState {
  const byStep = new Map<string, PendingCaseManagementAction>();
  for (const action of pending) byStep.set(action.stepKey, action);
  if (!byStep.size) return state;
  const scored = typeof state.qualityScore === 'number' && Number.isFinite(state.qualityScore) && state.qualityScore >= 0 && state.qualityScore <= 100;
  const steps = state.steps.map((step): CaseManagementStep => {
    const action = byStep.get(step.stepKey);
    if (!action) return step;
    if (action.kind === 'review' && step.status === 'Done') {
      return { ...step, status: 'Awaiting Review', submittedAt: action.at,
        ...(step.correctionRequest && !step.correctionRequest.resolvedAt
          ? { correctionRequest: { ...step.correctionRequest, resolvedAt: action.at } } : {}) };
    }
    if (action.kind === 'approval' && step.status === 'Awaiting Review') {
      return { ...step, status: scored ? 'Completed' : 'Awaiting Approval', reviewedAt: action.at,
        ...(scored ? { completionBasis: 'review', completedAt: action.at, doneAt: step.doneAt || step.submittedAt || action.at } : {}) };
    }
    if (action.kind === 'approve' && !step.approvedAt &&
        (step.status === 'Awaiting Approval' || (step.status === 'Completed' && step.completionBasis === 'review'))) {
      return { ...step, status: 'Completed', approvedAt: action.at, completedAt: step.completedAt || action.at,
        completionBasis: step.completionBasis || 'approval', doneAt: step.doneAt || action.at };
    }
    return step;
  });
  return { ...state, steps };
}
