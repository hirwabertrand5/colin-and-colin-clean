import { Response } from 'express';
import { AuthRequest } from '../middleware/authMiddleware';
import Notification from '../models/notificationModel';
import { resolveHandledNotifications } from '../services/notificationResolutionService';
import { unreadNotificationQuery } from '../services/notificationQueries';

export const getUnreadNotificationCount = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user?.id) return res.status(401).json({ message: 'Unauthorized.' });
    await resolveHandledNotifications(req.user.id, req.user.role);

    const count = await Notification.countDocuments(unreadNotificationQuery(req.user.id, req.user.role));

    res.set('Cache-Control', 'no-store');
    res.json({ unread: count });
  } catch (e: any) {
    res.status(500).json({ message: e?.message || 'Failed to load unread count.' });
  }
};
