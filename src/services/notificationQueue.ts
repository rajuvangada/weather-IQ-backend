import Bull from 'bull';
import { db } from '../config/database.js';
import { notifications, alerts } from '../models/alert.js';
import { users, userPreferences } from '../models/user.js';
import { locations } from '../models/location.js';
import { eq, and } from 'drizzle-orm';
import emailService from './emailService.js';
import smsService from './smsService.js';
import webhookService from './webhookService.js';
import pushService from './pushService.js';

interface NotificationJob {
    alertId: number;
    userId: number;
    channels: string[];
}

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';

class NotificationQueue {
    private queue: Bull.Queue<NotificationJob> | null = null;
    private isInitialized: boolean = false;

    async initialize(): Promise<void> {
        if (this.isInitialized) return;

        try {
            const redisOpts = process.env.REDIS_URL || {
                redis: {
                    host: process.env.REDIS_HOST || 'localhost',
                    port: parseInt(process.env.REDIS_PORT || '6379'),
                    password: process.env.REDIS_PASSWORD || undefined,
                    tls: (process.env.REDIS_TLS === 'true' || (process.env.REDIS_HOST && process.env.REDIS_HOST.includes('upstash.io'))) ? { rejectUnauthorized: false } : undefined,
                },
            };

            this.queue = typeof redisOpts === 'string'
                ? new Bull('notifications', redisOpts, {
                    defaultJobOptions: {
                        attempts: 3,
                        backoff: {
                            type: 'exponential',
                            delay: 2000,
                        },
                        removeOnComplete: 100,
                        removeOnFail: 50,
                    },
                })
                : new Bull('notifications', {
                    ...redisOpts,
                    defaultJobOptions: {
                        attempts: 3,
                        backoff: {
                            type: 'exponential',
                            delay: 2000,
                        },
                        removeOnComplete: 100,
                        removeOnFail: 50,
                    },
                });

            this.queue.on('error', (error) => {
                // Handle queue connection errors gracefully
            });

            this.queue.process(async (job) => {
                await this.processNotification(job.data);
            });

            this.queue.on('failed', (job, error) => {
                console.error(`Notification job ${job.id} failed:`, error);
            });

            this.isInitialized = true;
            console.log('📬 Notification queue initialized');
        } catch (error) {
            console.log('⚠️ Notification queue not available - processing synchronously');
        }
    }

    async addNotification(alertId: number, userId: number, channels: string[]): Promise<void> {
        const job: NotificationJob = { alertId, userId, channels };

        if (this.queue) {
            await this.queue.add(job);
        } else {
            // Process synchronously if queue not available
            await this.processNotification(job);
        }
    }

    private async processNotification(job: NotificationJob): Promise<void> {
        const { alertId, userId, channels } = job;

        // Fetch alert details
        const [alertRecord] = await db
            .select()
            .from(alerts)
            .where(eq(alerts.id, alertId))
            .limit(1);

        if (!alertRecord) {
            console.error(`Alert ${alertId} not found`);
            return;
        }

        // Fetch user and preferences
        const [user] = await db
            .select()
            .from(users)
            .where(eq(users.id, userId))
            .limit(1);

        if (!user) {
            console.error(`User ${userId} not found`);
            return;
        }

        const [prefs] = await db
            .select()
            .from(userPreferences)
            .where(eq(userPreferences.userId, userId))
            .limit(1);

        // Fetch location name
        let locationName = 'Unknown Location';
        if (alertRecord.locationId) {
            const [location] = await db
                .select()
                .from(locations)
                .where(eq(locations.id, alertRecord.locationId))
                .limit(1);
            if (location) locationName = location.city;
        }

        // Check quiet hours
        if (prefs?.quietHoursEnabled) {
            const now = new Date();
            const currentTime = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;
            const start = prefs.quietHoursStart;
            const end = prefs.quietHoursEnd;

            if (start && end && this.isInQuietHours(currentTime, start, end)) {
                // Skip non-critical alerts during quiet hours
                if (alertRecord.severity !== 'critical') {
                    console.log(`Skipping notification during quiet hours for user ${userId}`);
                    return;
                }
            }
        }

        // Send notifications through each channel
        for (const channel of channels) {
            await this.sendViaChannel(channel, {
                alertId: alertRecord.id,
                userId,
                userEmail: user.email,
                userPhoneNumber: user.phoneNumber,
                alertTitle: alertRecord.alertTitle,
                message: alertRecord.message,
                severity: alertRecord.severity,
                locationName,
                prefs,
                unsubscribeToken: user.unsubscribeToken,
                weatherData: alertRecord.weatherData
            });
        }
    }

