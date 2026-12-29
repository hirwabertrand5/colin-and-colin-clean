import { navigationFetch as fetch } from './navigationRequest';
const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';

export type CaseType = 'Transactional Cases' | 'Litigation Cases' | 'Labor Cases';

export type ClientContact = {
  name?: string;
  email?: string;
  phone?: string;
  isPrimary?: boolean;
};

export type LegalServicePathItem = {
  id: string;
  label: string;
};

export type ClientReportTemplate = {
  clientName?: string;
  clientAddress?: string;
  clientPhone?: string;
  clientEmail?: string;
  salutation?: string;
  introduction?: string;
  caseSummary?: string;
  caseParties?: string;
  caseNumber?: string;
  caseTypeLabel?: string;
  updateReportDate?: string;
  serviceRequested?: string;
  partnerInCharge?: string;
  reportPeriodLabel?: string;
  reportTypeLabel?: string;
  workDone?: string;
  nextAction?: string;
  nextActionDate?: string;
  upcomingMilestone?: string;
  clientInputDecision?: string;
  overallStatus?: string;
  priority?: string;
  recentDevelopment?: string;
  documentsAdded?: string;
  closing?: string;
  signatureName?: string;
};

export type TakeRequestState = {
  status?: 'idle' | 'pending' | 'claimed';
  requestId?: string;
  requestedByUserId?: string;
  requestedByName?: string;
  requestedByRole?: string;
  requestedAt?: string;
  lockExpiresAt?: string;
  claimedAt?: string;
  decisionByUserId?: string;
  decisionByName?: string;
  decisionReason?: string;
  lastUpdatedAt?: string;
};

export interface CaseData {
  _id?: string;
  caseNo: string;
  parties: string;
  intakeProspectId?: string;
  intakeSubmissionId?: string;
  caseType: CaseType;
  status: string;
  priority: string;
  assignedTo: string;
  caseAssignments?: {
    initiator?: string;
    reviewer?: string;
    signerApprover?: string;
  };
  assignmentHandoverHistory?: Array<{
    role: 'Initiator' | 'Reviewer' | 'Signer/Approver';
    previousAssignee?: string;
    nextAssignee?: string;
    changedAt: string;
    changedBy?: string;
  }>;
  description?: string;
  legalServicePath?: LegalServicePathItem[];

  clientContacts?: ClientContact[];
  reporting?: {
    weeklyEnabled?: boolean;
    monthlyEnabled?: boolean;
    onUpdateEnabled?: boolean;
    lastGeneratedAt?: string;
    lastSentAt?: string;
    reportTemplate?: ClientReportTemplate;
  };

  workflow?: string;
  estimatedDuration?: string;
  budget?: string;
  matterTiming?: 'new' | 'historical';
  workflowAutomation?: boolean;

  // ✅ workflow fields
  matterType?: string;
  workflowTemplateId?: string;
  workflowInstanceId?: string;
  workflowStartDate?: string;
  workflowPending?: { review: number; approval: number };
  workflowProgress?: {
    status?: 'Not Started' | 'In Progress' | 'Completed';
    currentStepKey?: string;
    currentStepTitle?: string;
    currentStepStartAt?: string;
    currentStepDueAt?: string;
    currentStepExtension?: {
      days?: number;
      reason?: string;
      grantedBy?: string;
      grantedAt?: string;
      previousDueAt?: string;
      newDueAt?: string;
    };
    percent?: number;
    nextDueAt?: string;
    plannedValue?: { amount?: number; currency?: 'RWF' };
    completedValue?: { amount?: number; currency?: 'RWF' };
  };

  takeRequestState?: TakeRequestState;

  billingSettings?: {
    paymentMode?: 'prepaid' | 'postpaid';
    currency?: 'RWF';
    prepaidTotal?: number;
    prepaidRemaining?: number;
    accruedUnbilled?: number;
  };

  billingArrangement?: 'standard' | 'retainer';
  retainerId?: string;
  retainerSnapshot?: {
    retainerNo: string;
    name: string;
    clientName: string;
    billingModel: 'prepaid' | 'monthly' | 'hybrid';
  };

