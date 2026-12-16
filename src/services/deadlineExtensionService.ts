import { navigationFetch as fetch } from './navigationRequest';
import type { WorkflowInstance } from './workflowInstanceService';
export { canAmendMatterDeadlines, EXTENSION_RISK_STATEMENT } from '../../colin-backend/src/utils/deadlineAmendmentPolicy';

export type DeadlineExtensionRequest = {
  _id: string; caseId: string; stepKey: string; stepTitle: string; matterName: string; caseNo: string;
  requesterId: string; requesterName: string; previousDueAt: string; proposedDueAt: string; reason: string;
  riskStatement: string; riskConfirmedAt: string; createdAt: string;
  status: 'pending' | 'approved' | 'rejected' | 'applied' | 'superseded'; active: boolean; isStale: boolean;
  decidedByName?: string; decidedAt?: string; decisionReason?: string; appliedByName?: string; appliedAt?: string;
};

async function request<T>(path: string, body?: object): Promise<T> {
  const response = await fetch(`${import.meta.env.VITE_API_URL}/workflows${path}`, {
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : { cache: 'no-store' as const }),
    headers: { Authorization: `Bearer ${localStorage.getItem('token')}`, 'Content-Type': 'application/json' },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || 'Unable to update the extension request.');
  return data;
}
const actionPath = (caseId: string, stepKey: string) => `/cases/${caseId}/steps/${encodeURIComponent(stepKey)}/deadline-requests`;
export const listDeadlineExtensions = (caseId: string) => request<DeadlineExtensionRequest[]>(`/cases/${caseId}/deadline-requests`);
export const sendDeadlineExtension = (caseId: string, stepKey: string, body: { reason: string; newDueAt: string; riskConfirmed: boolean }) => request<DeadlineExtensionRequest>(actionPath(caseId, stepKey), body);
export const decideDeadlineExtension = (item: DeadlineExtensionRequest, body: { decision: 'apply' | 'grant' | 'reject'; reason: string; riskConfirmed: boolean }) => request<{ request: DeadlineExtensionRequest; workflow: WorkflowInstance }>(`${actionPath(item.caseId, item.stepKey)}/${item._id}/decision`, body);
export const applyApprovedDeadlineExtension = (item: DeadlineExtensionRequest) => request<{ request: DeadlineExtensionRequest; workflow: WorkflowInstance }>(`${actionPath(item.caseId, item.stepKey)}/${item._id}/apply`, {});
