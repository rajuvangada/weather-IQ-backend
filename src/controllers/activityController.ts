import { Response } from 'express';
import { eq, and, gte } from 'drizzle-orm';
import { db } from '../config/database.js';
import { activities } from '../models/activity.js';
import { locations } from '../models/location.js';
import { AuthRequest } from '../types/index.js';
import { successResponse, errorResponse } from '../utils/helpers.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import weatherService from '../services/weatherService.js';

// Get all activities for user
export const getActivities = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const userId = req.user!.id;

    const userActivities = await db
        .select()
        .from(activities)
        .where(eq(activities.userId, userId));

    successResponse(res, { activities: userActivities });
});

// Create new activity
export const createActivity = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const userId = req.user!.id;
    const { activityName, description, minTemp, maxTemp, maxWindSpeed, maxPrecipProb, scheduledDate, scheduledTime } = req.body;

    if (!activityName) {
        errorResponse(res, 'Activity name is required', 400);
        return;
    }

    const [result] = await db.insert(activities).values({
        userId,
        activityName,
        description,
        minTemp,
        maxTemp,
        maxWindSpeed,
        maxPrecipProb,
        scheduledDate,
        scheduledTime,
    });

    const activityId = (result as any).insertId;

    successResponse(res, {
        activity: {
            id: activityId,
            activityName,
            description,
            minTemp,
            maxTemp,
            maxWindSpeed,
            maxPrecipProb,
            scheduledDate,
            scheduledTime
        }
    }, 'Activity created', 201);
});

// Get activity by ID
export const getActivity = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const userId = req.user!.id;
    const activityId = parseInt(req.params.id);

    const [activity] = await db
        .select()
        .from(activities)
        .where(and(eq(activities.id, activityId), eq(activities.userId, userId)))
        .limit(1);

    if (!activity) {
        errorResponse(res, 'Activity not found', 404);
        return;
    }

    successResponse(res, { activity });
});

// Update activity
export const updateActivity = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const userId = req.user!.id;
    const activityId = parseInt(req.params.id);
    const updates = req.body;

    const [existing] = await db
        .select()
        .from(activities)
        .where(and(eq(activities.id, activityId), eq(activities.userId, userId)))
        .limit(1);

    if (!existing) {
        errorResponse(res, 'Activity not found', 404);
        return;
    }

    await db.update(activities).set(updates).where(eq(activities.id, activityId));

    successResponse(res, { activity: { ...existing, ...updates } }, 'Activity updated');
});

// Delete activity
export const deleteActivity = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const userId = req.user!.id;
    const activityId = parseInt(req.params.id);

    const [existing] = await db
        .select()
        .from(activities)
        .where(and(eq(activities.id, activityId), eq(activities.userId, userId)))
        .limit(1);

    if (!existing) {
        errorResponse(res, 'Activity not found', 404);
        return;
    }

    await db.delete(activities).where(eq(activities.id, activityId));

    successResponse(res, null, 'Activity deleted');
});

// Check weather suitability for activity
export const checkWeatherSuitability = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const userId = req.user!.id;
    const activityId = parseInt(req.params.id);
    const { locationId } = req.body;

    const [activity] = await db
        .select()
        .from(activities)
        .where(and(eq(activities.id, activityId), eq(activities.userId, userId)))
        .limit(1);

    if (!activity) {
        errorResponse(res, 'Activity not found', 404);
        return;
    }

    const [location] = await db
        .select()
        .from(locations)
        .where(and(eq(locations.id, locationId), eq(locations.userId, userId)))
        .limit(1);

    if (!location) {
        errorResponse(res, 'Location not found', 404);
        return;
    }

    const weather = await weatherService.getCurrentWeather(
        parseFloat(location.latitude),
        parseFloat(location.longitude)
    );

    if (!weather) {
        errorResponse(res, 'Failed to fetch weather data', 500);
        return;
    }

    // Calculate suitability score
    let score = 100;
    const issues: string[] = [];

    if (activity.minTemp && weather.temperature < activity.minTemp) {
        score -= 25;
        issues.push(`Temperature (${Math.round(weather.temperature)}°C) is below minimum (${activity.minTemp}°C)`);
    }
    if (activity.maxTemp && weather.temperature > activity.maxTemp) {
        score -= 25;
        issues.push(`Temperature (${Math.round(weather.temperature)}°C) is above maximum (${activity.maxTemp}°C)`);
    }
    if (activity.maxWindSpeed && weather.windSpeed > activity.maxWindSpeed) {
        score -= 25;
        issues.push(`Wind speed (${weather.windSpeed} m/s) exceeds maximum (${activity.maxWindSpeed} m/s)`);
    }

    const suitability = score >= 75 ? 'excellent' : score >= 50 ? 'fair' : 'poor';

    successResponse(res, {
        activity: activity.activityName,
        location: location.city,
        weather: {
            temperature: weather.temperature,
            windSpeed: weather.windSpeed,
            condition: weather.weatherCondition,
        },
        suitability: {
            score,
            rating: suitability,
            issues,
        },
    });
});

// Get activity recommendations
export const getRecommendations = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const userId = req.user!.id;
    const locationId = req.query.locationId ? parseInt(req.query.locationId as string) : null;

    const userActivities = await db
        .select()
        .from(activities)
        .where(eq(activities.userId, userId));

    if (userActivities.length === 0) {
        successResponse(res, { recommendations: [], message: 'No activities configured' });
        return;
    }

    let location;
    if (locationId) {
        [location] = await db
            .select()
            .from(locations)
            .where(and(eq(locations.id, locationId), eq(locations.userId, userId)))
            .limit(1);
    } else {
        [location] = await db
            .select()
            .from(locations)
            .where(and(eq(locations.userId, userId), eq(locations.isPrimary, true)))
            .limit(1);
    }

    if (!location) {
        errorResponse(res, 'No location found', 404);
        return;
    }

    const forecast = await weatherService.getHourlyForecast(
        parseFloat(location.latitude),
        parseFloat(location.longitude)
    );

    const recommendations = userActivities.map(activity => {
        const bestTimes = forecast.map((hour, idx) => {
            let score = 100;

            if (activity.minTemp && hour.temperature < activity.minTemp) score -= 30;
            if (activity.maxTemp && hour.temperature > activity.maxTemp) score -= 30;
            if (activity.maxWindSpeed && hour.windSpeed > activity.maxWindSpeed) score -= 25;
            if (activity.maxPrecipProb && hour.precipitationProb > activity.maxPrecipProb) score -= 25;

            return { hour: idx, score, time: hour.forecastDate };
        }).filter(t => t.score >= 70);

        return {
            activity: activity.activityName,
            bestTimes,
        };
    });

    successResponse(res, { recommendations, location: location.city });
});

export default {
    getActivities,
    createActivity,
    getActivity,
    updateActivity,
    deleteActivity,
    checkWeatherSuitability,
    getRecommendations,
};