  caseManagement?: {
    qualityScore?: number;
    qualityScoredBy?: string;
    qualityScoredAt?: string;
  };

  initialWorkflowActions?: Record<string, number[]>;

  createdAt?: string;
  updatedAt?: string;
}

export const isTemporarilyClosedCase = (caseData?: Pick<CaseData, 'status'> | null) =>
  String(caseData?.status || '').trim().toLowerCase() === 'temporarily closed';

const getToken = () => localStorage.getItem('token');

export const getAllCases = async (): Promise<CaseData[]> => {
  const res = await fetch(`${API_URL}/cases`, {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to fetch cases');
  return res.json();
};

export const getMatterTable = async (view: 'active' | 'temporarily-closed'): Promise<CaseData[]> => {
  const res = await fetch(`${API_URL}/cases?view=${view}`, {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to fetch cases');
  return res.json();
};

export type ClosedMatterRow = Partial<CaseData> & Pick<CaseData, 'caseNo' | 'parties' | 'assignedTo'> & {
  prospectNo?: string;
  pendingLossStatus?: 'Pending assessment' | 'Awaiting approval' | 'Returned';
};

export const getClosedMatters = async (): Promise<ClosedMatterRow[]> => {
  const res = await fetch(`${API_URL}/cases?view=closed&compact=1`, {
    headers: { Authorization: `Bearer ${getToken()}` },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to fetch closed matters');
  return res.json();
};

/**
 * Independent tasks may be linked to any matter. This intentionally uses the
 * dedicated, minimal lookup rather than the assignment-filtered Cases list.
 */
export const getIndependentTaskMatterOptions = async (): Promise<CaseData[]> => {
  const res = await fetch(`${API_URL}/cases/independent-task-options`, {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to fetch matter options');
  return res.json();
};

export const createCase = async (caseData: CaseData): Promise<CaseData> => {
  const res = await fetch(`${API_URL}/cases`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
    },
    body: JSON.stringify(caseData),
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to create case');
  return res.json();
};

export const getCaseById = async (id: string): Promise<CaseData> => {
  const res = await fetch(`${API_URL}/cases/${id}`, {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to fetch case');
  return res.json();
};

export const updateCase = async (caseId: string, updates: Partial<CaseData>): Promise<CaseData> => {
  const res = await fetch(`${API_URL}/cases/${caseId}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
    },
    body: JSON.stringify(updates),
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to update case');
  return res.json();
};

export const deleteCase = async (caseId: string): Promise<void> => {
  const res = await fetch(`${API_URL}/cases/${caseId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to delete case');
};

export const requestTakeCase = async (caseId: string) => {
  const res = await fetch(`${API_URL}/cases/${caseId}/take-request`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to request matter');
  return res.json();
};

export const approveTakeCaseRequest = async (caseId: string, requestId: string, reason?: string) => {
  const res = await fetch(`${API_URL}/cases/${caseId}/take-request/${requestId}/approve`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
    },
    body: JSON.stringify({ reason }),
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to approve take request');
  return res.json();
};

export const denyTakeCaseRequest = async (caseId: string, requestId: string, reason?: string) => {
  const res = await fetch(`${API_URL}/cases/${caseId}/take-request/${requestId}/deny`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
    },
    body: JSON.stringify({ reason }),
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to deny take request');
  return res.json();
};

export const setCaseOperationalStatus = async (caseId: string, status: 'Active' | 'Temporarily Closed'): Promise<CaseData> => {
  const res = await fetch(`${API_URL}/cases/${caseId}/operational-status`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
    },
    body: JSON.stringify({ status }),
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to update case status');
  return res.json();
};

export const returnProspectTemporaryMatterToIntake = async (caseId: string): Promise<{
  case: CaseData;
  prospect: { _id: string };
}> => {
  const res = await fetch(`${API_URL}/cases/${caseId}/reopen-to-intake`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
    },
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to return matter to Client Intake & Prospect');
  return res.json();
};

export const getActiveCasesCount = async () => {
  const res = await fetch(`${API_URL}/cases/stats/active`, {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to load active cases count');
  return res.json();
};
