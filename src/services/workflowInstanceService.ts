import { navigationFetch as fetch } from './navigationRequest';
import { shareRequest } from './sharedRequest';
import type { CarriedWorkTiming } from '../utils/workflowWorkTime';

const API_URL = import.meta.env.VITE_API_URL;
const getToken = () => localStorage.getItem('token');

export type WorkflowInstance = {
  _id: string;
  caseId: string;
  templateId: string;
  status: 'Active' | 'Completed';
  currentStepKey?: string;
  steps: Array<{
    stepKey: string;
    title: string;
    stageKey: string;
    order: number;
    /** Authoritative stage position (absent on legacy instances — falls back to `order`). */
    stageOrder?: number;
    /**
     * True when this Key Action was added directly on this case (Overview tab)
     * rather than defined by the workflow template. Custom Key Actions live
     * only on the case, never on the template.
     */
    custom?: boolean;
    addedFromIndependentTask?: boolean;
    sourceIndependentTaskId?: string;
    /**
     * True when a template-defined Key Action was edited on this case only
     * (title / stage / position / percentage). The template is never touched;
     * the override follows the normal Key Action lifecycle.
     */
    overridden?: boolean;
    /** Within-stage position of a custom Key Action (mirrors `order` for custom steps). */
    customOrder?: number;
    status: 'Not Started' | 'In Progress' | 'Done' | 'Awaiting Review' | 'Awaiting Approval' | 'Completed';
    startAt?: string;
    dueAt?: string;
    completedAt?: string;
    completionBasis?: 'review' | 'approval';
    approvedAt?: string;
    /** Case Management: when the Initiator submitted the completed work for review. */
    submittedAt?: string;
    /** Case Management: when the Reviewer reviewed the work and requested approval. */
    reviewedAt?: string;
    /** Set the moment the assigned member ticked the work as done (freezes the deadline clock). */
    doneAt?: string;
    carriedWork?: CarriedWorkTiming;
    extensionHistory?: AmendmentRecord[];

    actions?: Array<{
      text: string;
      done: boolean;
      doneAt?: string;
    }>;

    slaMinutes?: number;
    slaText?: string;

    responsibleRole?: string;

    stageTitle?: string;
    stagePercentage?: number;
    percentage?: number;

    outputs: Array<{
      key: string;
      name: string;
      required: boolean;
      category?: string;
      documentId?: string;
      uploadedAt?: string;
    }>;
  }>;
};

