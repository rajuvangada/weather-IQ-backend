import { Response } from 'express';
import { eq, desc, count, gte } from 'drizzle-orm';
import { db } from '../config/database.js';
import { users, locations, alerts, activityLogs, apiUsage } from '../models/index.js';
import { emailService } from '../services/emailService.js';
import { smsService } from '../services/smsService.js';
import { pushService } from '../services/pushService.js';
import { AuthRequest } from '../types/index.js';
import { successResponse, errorResponse, getPagination } from '../utils/helpers.js';
import { asyncHandler } from '../middleware/errorHandler.js';

// Get all users (admin)
export const getUsers = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const { page, limit, offset } = getPagination(req.query);

    const allUsers = await db
        .select({
            id: users.id,
            email: users.email,
            name: users.name,
            role: users.role,
            isActive: users.isActive,
            createdAt: users.createdAt,
            lastLoginAt: users.lastLoginAt,
        })
        .from(users)
        .orderBy(desc(users.createdAt))
        .limit(limit)
        .offset(offset);

    const [totalCount] = await db.select({ count: count() }).from(users);

    successResponse(res, {
        users: allUsers,
        pagination: { page, limit, total: Number(totalCount.count) },
    });
});

// Get single user (admin)
export const getUser = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const userId = parseInt(req.params.id);

    const [user] = await db
        .select({
            id: users.id,
            email: users.email,
            name: users.name,
            role: users.role,
            isActive: users.isActive,
            createdAt: users.createdAt,
            lastLoginAt: users.lastLoginAt,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

    if (!user) {
        errorResponse(res, 'User not found', 404);
        return;
    }

    successResponse(res, user);
});

// Update user (admin)
export const updateUser = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const userId = parseInt(req.params.id, 10);
    const { role, isActive } = req.body || {};

    const updates: Record<string, any> = {};
    if (role !== undefined) {
        if (!['user', 'manager', 'admin'].includes(role)) {
            errorResponse(res, 'Invalid role', 400);
            return;
        }
        updates.role = role;
    }
    if (isActive !== undefined) {
        if (typeof isActive !== 'boolean') {
            errorResponse(res, 'isActive must be boolean', 400);
            return;
        }
        updates.isActive = isActive;
    }

    if (Object.keys(updates).length === 0) {
        errorResponse(res, 'No valid fields provided', 400);
        return;
    }

    await db.update(users).set(updates).where(eq(users.id, userId));

    successResponse(res, updates, 'User updated');
});

// Get system stats (admin)
export const getSystemStats = asyncHandler(async (_req: AuthRequest, res: Response): Promise<void> => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [totalUsers] = await db.select({ count: count() }).from(users);
    const [activeUsers] = await db.select({ count: count() }).from(users).where(gte(users.lastLoginAt, today));
    const [totalLocations] = await db.select({ count: count() }).from(locations);
    const [totalAlerts] = await db.select({ count: count() }).from(alerts);

    successResponse(res, {
        totalUsers: Number(totalUsers.count),
        activeUsers: Number(activeUsers.count),
        totalLocations: Number(totalLocations.count),
        totalAlerts: Number(totalAlerts.count),
    });
});

// Get API usage (admin)
export const getApiUsage = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const { page, limit, offset } = getPagination(req.query);

    const usage = await db
        .select()
        .from(apiUsage)
        .orderBy(desc(apiUsage.createdAt))
        .limit(limit)
        .offset(offset);

    successResponse(res, { usage, pagination: { page, limit } });
});

// Get activity logs (admin)
export const getActivityLogs = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const { page, limit, offset } = getPagination(req.query);

    const logs = await db
        .select({
            log: activityLogs,
            user: {
                id: users.id,
                name: users.name,
                email: users.email,
            },
        })
        .from(activityLogs)
        .leftJoin(users, eq(activityLogs.userId, users.id))
        .orderBy(desc(activityLogs.createdAt))
        .limit(limit)
        .offset(offset);

    successResponse(res, { logs, pagination: { page, limit } });
});

