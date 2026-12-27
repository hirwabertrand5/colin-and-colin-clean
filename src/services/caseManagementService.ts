import { navigationFetch as fetch } from './navigationRequest';
import { CaseEarnedFees } from './workflowInstanceService';
import type { CarriedWorkTiming } from '../utils/workflowWorkTime';

const API_URL = import.meta.env.VITE_API_URL;
const getToken = () => localStorage.getItem('token');

export type CaseManagementMember = {
  key: 'initiator' | 'reviewer' | 'approver';
  role: string;
  name: string;
  userRole: string | null;
  tpaPercent: number;
  /** Where the TPA came from: the user record, the label itself, or nowhere. */
  tpaSource?: 'user-record' | 'role-label' | 'none';
};

export type CaseManagementStep = {
  qualityScore?: number | null;
  qualityScoredBy?: string | null;
  stepKey: string;
  title: string;
  stageKey: string;
  stageTitle: string;
  /** Authoritative stage position (absent on legacy instances — falls back to `order`). */
  stageOrder?: number;
  stagePercentage: number;
  percentage: number;
  addedFromIndependentTask?: boolean;
  sourceIndependentTaskId?: string;
  order: number;
  status: 'Not Started' | 'In Progress' | 'Done' | 'Awaiting Review' | 'Awaiting Approval' | 'Completed';
  correctionRequest?: { reason: string; requestedBy: string; requestedAt: string; resolvedAt?: string };
  reviewHistory?: Array<{ action: 'Returned' | 'Resubmitted'; actorName: string; reason?: string; at: string }>;
  startAt?: string;
  dueAt?: string;
  completedAt?: string;
  completionBasis?: 'review' | 'approval';
  approvedAt?: string;
  submittedAt?: string;
  doneAt?: string;
  carriedWork?: CarriedWorkTiming;
  reviewedAt?: string;
  timelinessScore: number | null;
  actions: Array<{ text?: string; done: boolean }>;
};

export type CaseManagementState = {
  qualityScoringMode?: 'legacy' | 'per-action';
  qualityScoredActions?: number;
  previousCaseQualityScore?: number | null;
  caseId: string;
  caseNo: string;
  parties: string;
  workflowStatus: string;
  workflowVersion: number;
  currentStepKey?: string;
  members: CaseManagementMember[];
  myRole: 'initiator' | 'reviewer' | 'approver' | 'admin' | 'none';
  canEnterQualityScore: boolean;
  qualityScore: number | null;
  qualityScoredBy: string | null;
  qualityScoredAt: string | null;
  steps: CaseManagementStep[];
  earnedFees: CaseEarnedFees;
};

const jsonHeaders = (): Record<string, string> => ({
  'Content-Type': 'application/json',
  Authorization: `Bearer ${getToken()}`,
});

const parse = async (res: Response) => {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.message || 'Case Management request failed');
  return data;
};

export const getCaseManagement = async (caseId: string): Promise<CaseManagementState> => {
  const res = await fetch(`${API_URL}/case-management/cases/${caseId}`, {
    headers: { Authorization: `Bearer ${getToken()}` },
    cache: 'no-store',
  });
  return parse(res);
};

export const requestReview = async (caseId: string, stepKey: string): Promise<CaseManagementState> => {
  const res = await fetch(`${API_URL}/case-management/cases/${caseId}/request-review`, {
    method: 'POST',
    keepalive: true,
    headers: jsonHeaders(),
    body: JSON.stringify({ stepKey }),
  });
  return parse(res);
};

export const requestApproval = async (caseId: string, stepKey: string): Promise<CaseManagementState> => {
  const res = await fetch(`${API_URL}/case-management/cases/${caseId}/request-approval`, {
    method: 'POST',
    keepalive: true,
    headers: jsonHeaders(),
    body: JSON.stringify({ stepKey }),
  });
  return parse(res);
};

export const approveKeyAction = async (caseId: string, stepKey: string): Promise<CaseManagementState> => {
  const res = await fetch(`${API_URL}/case-management/cases/${caseId}/approve`, {
    method: 'POST',
    keepalive: true,
    headers: jsonHeaders(),
    body: JSON.stringify({ stepKey }),
  });
  return parse(res);
};

export const saveCaseQualityScore = async (caseId: string, qualityScore: number, stepKey?: string): Promise<CaseManagementState> => {
  const res = await fetch(`${API_URL}/case-management/cases/${caseId}/quality-score`, {
    method: 'PUT',
    headers: jsonHeaders(),
    body: JSON.stringify({ qualityScore, stepKey }),
  });
  return parse(res);
};

export const returnKeyActionForCorrections = async (caseId: string, stepKey: string, reason: string): Promise<CaseManagementState> => {
  const res = await fetch(`${API_URL}/case-management/cases/${caseId}/return-for-corrections`, {
    method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ stepKey, reason }),
  });
  return parse(res);
};
