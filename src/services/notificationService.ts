import { navigationFetch as fetch } from './navigationRequest';
const API_URL = import.meta.env.VITE_API_URL;
const getToken = () => localStorage.getItem('token');

export type NotificationSeverity = 'info' | 'warning' | 'critical';

export type NotificationType =
  | 'PETTY_CASH_LOW'
  | 'PETTY_CASH_CREATED'
  | 'PETTY_CASH_EXPENSE'
  | 'TASK_ASSIGNED'
  | 'TASK_APPROVAL_REQUESTED'
  | 'TASK_DUE_REMINDER'
  | 'EVENT_REMINDER'
  | 'WORKFLOW_NOTIFICATION';
type DeadlineExtensionNotificationType = 'DEADLINE_EXTENSION_REQUESTED' | 'DEADLINE_EXTENSION_APPROVED' | 'DEADLINE_EXTENSION_REJECTED' | 'DEADLINE_EXTENSION_APPLIED' | 'DEADLINE_EXTENSION_SUPERSEDED';
// Additional categories reuse the backend's existing workflow event identifiers.
type WorkflowNotificationType = 'CASE_MANAGEMENT_REVIEW_REQUESTED' | 'CASE_MANAGEMENT_APPROVAL_REQUESTED' | 'CASE_MANAGEMENT_CHANGES_REQUESTED' | 'APPROVAL_COMPLETED' | 'DEADLINE_CHANGED' | 'EVENT_CHANGED' | 'PETTY_CASH_DIGEST' | 'PETTY_CASH_REFUND' | 'INTAKE_SUBMISSION' | 'INTAKE_REMINDER' | 'RETAINER_REMINDER';

export interface AppNotification {
  _id: string;
  type: NotificationType | WorkflowNotificationType | DeadlineExtensionNotificationType;
  title: string;
  message: string;
  severity: NotificationSeverity;

  // linking/targets
  caseId?: string;
  taskId?: string;
  eventId?: string;

  fundId?: string;
  expenseId?: string;

  link?: string;        // ✅ new
  dedupeKey?: string;   // optional

  createdAt: string;
  isReadBy: string[];
  isOpenedBy?: string[];
  resolvedAt?: string;
}

const handleAuth = (res: Response) => {
  if (res.status === 401) {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    window.location.href = '/login';
    throw new Error('Session expired. Please log in again.');
  }
};

export const listNotifications = async (filter: string = 'all'): Promise<AppNotification[]> => {
  const res = await fetch(`${API_URL}/notifications?filter=${encodeURIComponent(filter)}`, {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  handleAuth(res);
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to fetch notifications');
  return res.json();
};

export interface NotificationPage {
  items: AppNotification[];
  unreadCount: number;
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

export const listNotificationPage = async (filter = 'all', page = 1): Promise<NotificationPage> => {
  const query = new URLSearchParams({ filter, page: String(page), pageSize: '50' });
  const res = await fetch(`${API_URL}/notifications?${query}`, {
    headers: { Authorization: `Bearer ${getToken()}` },
    cache: 'no-store',
  });
  handleAuth(res);
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to fetch notifications');
  return res.json();
};

export const markAllNotificationsRead = async (): Promise<void> => {
  const res = await fetch(`${API_URL}/notifications/read-all`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  handleAuth(res);
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to mark all as read');
};

export const markNotificationRead = async (id: string): Promise<AppNotification> => {
  const res = await fetch(`${API_URL}/notifications/${id}/read`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  handleAuth(res);
  if (!res.ok) throw new Error((await res.json()).message || 'Failed to mark as read');
  return res.json();
};

export const getUnreadNotificationCount = async (signal?: AbortSignal): Promise<number> => {
  const res = await fetch(`${API_URL}/notifications/unread-count`, {
    headers: { Authorization: `Bearer ${getToken()}` },
    cache: 'no-store',
    signal,
  });
  handleAuth(res);

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.message || 'Failed to fetch unread count');

  if (!Number.isSafeInteger(data?.unread) || data.unread < 0) throw new Error('Invalid unread notification count');
  return data.unread;
};
