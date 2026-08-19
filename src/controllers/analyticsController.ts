import { Response } from 'express';
import { eq, and, count, desc, gte, inArray } from 'drizzle-orm';
import { db } from '../config/database.js';
import { locations, alerts, weatherData, weatherPredictions } from '../models/index.js';
import { AuthRequest } from '../types/index.js';
import { successResponse } from '../utils/helpers.js';
import { asyncHandler } from '../middleware/errorHandler.js';

// Get dashboard stats
export const getDashboardStats = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [locationCount] = await db
        .select({ count: count() })
        .from(locations)
        .where(and(eq(locations.userId, user.id), eq(locations.isDeleted, false)));

    const [activeAlertCount] = await db
        .select({ count: count() })
        .from(alerts)
        .where(and(eq(alerts.userId, user.id), eq(alerts.isRead, false)));

    const [todayAlertCount] = await db
        .select({ count: count() })
        .from(alerts)
        .where(and(eq(alerts.userId, user.id), gte(alerts.createdAt, today)));

    successResponse(res, {
        totalLocations: Number(locationCount.count),
        activeAlerts: Number(activeAlertCount.count),
        todayAlerts: Number(todayAlertCount.count),
    });
});

// Get weather trends
export const getWeatherTrends = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const locationId = parseInt(req.params.locationId);

    const [location] = await db
        .select()
        .from(locations)
        .where(and(eq(locations.id, locationId), eq(locations.userId, user.id)))
        .limit(1);

    if (!location) {
        successResponse(res, { trends: [] });
        return;
    }

    const trends = await db
        .select()
        .from(weatherData)
        .where(eq(weatherData.locationId, locationId))
        .orderBy(desc(weatherData.fetchedAt))
        .limit(168); // Last 7 days hourly

    successResponse(res, { location, trends });
});

// Get alert stats
export const getAlertStats = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;

    const [totalCount] = await db
        .select({ count: count() })
        .from(alerts)
        .where(eq(alerts.userId, user.id));

    const [acknowledgedCount] = await db
        .select({ count: count() })
        .from(alerts)
        .where(and(eq(alerts.userId, user.id), eq(alerts.isRead, true)));

    const severityStats = await db
        .select({
            severity: alerts.severity,
            count: count(),
        })
        .from(alerts)
        .where(eq(alerts.userId, user.id))
        .groupBy(alerts.severity);

    const bySeverity: Record<string, number> = {};
    severityStats.forEach((stat) => {
        bySeverity[stat.severity] = Number(stat.count);
    });

    successResponse(res, {
        total: Number(totalCount.count),
        acknowledged: Number(acknowledgedCount.count),
        bySeverity,
    });
});

// Get prediction accuracy
export const getPredictionAccuracy = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;

    // Get predictions with actual values for accuracy calculation
    const predictions = await db
        .select()
        .from(weatherPredictions)
        .innerJoin(locations, eq(weatherPredictions.locationId, locations.id))
        .where(eq(locations.userId, user.id))
        .limit(100);

    // Calculate accuracy metrics
    let totalPredictions = 0;
    let accurateCount = 0;

    predictions.forEach((p) => {
        if (p.weather_predictions.actualValue !== null) {
            totalPredictions++;
            const diff = Math.abs(
                Number(p.weather_predictions.predictedValue) -
                Number(p.weather_predictions.actualValue)
            );
            if (diff < Number(p.weather_predictions.predictedValue) * 0.1) {
                accurateCount++;
            }
        }
    });

    const accuracy = totalPredictions > 0 ? (accurateCount / totalPredictions) * 100 : 0;

    successResponse(res, {
        totalPredictions,
        accuracy: accuracy.toFixed(2),
        predictions: predictions.slice(0, 20),
    });
});

// Export weather data
export const exportWeatherData = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const { locationId, format = 'json' } = req.body;

    const data = await db
        .select()
        .from(weatherData)
        .innerJoin(locations, eq(weatherData.locationId, locations.id))
        .where(and(eq(locations.userId, user.id), locationId ? eq(locations.id, locationId) : undefined))
        .orderBy(desc(weatherData.fetchedAt))
        .limit(1000);

    if (format === 'csv') {
        const csv = data.map((d) =>
            `${d.weather_data.fetchedAt},${d.weather_data.temperature},${d.weather_data.humidity},${d.weather_data.windSpeed}`
        ).join('\n');

        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', 'attachment; filename=weather_export.csv');
        res.send('Date,Temperature,Humidity,Wind Speed\n' + csv);
        return;
    }

    successResponse(res, data);
});

// Get location comparison data
export const getLocationComparison = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const { locationIds } = req.query;

    if (!locationIds) {
        successResponse(res, []);
        return;
    }

    const ids = (locationIds as string).split(',').map(id => parseInt(id));

    const comparisonData = await db
        .select({
            locationId: weatherData.locationId,
            city: locations.city,
            temperature: weatherData.temperature,
            humidity: weatherData.humidity,
            fetchedAt: weatherData.fetchedAt
        })
        .from(weatherData)
        .innerJoin(locations, eq(weatherData.locationId, locations.id))
        .where(and(
            inArray(weatherData.locationId, ids),
            eq(locations.userId, user.id)
        ))
        .orderBy(desc(weatherData.fetchedAt))
        .limit(500);

    successResponse(res, comparisonData);
});

export default {
    getDashboardStats,
    getWeatherTrends,
    getAlertStats,
    getPredictionAccuracy,
    exportWeatherData,
    getLocationComparison,
};
