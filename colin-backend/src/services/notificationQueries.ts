import mongoose from 'mongoose';

/** Keep the history, unread list and bell scoped to the same recipient. */
export function notificationAudience(userId: string, role: string) {
  return { $or: [{ audienceUserIds: new mongoose.Types.ObjectId(userId) }, { audienceRoles: role }] };
}

export function unreadNotificationQuery(userId: string, role: string) {
  return {
    ...notificationAudience(userId, role),
    isReadBy: { $ne: new mongoose.Types.ObjectId(userId) },
    resolvedAt: null,
  };
}
