import { Response } from 'express';
import { eq, and } from 'drizzle-orm';
import { db } from '../config/database.js';
import { locations } from '../models/index.js';
import { AuthRequest } from '../types/index.js';
import { successResponse, errorResponse } from '../utils/helpers.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import weatherService from '../services/weatherService.js';

// Get all locations for user
export const getLocations = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;

    const userLocations = await db
        .select()
        .from(locations)
        .where(and(eq(locations.userId, user.id), eq(locations.isDeleted, false)));

    successResponse(res, userLocations);
});

// Get single location
export const getLocation = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const locationId = parseInt(req.params.id);

    const [location] = await db
        .select()
        .from(locations)
        .where(and(
            eq(locations.id, locationId),
            eq(locations.userId, user.id),
            eq(locations.isDeleted, false)
        ))
        .limit(1);

    if (!location) {
        errorResponse(res, 'Location not found', 404);
        return;
    }

    successResponse(res, location);
});

// Add location
export const addLocation = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const { locationName, nickname, city, state, country, latitude, longitude, timezone, isPrimary } = req.body;

    // If setting as primary, unset other primaries
    if (isPrimary) {
        await db.update(locations)
            .set({ isPrimary: false })
            .where(eq(locations.userId, user.id));
    }

    const [result] = await db.insert(locations).values({
        userId: user.id,
        locationName,
        nickname,
        city,
        state,
        country,
        latitude: latitude.toString(),
        longitude: longitude.toString(),
        timezone,
        isPrimary: isPrimary || false,
    });

    const createdId = Number((result as any).insertId);
    successResponse(res, {
        id: createdId,
        userId: user.id,
        locationName,
        nickname,
        city,
        state,
        country,
        latitude: latitude.toString(),
        longitude: longitude.toString(),
        timezone,
        isPrimary: Boolean(isPrimary),
    }, 'Location added', 201);
});

// Update location (explicit allowlist + ownership check before primary toggle)
export const updateLocation = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const locationId = parseInt(req.params.id, 10);
    const body = req.body || {};

    const [location] = await db
        .select()
        .from(locations)
        .where(and(
            eq(locations.id, locationId),
            eq(locations.userId, user.id),
            eq(locations.isDeleted, false)
        ))
        .limit(1);

    if (!location) {
        errorResponse(res, 'Location not found', 404);
        return;
    }

    const allowedUpdates: Partial<typeof locations.$inferInsert> = {};
    if (typeof body.locationName === 'string' && body.locationName.trim().length > 0 && body.locationName.trim().length <= 255) {
        allowedUpdates.locationName = body.locationName.trim();
    }
    if (body.nickname !== undefined) {
        allowedUpdates.nickname = body.nickname === null ? null : String(body.nickname).slice(0, 100);
    }
    if (typeof body.city === 'string' && body.city.trim().length > 0 && body.city.trim().length <= 100) {
        allowedUpdates.city = body.city.trim();
    }
    if (body.state !== undefined) {
        allowedUpdates.state = body.state === null ? null : String(body.state).slice(0, 100);
    }
    if (typeof body.country === 'string' && body.country.trim().length > 0 && body.country.trim().length <= 100) {
        allowedUpdates.country = body.country.trim();
    }
    if (body.zipCode !== undefined) {
        allowedUpdates.zipCode = body.zipCode === null ? null : String(body.zipCode).slice(0, 20);
    }
    if (body.latitude !== undefined) {
        const lat = Number(body.latitude);
        if (isNaN(lat) || lat < -90 || lat > 90) {
            errorResponse(res, 'Valid latitude (-90 to 90) is required', 400);
            return;
        }
        allowedUpdates.latitude = lat.toString();
    }
    if (body.longitude !== undefined) {
        const lon = Number(body.longitude);
        if (isNaN(lon) || lon < -180 || lon > 180) {
            errorResponse(res, 'Valid longitude (-180 to 180) is required', 400);
            return;
        }
        allowedUpdates.longitude = lon.toString();
    }
    if (body.timezone !== undefined) {
        allowedUpdates.timezone = body.timezone === null ? null : String(body.timezone).slice(0, 50);
    }
    if (typeof body.isActive === 'boolean') {
        allowedUpdates.isActive = body.isActive;
    }
    if (typeof body.isPrimary === 'boolean') {
        allowedUpdates.isPrimary = body.isPrimary;
    }

    if (Object.keys(allowedUpdates).length === 0) {
        errorResponse(res, 'No valid location fields provided', 400);
        return;
    }

    await db.transaction(async (tx) => {
        if (allowedUpdates.isPrimary === true) {
            await tx.update(locations)
                .set({ isPrimary: false })
                .where(eq(locations.userId, user.id));
        }
        await tx.update(locations)
            .set(allowedUpdates)
            .where(and(eq(locations.id, locationId), eq(locations.userId, user.id)));
    });

    successResponse(res, allowedUpdates, 'Location updated');
});

