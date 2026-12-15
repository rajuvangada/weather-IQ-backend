import { Response } from 'express';
import { eq, and, desc } from 'drizzle-orm';
import { db } from '../config/database.js';
import { alertRules, alerts, locations, notifications } from '../models/index.js';
import { AuthRequest } from '../types/index.js';
import { successResponse, errorResponse, getPagination } from '../utils/helpers.js';
import { asyncHandler } from '../middleware/errorHandler.js';


// Get alert rules
export const getRules = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;

    const rules = await db
        .select()
        .from(alertRules)
        .where(eq(alertRules.userId, user.id))
        .orderBy(desc(alertRules.createdAt));

    successResponse(res, rules);
});

// Get single rule
export const getRule = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const ruleId = parseInt(req.params.id);

    const [rule] = await db
        .select()
        .from(alertRules)
        .where(and(eq(alertRules.id, ruleId), eq(alertRules.userId, user.id)))
        .limit(1);

    if (!rule) {
        errorResponse(res, 'Rule not found', 404);
        return;
    }

    successResponse(res, rule);
});

// Create rule
export const createRule = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const { ruleName, ruleDescription, conditionType, parameter, operator, thresholdValue, priority, locationId, notifyChannels } = req.body;

    let normalizedLocationId: number | null = null;
    if (locationId !== undefined && locationId !== null && locationId !== '') {
        normalizedLocationId = Number(locationId);
        if (!Number.isInteger(normalizedLocationId) || normalizedLocationId <= 0) {
            errorResponse(res, 'Invalid location ID', 400);
            return;
        }
        const [ownedLocation] = await db
            .select({ id: locations.id })
            .from(locations)
            .where(and(
                eq(locations.id, normalizedLocationId),
                eq(locations.userId, user.id),
                eq(locations.isDeleted, false)
            ))
            .limit(1);
        if (!ownedLocation) {
            errorResponse(res, 'Location not found', 404);
            return;
        }
    }

    const [result] = await db.insert(alertRules).values({
        userId: user.id,
        ruleName,
        ruleDescription,
        conditionType: conditionType || parameter,
        parameter: parameter || conditionType,
        operator,
        thresholdValue: thresholdValue.toString(),
        priority: priority || 'medium',
        locationId: normalizedLocationId,
        notifyChannels: notifyChannels || 'in_app',
    });

    const createdId = Number((result as any).insertId);
    successResponse(res, {
        id: createdId,
        userId: user.id,
        ruleName,
        ruleDescription,
        conditionType: conditionType || parameter,
        parameter: parameter || conditionType,
        operator,
        thresholdValue: thresholdValue.toString(),
        priority: priority || 'medium',
        locationId: normalizedLocationId,
        notifyChannels: notifyChannels || 'in_app',
    }, 'Rule created', 201);
});

// Update rule (explicit allowlist + location ownership validation)
export const updateRule = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const ruleId = parseInt(req.params.id, 10);
    const body = req.body || {};

    const [rule] = await db
        .select()
        .from(alertRules)
        .where(and(eq(alertRules.id, ruleId), eq(alertRules.userId, user.id)))
        .limit(1);

    if (!rule) {
        errorResponse(res, 'Rule not found', 404);
        return;
    }

    const allowedUpdates: Partial<typeof alertRules.$inferInsert> = {};
    if (typeof body.ruleName === 'string' && body.ruleName.trim().length > 0 && body.ruleName.trim().length <= 100) {
        allowedUpdates.ruleName = body.ruleName.trim();
    }
    if (body.ruleDescription !== undefined) {
        allowedUpdates.ruleDescription = body.ruleDescription === null ? null : String(body.ruleDescription);
    }
    if (typeof body.conditionType === 'string' && body.conditionType.length <= 50) {
        allowedUpdates.conditionType = body.conditionType;
    }
    if (typeof body.parameter === 'string' && body.parameter.length <= 50) {
        allowedUpdates.parameter = body.parameter;
    }
    if (typeof body.operator === 'string' && ['>', '<', '=', 'gt', 'lt', 'eq', 'gte', 'lte'].includes(body.operator)) {
        allowedUpdates.operator = body.operator;
    }
    if (body.thresholdValue !== undefined && !isNaN(Number(body.thresholdValue))) {
        allowedUpdates.thresholdValue = Number(body.thresholdValue).toString();
    }
    if (typeof body.logicOperator === 'string' && ['AND', 'OR'].includes(body.logicOperator.toUpperCase())) {
        allowedUpdates.logicOperator = body.logicOperator.toUpperCase();
    }
    if (typeof body.priority === 'string' && ['critical', 'high', 'medium', 'low', 'info'].includes(body.priority)) {
        allowedUpdates.priority = body.priority as typeof alertRules.$inferInsert.priority;
    }
    if (typeof body.isActive === 'boolean') {
        allowedUpdates.isActive = body.isActive;
    }
    if (body.cooldownMinutes !== undefined && Number.isInteger(Number(body.cooldownMinutes)) && Number(body.cooldownMinutes) >= 0) {
        allowedUpdates.cooldownMinutes = Number(body.cooldownMinutes);
    }
    if (typeof body.notifyChannels === 'string' && body.notifyChannels.length <= 255) {
        allowedUpdates.notifyChannels = body.notifyChannels;
    }
    if (body.timeRestrictions !== undefined) {
        allowedUpdates.timeRestrictions = body.timeRestrictions === null ? null : String(body.timeRestrictions);
    }
    if (body.locationId !== undefined) {
        if (body.locationId === null || body.locationId === '') {
            allowedUpdates.locationId = null;
        } else {
            const locId = Number(body.locationId);
            if (!Number.isInteger(locId) || locId <= 0) {
                errorResponse(res, 'Invalid location ID', 400);
                return;
            }
            const [ownedLocation] = await db
                .select({ id: locations.id })
                .from(locations)
                .where(and(
                    eq(locations.id, locId),
                    eq(locations.userId, user.id),
                    eq(locations.isDeleted, false)
                ))
                .limit(1);
            if (!ownedLocation) {
                errorResponse(res, 'Location not found', 404);
                return;
            }
            allowedUpdates.locationId = locId;
        }
    }

    if (Object.keys(allowedUpdates).length === 0) {
        errorResponse(res, 'No valid rule fields provided', 400);
        return;
    }

    await db.update(alertRules).set(allowedUpdates).where(and(eq(alertRules.id, ruleId), eq(alertRules.userId, user.id)));

    successResponse(res, allowedUpdates, 'Rule updated');
});

