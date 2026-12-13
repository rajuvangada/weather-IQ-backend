import { getIO } from '../config/socket.js';
import admin from '../config/firebase.js';
import { db } from '../config/database.js';
import { users } from '../models/index.js';
import { eq } from 'drizzle-orm';

interface PushNotificationPayload {
    title: string;
    body: string;
    icon?: string;
    data?: Record<string, any>;
}

class PushService {
    /**
     * Send FCM push notification to a user's device
     */
    async sendFCMNotification(
        userId: number,
        notification: PushNotificationPayload
    ): Promise<{ success: boolean; error?: string }> {
        try {
            if (!admin.apps.length) {
                return { success: false, error: 'Firebase Admin not initialized' };
            }

            // Look up user's FCM token
            const [user] = await db
                .select({ fcmToken: users.fcmToken })
                .from(users)
                .where(eq(users.id, userId))
                .limit(1);

            if (!user?.fcmToken) {
                return { success: false, error: 'No FCM token registered' };
            }

            const message = {
                token: user.fcmToken,
                notification: {
                    title: notification.title,
                    body: notification.body,
                },
                data: notification.data
                    ? Object.fromEntries(
                        Object.entries(notification.data).map(([k, v]) => [k, String(v)])
                    )
                    : undefined,
                webpush: {
                    notification: {
                        icon: notification.icon || '/favicon.ico',
                        badge: '/favicon.ico',
                        vibrate: [100, 50, 100],
                    },
                },
            };

            await admin.messaging().send(message);
            console.log(`🔔 FCM notification sent to user ${userId}`);
            return { success: true };
        } catch (error: any) {
            console.error(`FCM send failed for user ${userId}:`, error.message);
            // If token is invalid, clear it
            if (
                error.code === 'messaging/invalid-registration-token' ||
                error.code === 'messaging/registration-token-not-registered'
            ) {
                await db.update(users).set({ fcmToken: null }).where(eq(users.id, userId));
                console.log(`Cleared invalid FCM token for user ${userId}`);
            }
            return { success: false, error: error.message };
        }
    }

    /**
     * Send real-time push notification via WebSocket
     */
    async sendWebSocketNotification(
        userId: number,
        notification: PushNotificationPayload
    ): Promise<{ success: boolean }> {
        try {
            const io = getIO();

            // Emit to user-specific room.
            // Room name must match the join in config/socket.ts (`user_<id>`).
            // A colon here silently delivered to an empty room.
            io.to(`user_${userId}`).emit('notification', {
                type: 'weather_alert',
                timestamp: new Date().toISOString(),
                ...notification,
            });

            return { success: true };
        } catch (error) {
            console.error('WebSocket notification failed:', error);
            return { success: false };
        }
    }

    /**
     * Send weather alert via both FCM and WebSocket
     */
    async sendWeatherAlert(
        userId: number,
        alertId: number,
        alertTitle: string,
        message: string,
        severity: string,
        locationName: string
    ): Promise<{ success: boolean }> {
        const notification: PushNotificationPayload = {
            title: alertTitle,
            body: message,
            data: {
                alertId,
                severity,
                locationName,
            },
        };

        // Send via both channels
        const [fcmResult, wsResult] = await Promise.all([
            this.sendFCMNotification(userId, notification),
            this.sendWebSocketNotification(userId, notification),
        ]);

        return { success: fcmResult.success || wsResult.success };
    }

    /**
     * Broadcast notification to all connected users via WebSocket
     */
    async broadcastNotification(notification: PushNotificationPayload): Promise<{ success: boolean }> {
        try {
            const io = getIO();

            io.emit('broadcast', {
                type: 'system_notification',
                timestamp: new Date().toISOString(),
                ...notification,
            });

            return { success: true };
        } catch (error) {
            console.error('Broadcast notification failed:', error);
            return { success: false };
        }
    }

    /**
     * Send new alert notification via FCM + WebSocket
     */
    async notifyNewAlert(userId: number, alert: {
        id: number;
        alertTitle: string;
        message: string;
        severity: string;
    }): Promise<void> {
        // FCM
        await this.sendFCMNotification(userId, {
            title: `⚠️ ${alert.alertTitle}`,
            body: alert.message,
            data: { alertId: alert.id, severity: alert.severity },
        });

        // WebSocket — room name must match socket.ts `user_<id>`.
        const io = getIO();
        io.to(`user_${userId}`).emit('new_alert', {
            alert,
            timestamp: new Date().toISOString(),
        });
    }

    /**
     * Send weather update notification
     */
    async notifyWeatherUpdate(locationId: number, weatherData: Record<string, any>): Promise<void> {
        const io = getIO();

        // Room name must match socket.ts `location_<id>`.
        io.to(`location_${locationId}`).emit('weather_update', {
            locationId,
            weather: weatherData,
            timestamp: new Date().toISOString(),
        });
    }
    /**
     * Send a notification to a specific user
     */
    async sendNotificationToUser(userId: number, payload: { title: string; body: string; data?: Record<string, string> }): Promise<{ success: boolean; error?: string }> {
        try {
            // 1. Get user's FCM token
            const [user] = await db
                .select({ fcmToken: users.fcmToken })
                .from(users)
                .where(eq(users.id, userId))
                .limit(1);

            if (!user || !user.fcmToken) {
                return { success: false, error: 'User has no FCM token' };
            }

            // 2. Send notification
            await this.sendFCMNotification(userId, {
                title: payload.title,
                body: payload.body,
                data: payload.data,
            });

            return { success: true };
        } catch (error) {
            console.error('Error sending push to user:', error);
            return { success: false, error: (error as Error).message };
        }
    }
}

export const pushService = new PushService();
export default pushService;
