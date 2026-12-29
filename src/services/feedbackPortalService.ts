import { navigationFetch } from './navigationRequest';
import { API_URL } from './apiConfig';
export { EXPERIENCE_VERSION, SATISFACTION, LOSS_CATEGORIES, MILESTONES, answerLabel, FEEDBACK_TYPES, FEEDBACK_REASONS, FEEDBACK_QUESTIONS } from '../../colin-backend/src/config/clientFeedbackSchema';

export interface FeedbackInvitation {
  _id: string; requestNumber: string; clientName: string; clientEmail: string; feedbackType: string;
  triggerReason?: string; sharedAt?: string; nativeVersion?: string; tokenVersion?: number;
  partner?: string; associate?: string; matterType?: string;
  matterId?: string; prospectId?: string; matterLabel?: string; reviewerId?: string; createdBy?: string;
  introduction: string; expiresAt: string; createdAt: string; sentAt?: string; openedAt?: string; completedAt?: string;
  linkStatus: string; emailStatus: string; emailError?: string;
  activity: Array<{ action: string; actor: string; detail?: string; at: string }>;
}
export interface FeedbackAnswers {
  overallRating?: number; wouldRecommend?: boolean | 'Maybe'; wouldInstructAgain?: boolean | 'Maybe'; comments?: string;
  primaryReasonCategory?: string; primaryReasonDetail?: string;
}
export interface FeedbackResponse extends FeedbackAnswers {
  _id: string; feedbackRequestId: string; submittedAt: string; reviewStatus: string; reviewNotes: string;
  ownerName?: string; severity?: 'Critical' | 'High'; taskId?: string;
  revision: number; complaintId?: string;
  followUp?: { required: boolean; status: string; assignedTo?: string; dueDate?: string; resolvedAt?: string; resolution: string };
}
export interface FeedbackWorkspace {
  links: FeedbackInvitation[]; responses: FeedbackResponse[];
  deliveries: Array<{ _id: string; feedbackRequestId: string; to: string; status: string; attempts: number; lastError?: string }>;
  metrics: { invitations: number; responses: number; awaitingResponse: number; averageRating: number | null; recommendationRate: number | null; responseRate: number | null; awaitingReview: number; openFollowUps: number };
}
export type MilestoneRule = { templateId: string; scope: 'step' | 'stage'; key: string; trigger: string };
export interface Loss {
  _id: string; prospectNo: string; clientName: string; estimatedFeeValue?: number; stageCompletedAt?: string;
  partner?: string; associate?: string; canEdit: boolean; canApprove: boolean; lossReviewStatus: string;
  review?: { revision: number; category: string; avoidable: boolean; probability: number; improvement: string;
    submittedBy: string; decidedBy?: string; decisionNote?: string; history: Array<{ actor: string; action: string; at: string; note?: string }> };
}
export interface FeedbackConfiguration {
  testInbox?: string;
  settings: { notificationEmail: string; defaultExpiryDays: number; lowRatingThreshold: number; quarterly?: boolean; reminders?: boolean; milestoneRules?: MilestoneRule[] };
  canConfigure: boolean; canViewAll: boolean; notice: string; email: { configured: boolean; message: string };
}
export interface FeedbackOptions {
  matters: Array<{ _id: string; caseNo: string; clientName: string; clientEmail?: string; status: string }>;
  staff: Array<{ _id: string; name: string; role: string }>;
  prospects: Array<{ _id: string; prospectNo: string; clientName: string; contact?: { email?: string }; stage: string }>;
}
export interface GeneratedFeedback { link: FeedbackInvitation; token: string; url: string }
export interface PublicFeedback {
  submitted?: boolean; reference: string; submittedAt?: string; clientName: string; feedbackType: string;
  introduction: string; notice: string; expiresAt: string; version: string; draft: FeedbackAnswers;
  draftRevision: number; draftSavedAt?: string;
}

export async function feedbackRequest<T = any>(path: string, method = 'GET', body?: unknown, token?: string): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await navigationFetch(`${API_URL}/client-experience${path}`, {
      method, signal: controller.signal, cache: 'no-store', referrerPolicy: 'no-referrer',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(path.startsWith('/public/') ? { 'X-Feedback-Token': token || '' } : { Authorization: `Bearer ${localStorage.getItem('token') || ''}` }) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw Object.assign(new Error(data?.message || 'Client experience could not complete this request. Please try again.'), { status: response.status, code: data?.code });
    return data;
  } catch (error: any) {
    if (error.name === 'AbortError') throw new Error('This is taking longer than expected. Please retry; your entries remain on this page.');
    if (error instanceof TypeError) throw new Error('Unable to connect. Check your connection and try again.');
    throw error;
  } finally { clearTimeout(timeout); }
}
