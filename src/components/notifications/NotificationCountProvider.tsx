import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { getUnreadNotificationCount } from '../../services/notificationService';
import { getDataRevision, subscribeDataChanges } from '../../services/navigationRequest';

interface NotificationCountContextValue {
  unreadCount: number | null;
  countError: string;
  refreshUnreadCount: () => Promise<void>;
  publishUnreadCount: (count: number) => void;
}

const NotificationCountContext = createContext<NotificationCountContextValue | null>(null);

/** One account-wide count for the bell and center, independent of list filters/pages. */
export function NotificationCountProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  const [countError, setCountError] = useState('');
  const requestId = useRef(0);
  const pending = useRef<AbortController | null>(null);

  const cancelPending = useCallback(() => {
    requestId.current++;
    pending.current?.abort();
    pending.current = null;
  }, []);

  const publishUnreadCount = useCallback((count: number) => {
    cancelPending();
    setUnreadCount(count);
    setCountError('');
  }, [cancelPending]);

  const refreshUnreadCount = useCallback(async () => {
    cancelPending();
    const currentRequest = requestId.current;
    const controller = new AbortController();
    pending.current = controller;
    const revision = getDataRevision();
    const token = localStorage.getItem('token');
    const isCurrent = () => requestId.current === currentRequest &&
      revision === getDataRevision() && token === localStorage.getItem('token');
    try {
      const count = await getUnreadNotificationCount(controller.signal);
      if (isCurrent()) { setUnreadCount(count); setCountError(''); }
    } catch (error: any) {
      if (!controller.signal.aborted && isCurrent()) {
        setUnreadCount(null);
        setCountError(error?.message || 'Failed to refresh unread notifications');
      }
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }, [cancelPending]);

  useEffect(() => {
    let refreshTimer: number | undefined;
    const refresh = () => { void refreshUnreadCount(); };
    const interval = window.setInterval(refresh, 30000);
    const unsubscribe = subscribeDataChanges(() => {
      cancelPending();
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(refresh, 150);
    });
    window.addEventListener('focus', refresh);
    return () => {
      cancelPending();
      window.clearInterval(interval);
      window.clearTimeout(refreshTimer);
      unsubscribe();
      window.removeEventListener('focus', refresh);
    };
  }, [cancelPending, refreshUnreadCount]);

  useEffect(() => {
    void refreshUnreadCount();
  }, [pathname, refreshUnreadCount]);

  return <NotificationCountContext.Provider value={{ unreadCount, countError, refreshUnreadCount, publishUnreadCount }}>
    {children}
  </NotificationCountContext.Provider>;
}

export function useNotificationCount() {
  const value = useContext(NotificationCountContext);
  if (!value) throw new Error('Notification count requires an account provider');
  return value;
}