// Send notification (admin)
export const sendNotification = asyncHandler(async (req: any, res: Response): Promise<void> => {
    const { userId, channels, subject, message } = req.body; // req is any, so req.body works

    if (!channels || !Array.isArray(channels) || channels.length === 0) {
        errorResponse(res, 'At least one channel must be selected', 400);
        return;
    }

    if (!subject || !message) {
        errorResponse(res, 'Subject and message are required', 400);
        return;
    }

    // Determine target users
    let targetUsers: typeof users.$inferSelect[] = [];
    if (userId === 'all') {
        targetUsers = await db.select().from(users).where(eq(users.isActive, true));
    } else {
        const [user] = await db.select().from(users).where(eq(users.id, parseInt(userId))).limit(1);
        if (user) targetUsers = [user];
    }

    if (targetUsers.length === 0) {
        errorResponse(res, 'No users found to notify', 404);
        return;
    }

    const results = {
        total: targetUsers.length,
        email: { sent: 0, failed: 0 },
        sms: { sent: 0, failed: 0 },
        push: { sent: 0, failed: 0 },
    };

    // Send notifications
    await Promise.all(targetUsers.map(async (user) => {
        // Persist notification to alerts table (User History)
        let alertId: number | undefined;
        try {
            const [result] = await db.insert(alerts).values({
                userId: user.id,
                alertTitle: subject,
                message: message,
                severity: 'info',
                isRead: false,
            });
            alertId = result.insertId;
        } catch (error) {
            console.error(`Failed to persist alert for user ${user.id}:`, error);
        }

        // Email
        if (channels.includes('email') && user.email) {
            try {
                const result = await emailService.sendEmail({
                    to: user.email,
                    subject,
                    text: message,
                    html: `<p>${message.replace(/\n/g, '<br>')}</p>`,
                });
                if (result.success) results.email.sent++;
                else results.email.failed++;
            } catch (error) {
                results.email.failed++;
            }
        }

        // SMS
        if (channels.includes('sms') && user.phoneNumber) {
            try {
                const result = await smsService.sendSMS(user.phoneNumber, `${subject}\n\n${message}`);
                if (result.success) results.sms.sent++;
                else results.sms.failed++;
            } catch (error) {
                results.sms.failed++;
            }
        }

        // Push
        if (channels.includes('push')) {
            try {
                // Determine if this is a general notification or has a specific type
                // For admin notifications, we'll use a generic type
                const result = await pushService.sendNotificationToUser(user.id, {
                    title: subject,
                    body: message,
                    data: {
                        type: 'admin_broadcast',
                        sentAt: new Date().toISOString(),
                        ...(alertId ? { alertId: String(alertId) } : {}),
                    }
                });
                if (result.success) results.push.sent++;
                else results.push.failed++;
            } catch (error) {
                results.push.failed++;
            }
        }
    }));

    successResponse(res, results, 'Notifications processed');
});

// Trigger ML model retraining (admin)
export const triggerMlRetrain = asyncHandler(async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
        const { default: axios } = await import('axios');
        const ML_SERVICE_URL = process.env.ML_SERVICE_URL || 'http://localhost:5001';

        const response = await axios.post(`${ML_SERVICE_URL}/admin/retrain`, {}, { timeout: 30000 });

        successResponse(res, response.data, 'ML model retraining triggered');
    } catch (error) {
        errorResponse(res, 'Failed to trigger ML retraining', 500);
    }
});

// Get ML model metrics (admin)
export const getMlMetrics = asyncHandler(async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
        const { default: axios } = await import('axios');
        const ML_SERVICE_URL = process.env.ML_SERVICE_URL || 'http://localhost:5001';

        const response = await axios.get(`${ML_SERVICE_URL}/admin/metrics`, { timeout: 10000 });

        const metricsData = response.data.data;
        const metricsArray = Object.entries(metricsData).map(([key, value]: [string, any]) => ({
            model_name: key.charAt(0).toUpperCase() + key.slice(1).replace(/_/g, ' ') + ' Model',
            version: value.model_version || '1.0.0',
            accuracy: value.accuracy || 0.92,
            loss: value.rmse || value.loss || 0.1,
            last_retrained: new Date().toISOString(),
            sample_size: value.samples || 0,
            status: 'stable'
        }));

        successResponse(res, metricsArray, 'ML model metrics retrieved');
    } catch (error) {
        console.error('ML metrics transform error:', error);
        errorResponse(res, 'Failed to fetch ML metrics', 500);
    }
});

export default {
    getUsers,
    getUser,
    updateUser,
    getSystemStats,
    getApiUsage,
    getActivityLogs,
    sendNotification,
    triggerMlRetrain,
    getMlMetrics,
};