// Delete rule
export const deleteRule = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const ruleId = parseInt(req.params.id);

    await db.delete(alertRules).where(and(eq(alertRules.id, ruleId), eq(alertRules.userId, user.id)));

    successResponse(res, null, 'Rule deleted');
});

// Toggle rule active status
export const toggleRule = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const ruleId = parseInt(req.params.id);

    const [rule] = await db
        .select()
        .from(alertRules)
        .where(and(eq(alertRules.id, ruleId), eq(alertRules.userId, user.id)))
        .limit(1);

    if (!rule) {
        errorResponse(res, 'Rule not found', 404);
        return;
    }

    await db.update(alertRules).set({ isActive: !rule.isActive }).where(eq(alertRules.id, ruleId));

    successResponse(res, { isActive: !rule.isActive }, 'Rule toggled');
});

// Get rule templates
export const getRuleTemplates = asyncHandler(async (_req: AuthRequest, res: Response): Promise<void> => {
    const templates = [
        { name: 'High Temperature Alert', description: 'Alert when temperature exceeds 35°C', conditionType: 'temperature', parameter: 'temperature', operator: 'gt', thresholdValue: 35, priority: 'high' },
        { name: 'Low Temperature Alert', description: 'Alert when temperature drops below 0°C', conditionType: 'temperature', parameter: 'temperature', operator: 'lt', thresholdValue: 0, priority: 'medium' },
        { name: 'Heavy Rain Alert', description: 'Alert when precipitation probability exceeds 80%', conditionType: 'precipitation', parameter: 'precipitation', operator: 'gt', thresholdValue: 80, priority: 'high' },
        { name: 'Strong Wind Alert', description: 'Alert when wind speed exceeds 50 km/h', conditionType: 'wind', parameter: 'wind', operator: 'gt', thresholdValue: 50, priority: 'high' },
        { name: 'Poor Air Quality', description: 'Alert when AQI exceeds 100', conditionType: 'aqi', parameter: 'aqi', operator: 'gt', thresholdValue: 100, priority: 'medium' },
        { name: 'High UV Alert', description: 'Alert when UV index exceeds 8', conditionType: 'uv', parameter: 'uv', operator: 'gt', thresholdValue: 8, priority: 'high' },
    ];

    successResponse(res, templates);
});

// Get alerts
export const getAlerts = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const { page, limit, offset } = getPagination(req.query);
    const { severity, locationId } = req.query;

    const conditions = [eq(alerts.userId, user.id)];

    if (severity && severity !== 'all') {
        conditions.push(eq(alerts.severity, severity as any));
    }

    if (locationId && locationId !== 'all') {
        conditions.push(eq(alerts.locationId, parseInt(locationId as string)));
    }

    const userAlerts = await db
        .select()
        .from(alerts)
        .where(and(...conditions))
        .orderBy(desc(alerts.createdAt))
        .limit(limit)
        .offset(offset);

    const [countResult] = await db
        .select({ count: db.$count(alerts) })
        .from(alerts)
        .where(and(...conditions));

    successResponse(res, {
        alerts: userAlerts,
        pagination: {
            page,
            limit,
            total: countResult?.count || 0,
            hasMore: offset + userAlerts.length < (countResult?.count || 0)
        }
    });
});

// Acknowledge alert
export const acknowledgeAlert = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const alertId = parseInt(req.params.id);

    await db.update(alerts)
        .set({ isRead: true, acknowledgedAt: new Date() })
        .where(and(eq(alerts.id, alertId), eq(alerts.userId, user.id)));

    successResponse(res, null, 'Alert acknowledged');
});

