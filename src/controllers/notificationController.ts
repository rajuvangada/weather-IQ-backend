import { Response } from 'express';
import { eq, desc, and, count, sql } from 'drizzle-orm';
import { db } from '../config/database.js';
import { notifications, alerts } from '../models/index.js';
import { AuthRequest } from '../types/index.js';
import { successResponse, errorResponse, getPagination } from '../utils/helpers.js';
import { asyncHandler } from '../middleware/errorHandler.js';

// Get notification history
export const getNotifications = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const { page, limit, offset } = getPagination(req.query);

    const userNotifications = await db
        .select()
        .from(notifications)
        .where(eq(notifications.userId, user.id))
        .orderBy(desc(notifications.createdAt))
        .limit(limit)
        .offset(offset);

    successResponse(res, { notifications: userNotifications, pagination: { page, limit } });
});

// Get single notification
export const getNotification = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const notificationId = parseInt(req.params.id);

    const [notification] = await db
        .select()
        .from(notifications)
        .where(and(eq(notifications.id, notificationId), eq(notifications.userId, user.id)))
        .limit(1);

    if (!notification) {
        errorResponse(res, 'Notification not found', 404);
        return;
    }

    successResponse(res, notification);
});

// Send test notification
export const sendTestNotification = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const { channel } = req.body;

    // In production, this would actually send via the specified channel
    const [result] = await db.insert(notifications).values({
        userId: user.id,
        channel: channel || 'in_app',
        status: 'sent',
        sentAt: new Date(),
    });

    successResponse(res, { id: (result as any).insertId }, 'Test notification sent');
});

// Get notification stats
export const getNotificationStats = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;

    const stats = await db
        .select({
            channel: notifications.channel,
            status: notifications.status,
            count: count(),
        })
        .from(notifications)
        .where(eq(notifications.userId, user.id))
        .groupBy(notifications.channel, notifications.status);

    const channelStats: Record<string, Record<string, number>> = {};
    stats.forEach((stat) => {
        if (!channelStats[stat.channel]) {
            channelStats[stat.channel] = {};
        }
        channelStats[stat.channel][stat.status] = Number(stat.count);
    });

    successResponse(res, channelStats);
});

// Get unread notification count
export const getUnreadCount = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;

    const [unreadCount] = await db
        .select({
            count: count(),
        })
        .from(alerts) // Or notifications? Usually Alerts are the thing that is 'unread'
        .where(and(eq(alerts.userId, user.id), eq(alerts.isRead, false)));

    successResponse(res, { count: Number(unreadCount.count) });
});

export default {
    getNotifications,
    getNotification,
    sendTestNotification,
    getNotificationStats,
    getUnreadCount,
};