// Delete location (soft delete)
export const deleteLocation = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const locationId = parseInt(req.params.id);

    const [location] = await db
        .select()
        .from(locations)
        .where(and(
            eq(locations.id, locationId),
            eq(locations.userId, user.id),
            eq(locations.isDeleted, false)
        ))
        .limit(1);

    if (!location) {
        errorResponse(res, 'Location not found', 404);
        return;
    }

    await db.update(locations).set({ isDeleted: true }).where(eq(locations.id, locationId));

    successResponse(res, null, 'Location deleted');
});

// Set primary location (verifies ownership/existence before unsetting existing primary)
export const setPrimaryLocation = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const locationId = parseInt(req.params.id, 10);

    const [location] = await db
        .select({ id: locations.id })
        .from(locations)
        .where(and(
            eq(locations.id, locationId),
            eq(locations.userId, user.id),
            eq(locations.isDeleted, false)
        ))
        .limit(1);

    if (!location) {
        errorResponse(res, 'Location not found', 404);
        return;
    }

    await db.transaction(async (tx) => {
        await tx.update(locations)
            .set({ isPrimary: false })
            .where(eq(locations.userId, user.id));

        await tx.update(locations)
            .set({ isPrimary: true })
            .where(and(eq(locations.id, locationId), eq(locations.userId, user.id)));
    });

    successResponse(res, null, 'Primary location updated');
});

// Search locations
export const searchLocations = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const query = req.query.q as string;

    if (!query || query.length < 2) {
        errorResponse(res, 'Search query must be at least 2 characters', 400);
        return;
    }

    const results = await weatherService.searchLocations(query);

    successResponse(res, results);
});

// Reverse geocode (lat/lon to location)
export const reverseGeocode = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const lat = parseFloat(req.query.lat as string);
    const lon = parseFloat(req.query.lon as string);

    if (isNaN(lat) || isNaN(lon)) {
        errorResponse(res, 'Invalid coordinates', 400);
        return;
    }

    const result = await weatherService.reverseGeocode(lat, lon);

    if (!result) {
        errorResponse(res, 'Location not found', 404);
        return;
    }

    successResponse(res, result);
});

// Auto-detect location from IP
export const detectLocation = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    try {
        const { default: axios } = await import('axios');
        // Use ip-api.com (free, no API key needed, 45 req/min)
        const clientIp = req.ip === '::1' || req.ip === '127.0.0.1'
            ? '' // Let ip-api use the server's public IP for local dev
            : req.ip;

        const url = clientIp
            ? `http://ip-api.com/json/${clientIp}?fields=status,message,country,regionName,city,zip,lat,lon,timezone`
            : `http://ip-api.com/json/?fields=status,message,country,regionName,city,zip,lat,lon,timezone`;

        const response = await axios.get(url, { timeout: 5000 });

        if (response.data.status === 'fail') {
            errorResponse(res, 'Could not detect location', 400);
            return;
        }

        successResponse(res, {
            city: response.data.city,
            state: response.data.regionName,
            country: response.data.country,
            zipCode: response.data.zip,
            latitude: response.data.lat,
            longitude: response.data.lon,
            timezone: response.data.timezone,
        });
    } catch (error) {
        errorResponse(res, 'Location detection failed', 500);
    }
});

export default {
    getLocations,
    getLocation,
    addLocation,
    updateLocation,
    deleteLocation,
    setPrimaryLocation,
    searchLocations,
    reverseGeocode,
    detectLocation,
};