export const getWorkflowForCase = (caseId: string): Promise<WorkflowInstance> => {
  const token = getToken();
  return shareRequest(`workflow:${caseId}:${token}`, async () => {
  const res = await fetch(`${API_URL}/workflows/cases/${caseId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to load workflow');
  return res.json();
  });
};

export type CaseStagePercent = {
  stageKey: string;
  title: string;
  percentage: number;
  completedSteps: number;
  totalSteps: number;
};

export type CaseTeamEarnedFee = {
  pendingQualityActions?: number;
  key: string;
  role: string;
  name: string;
  userRole: string | null;
  tpaPercent: number;
  /** Where the TPA came from: the user record, the label itself, or nowhere. */
  tpaSource?: 'user-record' | 'role-label' | 'none';
  timelinessScore: number | null;
  qualityScore: number | null;
  taskFeeCollected: number;
  earnedFee: number | null;
  isCurrentAssignment?: boolean;
  assignmentStartedAt?: string | null;
  keyActionKeys?: string[];
  completedKeyActions?: number;
  performedKeyActions?: number;
  independentTaskIds?: string[];
  isIndependentContributor?: boolean;
};

export type CaseEarnedFees = {
  contractValue: number;
  currency: string;
  completedPercent: number;
  completedValue?: number;
  collectedAmount?: number;
  eligibleCollectedValue?: number;
  completedKeyActions?: number;
  keyActions?: Array<{
    key: string;
    title: string;
    percentage: number | null;
    resolvedPercentage: number;
    progressValue: number;
    coveredValue: number;
    completed: boolean;
  }>;
  missingKeyActionPercentages?: Array<{ key: string; title: string }>;
  earnedValue: number;
  stages: CaseStagePercent[];
  team: CaseTeamEarnedFee[];
  /** Matter-level Quality Score entered through Case Management. */
  qualityScore?: number | null;
  qualityScoredBy?: string | null;
  qualityScoredAt?: string | null;
  /** Sum of the staff earned fees that could actually be computed (null until available). */
  staffEarnedTotal?: number | null;
  /** Eligible collected value remaining after staff earned fees. */
  firmFee?: number;
};

export const getCaseEarnedFees = async (caseId: string): Promise<CaseEarnedFees> => {
  const res = await fetch(`${API_URL}/workflows/cases/${caseId}/earned-fees`, {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to load earned fees');
  return res.json();
};

export const completeWorkflowStep = async (caseId: string, stepKey: string): Promise<WorkflowInstance> => {
  const res = await fetch(`${API_URL}/workflows/cases/${caseId}/steps/${stepKey}/complete`, {
    method: 'POST',
    keepalive: true,
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to complete step');
  return res.json();
};

export const reopenWorkflowStep = async (caseId: string, stepKey: string): Promise<WorkflowInstance> => {
  const res = await fetch(`${API_URL}/workflows/cases/${caseId}/steps/${stepKey}/reopen`, {
    method: 'POST',
    keepalive: true,
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to reopen step');
  return res.json();
};

export const extendWorkflowStepDeadline = async (
  caseId: string,
  stepKey: string,
  extendDays: number,
  reason?: string
): Promise<WorkflowInstance> => {
  const res = await fetch(`${API_URL}/workflows/cases/${caseId}/steps/${stepKey}/extend-deadline`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
    },
    body: JSON.stringify({ extendDays, reason }),
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to amend deadline');
  return res.json();
};

export type DeadlineAmendmentMode = 'standard' | 'fixed';

export type AmendmentRecord = {
  previousDueAt?: string;
  newDueAt?: string;
  days: number;
  reason?: string;
  grantedBy?: string;
  grantedAt?: string;
  mode?: DeadlineAmendmentMode;
  revoked?: boolean;
  revokedBy?: string;
  revokedAt?: string;
  revokeReason?: string;
};

export const amendWorkflowStepDeadline = async (
  caseId: string,
  stepKey: string,
  newDueAt: string,
  reason?: string,
  mode?: DeadlineAmendmentMode
): Promise<WorkflowInstance> => {
  const res = await fetch(`${API_URL}/workflows/cases/${caseId}/steps/${stepKey}/extend-deadline`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
    },
    body: JSON.stringify({ newDueAt, reason, ...(mode ? { mode } : {}) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || 'Failed to amend deadline');
  return data;
};

export const revokeWorkflowStepDeadlineAmendment = async (
  caseId: string,
  stepKey: string,
  index: number,
  reason?: string
): Promise<WorkflowInstance> => {
  const res = await fetch(`${API_URL}/workflows/cases/${caseId}/steps/${stepKey}/amendments/${index}/revoke`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
    },
    body: JSON.stringify({ ...(reason ? { reason } : {}) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || (data.conflicts ? `Revocation conflicts: ${data.conflicts.join(', ')}` : 'Failed to revoke amendment'));
  return data;
};

export const toggleWorkflowStepAction = async (
  caseId: string,
  stepKey: string,
  index: number,
  autoComplete?: boolean
): Promise<WorkflowInstance> => {
  const res = await fetch(`${API_URL}/workflows/cases/${caseId}/steps/${stepKey}/actions/${index}/toggle`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
    },
    body: JSON.stringify({ autoComplete: autoComplete !== false }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || 'Failed to update key action');
  return data;
};

export const addWorkflowStep = async (caseId: string, step: any): Promise<WorkflowInstance> => {
  const res = await fetch(`${API_URL}/workflows/cases/${caseId}/steps`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
    },
    body: JSON.stringify(step),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || 'Failed to add workflow step');
  return data;
};

export const updateWorkflowStep = async (caseId: string, stepKey: string, patch: any): Promise<WorkflowInstance> => {
  const res = await fetch(`${API_URL}/workflows/cases/${caseId}/steps/${stepKey}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
    },
    body: JSON.stringify(patch),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || 'Failed to update workflow step');
  return data;
};

export const deleteWorkflowStep = async (caseId: string, stepKey: string): Promise<WorkflowInstance> => {
  const res = await fetch(`${API_URL}/workflows/cases/${caseId}/steps/${stepKey}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || 'Failed to delete workflow step');
  return data;
};

export const addWorkflowStepAction = async (
  caseId: string,
  stepKey: string,
  text: string,
  position?: number
): Promise<WorkflowInstance> => {
  const res = await fetch(`${API_URL}/workflows/cases/${caseId}/steps/${stepKey}/actions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
    },
    body: JSON.stringify({ text, ...(typeof position === 'number' ? { position } : {}) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || 'Failed to add key action');
  return data;
};

export const updateWorkflowStepAction = async (
  caseId: string,
  stepKey: string,
  index: number,
  patch: any
): Promise<WorkflowInstance> => {
  const res = await fetch(`${API_URL}/workflows/cases/${caseId}/steps/${stepKey}/actions/${index}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
    },
    body: JSON.stringify(patch),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || 'Failed to update workflow action');
  return data;
};

export const deleteWorkflowStepAction = async (caseId: string, stepKey: string, index: number): Promise<WorkflowInstance> => {
  const res = await fetch(`${API_URL}/workflows/cases/${caseId}/steps/${stepKey}/actions/${index}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || 'Failed to delete workflow action');
  return data;
};