    private async sendViaChannel(
        channel: string,
        data: {
            alertId: number;
            userId: number;
            userEmail: string;
            userPhoneNumber?: string | null;
            alertTitle: string;
            message: string;
            severity: string;
            locationName: string;
            prefs: any;
            unsubscribeToken?: string | null;
            weatherData?: string | null;
        }
    ): Promise<void> {
        const { alertId, userId, userEmail, userPhoneNumber, alertTitle, message, severity, locationName, prefs, unsubscribeToken, weatherData } = data;

        // Create notification record
        const [notifResult] = await db.insert(notifications).values({
            alertId,
            userId,
            channel: channel as any,
            status: 'pending',
        });
        const notificationId = (notifResult as any).insertId;

        try {
            let result: { success: boolean; error?: string };

            switch (channel) {
                case 'email':
                    if (prefs?.emailNotifications !== false) {
                        console.log(`📧 Sending email to ${userEmail}`);
                        result = await emailService.sendWeatherAlert(
                            userEmail,
                            alertTitle,
                            message,
                            severity,
                            locationName,
                            unsubscribeToken || undefined
                        );
                    } else {
                        result = { success: false, error: 'Email notifications disabled' };
                    }
                    break;

                case 'sms':
                    if (prefs?.smsNotifications) {
                        if (smsService.isAvailable() && userPhoneNumber) {
                            console.log(`📱 Sending SMS to ${userPhoneNumber}`);
                            // Construct a short message for SMS
                            const smsMessage = `Create Alert: ${alertTitle} - ${locationName}. ${message}`;
                            result = await smsService.sendSMS(userPhoneNumber, smsMessage);
                        } else {
                            const error = !userPhoneNumber ? 'Phone number not configured' : 'SMS service unavailable';
                            result = { success: false, error };
                        }
                    } else {
                        result = { success: false, error: 'SMS notifications disabled' };
                    }
                    break;

                case 'push':
                case 'in_app':
                    result = await pushService.sendWeatherAlert(
                        userId,
                        alertId,
                        alertTitle,
                        message,
                        severity,
                        locationName
                    );
                    break;

                case 'webhook':
                    if (prefs?.webhookUrl) {
                        console.log(`🔗 Sending Webhook to ${prefs.webhookUrl}`);
                        // Determine provider from URL or just send standard
                        if (prefs.webhookUrl.includes('hooks.slack.com')) {
                            result = await webhookService.sendSlackWebhook(prefs.webhookUrl, alertTitle, message, severity, locationName);
                        } else if (prefs.webhookUrl.includes('discord.com/api/webhooks')) {
                            result = await webhookService.sendDiscordWebhook(prefs.webhookUrl, alertTitle, message, severity, locationName);
                        } else {
                            result = await webhookService.sendWeatherAlert(prefs.webhookUrl, alertId, alertTitle, message, severity, locationName, JSON.parse(weatherData || '{}'));
                        }
                    } else {
                        result = { success: false, error: 'Webhook URL not configured' };
                    }
                    break;

                default:
                    result = { success: false, error: `Unknown channel: ${channel}` };
            }

            await emailService.updateNotificationStatus(
                notificationId,
                result.success ? 'sent' : 'failed',
                result.error
            );
        } catch (error) {
            await emailService.updateNotificationStatus(
                notificationId,
                'failed',
                (error as Error).message
            );
        }
    }

    /**
     * Close the Bull queue and release its Redis connections.
     * Safe to call when the queue never initialised.
     */
    async close(): Promise<void> {
        if (!this.queue) return;
        try {
            await this.queue.close();
        } catch (error) {
            console.error('Error closing notification queue:', error);
        } finally {
            this.queue = null;
            this.isInitialized = false;
        }
    }

    /** True once the Bull queue is connected and processing. */
    isReady(): boolean {
        return this.isInitialized && this.queue !== null;
    }

    private isInQuietHours(current: string, start: string, end: string): boolean {
        if (start <= end) {
            return current >= start && current <= end;
        } else {
            // Overnight quiet hours (e.g., 22:00 to 07:00)
            return current >= start || current <= end;
        }
    }
}

export const notificationQueue = new NotificationQueue();
export default notificationQueue;