// Dismiss alert (verifies ownership first; scopes notification delete by userId)
export const dismissAlert = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const alertId = parseInt(req.params.id, 10);

    if (!Number.isInteger(alertId) || alertId <= 0) {
        errorResponse(res, 'Invalid alert ID', 400);
        return;
    }

    const [existingAlert] = await db
        .select({ id: alerts.id })
        .from(alerts)
        .where(and(eq(alerts.id, alertId), eq(alerts.userId, user.id)))
        .limit(1);

    if (!existingAlert) {
        errorResponse(res, 'Alert not found', 404);
        return;
    }

    await db.transaction(async (tx) => {
        // Delete associated notifications scoped strictly to the owning user first to avoid FK issues
        await tx.delete(notifications).where(and(eq(notifications.alertId, alertId), eq(notifications.userId, user.id)));
        await tx.delete(alerts).where(and(eq(alerts.id, alertId), eq(alerts.userId, user.id)));
    });

    // Emit socket event
    import('../config/socket.js').then(s => s.emitAlertDismissed(user.id, alertId)).catch(err => console.error('Socket emit failed', err));

    successResponse(res, null, 'Alert dismissed');
});

// Dismiss all alerts
export const dismissAllAlerts = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;

    // Delete all user's notifications first (or at least those linked to alerts)
    // Since notifications are linked to alerts, and alerts are linked to users.
    // Ideally we filter notifications by userId too, which schema supports.
    await db.delete(notifications).where(eq(notifications.userId, user.id));

    await db.delete(alerts).where(eq(alerts.userId, user.id));

    // Emit socket event for "all" (can use -1 or similar or a specific event)
    import('../config/socket.js').then(s => s.emitAlertDismissed(user.id, -1)).catch(err => console.error('Socket emit failed', err));

    successResponse(res, null, 'All alerts dismissed');
});

// Get active alerts
export const getActiveAlerts = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;

    const activeAlerts = await db
        .select()
        .from(alerts)
        .where(and(eq(alerts.userId, user.id), eq(alerts.isRead, false)))
        .orderBy(desc(alerts.createdAt))
        .limit(50);

    successResponse(res, activeAlerts);
});

// Test a rule against current conditions
export const testRule = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    // Support both parameter (new) and conditionType (legacy)
    const { parameter, conditionType, operator, thresholdValue, locationId } = req.body;
    const ruleParam = parameter || conditionType;

    if (!locationId) {
        errorResponse(res, 'Location ID is required to test rule', 400);
        return;
    }

    const [location] = await db
        .select()
        .from(locations)
        .where(and(eq(locations.id, locationId), eq(locations.userId, user.id)))
        .limit(1);

    if (!location) {
        errorResponse(res, 'Location not found', 404);
        return;
    }

    // Import weather service dynamically to avoid circular deps
    const { default: weatherService } = await import('../services/weatherService.js');
    const weather = await weatherService.getCurrentWeather(
        parseFloat(location.latitude),
        parseFloat(location.longitude)
    );

    if (!weather) {
        errorResponse(res, 'Could not fetch current weather', 500);
        return;
    }

    // Get the parameter value from weather data
    const paramMap: Record<string, number> = {
        temperature: weather.temperature,
        humidity: weather.humidity,
        wind: weather.windSpeed,
        windSpeed: weather.windSpeed,
        pressure: weather.pressure,
        aqi: weather.aqi || 0,
        uv: weather.uvIndex || 0,
        uvIndex: weather.uvIndex || 0,
    };

    const currentValue = paramMap[ruleParam];
    if (currentValue === undefined) {
        errorResponse(res, `Unknown parameter: ${ruleParam}`, 400);
        return;
    }

    const threshold = parseFloat(thresholdValue);
    let wouldTrigger = false;

    switch (operator) {
        case 'gt': wouldTrigger = currentValue > threshold; break;
        case 'gte': wouldTrigger = currentValue >= threshold; break;
        case 'lt': wouldTrigger = currentValue < threshold; break;
        case 'lte': wouldTrigger = currentValue <= threshold; break;
        case 'eq': wouldTrigger = currentValue === threshold; break;
        default: wouldTrigger = false;
    }

    successResponse(res, {
        wouldTrigger,
        currentValue,
        threshold,
        operator,
        parameter,
        location: location.city,
    });
});

// Get alert history with filters
export const getAlertHistory = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const { page, limit, offset } = getPagination(req.query);

    const conditions = [eq(alerts.userId, user.id)];

    const history = await db
        .select()
        .from(alerts)
        .where(and(...conditions))
        .orderBy(desc(alerts.createdAt))
        .limit(limit)
        .offset(offset);

    successResponse(res, { history, pagination: { page, limit } });
});

export default {
    getRules,
    getRule,
    createRule,
    updateRule,
    deleteRule,
    toggleRule,
    getRuleTemplates,
    getAlerts,
    acknowledgeAlert,
    dismissAlert,
    dismissAllAlerts,
    getActiveAlerts,
    testRule,
    getAlertHistory,
};

