import { db } from '../config/database.js';
import { alertRules, alerts, locations } from '../models/index.js';
import { eq, and } from 'drizzle-orm';
import notificationQueue from './notificationQueue.js';
import { logger } from '../utils/logger.js';

interface WeatherData {
    temperature: number;
    humidity: number;
    windSpeed: number;
    uvIndex?: number;
    aqi?: number;
    precipitation?: number;
    [key: string]: number | undefined;
}

class AlertService {
    /**
     * Check alert rules against current weather data
     */
    async checkAlertRules(userId: number, locationId: number, weather: WeatherData): Promise<void> {
        try {
            // 1. Fetch active rules for this user and location (or global rules for this user)
            const rules = await db
                .select()
                .from(alertRules)
                .where(and(
                    eq(alertRules.userId, userId),
                    eq(alertRules.isActive, true)
                    // We can also filter by locationId if rules are location-specific, 
                    // but for now let's assume rules apply to the location being checked 
                    // if locationId matches OR if rule.locationId is null (global)
                ));

            // Filter relevant rules in memory to handle null locationId logic if needed
            const relevantRules = rules.filter(rule =>
                !rule.locationId || rule.locationId === locationId
            );

            if (relevantRules.length === 0) return;

            // 2. Evaluate each rule
            for (const rule of relevantRules) {
                const conditionMet = this.evaluateCondition(
                    rule.parameter,
                    rule.operator,
                    parseFloat(rule.thresholdValue),
                    weather
                );

                if (conditionMet) {
                    await this.triggerAlert(rule, userId, locationId, weather);
                }
            }

        } catch (error) {
            logger.error('Failed to check alert rules', { userId, locationId, error: (error as Error).message });
        }
    }

    private evaluateCondition(
        parameter: string,
        operator: string,
        threshold: number,
        weather: WeatherData
    ): boolean {
        const value = weather[parameter];

        if (value === undefined) return false;

        switch (operator) {
            case 'gt': return value > threshold;
            case 'gte': return value >= threshold;
            case 'lt': return value < threshold;
            case 'lte': return value <= threshold;
            case 'eq': return value === threshold;
            default: return false;
        }
    }

    private async triggerAlert(rule: any, userId: number, locationId: number, weather: WeatherData): Promise<void> {
        // Check if recent alert exists to prevent spam (e.g., last 1 hour)
        // For simplicity, we skip this check for now or rely on a simple DB query

        try {
            // Get location name
            const [location] = await db.select().from(locations).where(eq(locations.id, locationId)).limit(1);
            const locationName = location ? location.city : 'Unknown Location';

            const alertTitle = `${rule.ruleName}`;
            const message = `Alert triggered: ${rule.parameter} is ${weather[rule.parameter]} (Threshold: ${rule.operator} ${rule.thresholdValue}) in ${locationName}`;

            // Create alert
            const [result] = await db.insert(alerts).values({
                userId,
                locationId,
                alertTitle,
                message,
                severity: rule.priority,
                isRead: false,
                weatherData: JSON.stringify(weather),
            });

            const alertId = (result as any).insertId;

            logger.info('Alert generated', { alertId, userId, ruleId: rule.id });

            // Send notification
            const channels = rule.notifyChannels ? rule.notifyChannels.split(',') : ['in_app'];
            await notificationQueue.addNotification(alertId, userId, channels);

        } catch (error) {
            logger.error('Failed to trigger alert', { ruleId: rule.id, error: (error as Error).message });
        }
    }
}

export const alertService = new AlertService();
export default alertService;
