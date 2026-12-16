import { Response } from 'express';
import mongoose from 'mongoose';
import Notification from '../models/notificationModel';
import { AuthRequest } from '../middleware/authMiddleware';
import { resolveHandledNotifications } from '../services/notificationResolutionService';
import { notificationAudience, unreadNotificationQuery } from '../services/notificationQueries';
import { DEADLINE_EXTENSION_TYPES } from '../utils/deadlineAmendmentPolicy';

export const listMyNotifications = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user?.id) return res.status(401).json({ message: 'Unauthorized.' });

    const { filter = 'all' } = req.query as any;
    const paginated = req.query.page !== undefined;
    const requestedPage = paginated ? Number(req.query.page) : 1;
    const pageSize = req.query.pageSize === undefined ? 50 : Number(req.query.pageSize);
    if (paginated && (
      typeof req.query.page !== 'string' || !/^\d+$/.test(req.query.page) ||
      !Number.isSafeInteger(requestedPage) || requestedPage < 1 ||
      (req.query.pageSize !== undefined && (typeof req.query.pageSize !== 'string' || !/^\d+$/.test(req.query.pageSize))) ||
      !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 200
    )) return res.status(400).json({ message: 'Invalid notification page or page size.' });

    // Reconcile before both the history query and its account-wide unread total.
    await resolveHandledNotifications(req.user.id, req.user.role);

    const unreadQuery = unreadNotificationQuery(req.user.id, req.user.role);
    const q: any = filter === 'unread' ? unreadQuery : notificationAudience(req.user.id, req.user.role);

    if (filter && filter !== 'all' && filter !== 'unread') {
      const groups: Record<string, string[]> = {
        DEADLINE_EXTENSION_REQUESTED: DEADLINE_EXTENSION_TYPES,
        TASK_APPROVAL_REQUESTED: ['TASK_APPROVAL_REQUESTED', 'CASE_MANAGEMENT_REVIEW_REQUESTED', 'CASE_MANAGEMENT_APPROVAL_REQUESTED'],
        PETTY_CASH_EXPENSE: ['PETTY_CASH_EXPENSE', 'PETTY_CASH_REFUND'],
      };
      q.type = groups[String(filter)] ? { $in: groups[String(filter)] } : String(filter);
    }

    res.set('Cache-Control', 'no-store');
    // Preserve the array response for older clients and existing integrations.
    if (!paginated) {
      const items = await Notification.find(q).sort({ createdAt: -1, _id: -1 }).limit(200).lean();
      return res.json(items);
    }

    const [total, unreadCount] = await Promise.all([
      Notification.countDocuments(q),
      Notification.countDocuments(unreadQuery),
    ]);
    const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)));
    const items = await Notification.find(q).sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * pageSize).limit(pageSize).lean();
    res.json({ items, unreadCount, total, page, pageSize, hasMore: page * pageSize < total });
  } catch (e: any) {
    res.status(500).json({ message: e?.message || 'Failed to fetch notifications.' });
  }
};

export const markAllAsRead = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user?.id) return res.status(401).json({ message: 'Unauthorized.' });

    const me = new mongoose.Types.ObjectId(req.user.id);

    await Notification.updateMany(
      {
        ...notificationAudience(req.user.id, req.user.role),
        isReadBy: { $ne: me },
      },
      { $addToSet: { isReadBy: me } }
    );

    res.json({ message: 'Marked all as read.' });
  } catch (e: any) {
    res.status(500).json({ message: e?.message || 'Failed to mark all as read.' });
  }
};

export const markOneAsRead = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user?.id) return res.status(401).json({ message: 'Unauthorized.' });

    const { id } = req.params;
    const me = new mongoose.Types.ObjectId(req.user.id);

    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) return res.status(400).json({ message: 'Invalid notification ID.' });
    const updated = await Notification.findOneAndUpdate(
      { _id: id, ...notificationAudience(req.user.id, req.user.role) },
      { $addToSet: { isReadBy: me, isOpenedBy: me } },
      { new: true }
    ).lean();

    if (!updated) return res.status(404).json({ message: 'Notification not found.' });

    res.json(updated);
  } catch (e: any) {
    res.status(500).json({ message: e?.message || 'Failed to mark notification as read.' });
  }
};
