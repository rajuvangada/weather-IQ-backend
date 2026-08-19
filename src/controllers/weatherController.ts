import { Response } from 'express';
import { eq, and, desc } from 'drizzle-orm';
import { db } from '../config/database.js';
import { locations, weatherData, weatherForecast, weatherPredictions } from '../models/index.js';
import { AuthRequest } from '../types/index.js';
import { successResponse, errorResponse } from '../utils/helpers.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import weatherService from '../services/weatherService.js';

// Get current weather for a location
export const getCurrentWeather = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const locationId = parseInt(req.params.locationId);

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

    const weather = await weatherService.getCurrentWeather(
        parseFloat(location.latitude),
        parseFloat(location.longitude)
    );

    if (!weather) {
        errorResponse(res, 'Failed to fetch weather data', 500);
        return;
    }

    // Save to weather history (fire and forget or await if critical)
    try {
        await db.insert(weatherData).values({
            locationId: location.id,
            temperature: weather.temperature.toString(),
            feelsLike: weather.feelsLike.toString(),
            humidity: weather.humidity,
            pressure: weather.pressure,
            windSpeed: weather.windSpeed.toString(),
            windDirection: weather.windDirection,
            visibility: weather.visibility,
            cloudCover: weather.cloudCover,
            uvIndex: (weather.uvIndex || 0).toString(),
            aqi: weather.aqi || 0,
            weatherCondition: weather.weatherCondition,
            weatherDescription: weather.weatherDescription,
            weatherIcon: weather.weatherIcon,
            sunrise: weather.sunrise,
            sunset: weather.sunset,
        });

        // Trigger Alert Service (User Rules)
        import('../services/alertService.js').then(s => {
            s.alertService.checkAlertRules(user.id, location.id, {
                temperature: weather.temperature,
                humidity: weather.humidity,
                windSpeed: weather.windSpeed,
                pressure: weather.pressure,
                uvIndex: weather.uvIndex || 0,
                aqi: weather.aqi || 0,
            });
        }).catch(err => console.error('Failed to trigger Alert Service', err));

        // Trigger ML predictions (async)
        Promise.allSettled([
            import('../services/predictionService.js').then(m => {
                m.predictionService.generateTemperaturePrediction(location.id);
                m.predictionService.checkSevereWeather(location.id, user.id, {
                    temperature: weather.temperature,
                    pressure: weather.pressure,
                    humidity: weather.humidity,
                    windSpeed: weather.windSpeed
                });
            })
        ]).catch(err => console.error('Failed to trigger ML services', err));

    } catch (dbError) {
        console.error('Failed to save weather history:', dbError);
        // Continue to return response even if DB save fails
    }

    successResponse(res, { location, weather });
});

// Get hourly forecast
export const getHourlyForecast = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const locationId = parseInt(req.params.locationId);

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

    const forecast = await weatherService.getHourlyForecast(
        parseFloat(location.latitude),
        parseFloat(location.longitude)
    );

    successResponse(res, { location, forecast });
});

// Get daily forecast
export const getDailyForecast = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const locationId = parseInt(req.params.locationId);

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

    const forecast = await weatherService.getDailyForecast(
        parseFloat(location.latitude),
        parseFloat(location.longitude)
    );

    successResponse(res, { location, forecast });
});

// Get weather for multiple locations
export const getMultipleWeather = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;

    const userLocations = await db
        .select()
        .from(locations)
        .where(and(eq(locations.userId, user.id), eq(locations.isDeleted, false)));

    const weatherData = await Promise.all(
        userLocations.map(async (location) => {
            const weather = await weatherService.getCurrentWeather(
                parseFloat(location.latitude),
                parseFloat(location.longitude)
            );
            return { location, weather };
        })
    );

    successResponse(res, weatherData);
});

// Refresh weather data
// Refresh weather data
export const refreshWeather = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const locationId = parseInt(req.params.locationId);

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

    // Force refresh by clearing cache would happen in weatherService
    const weather = await weatherService.getCurrentWeather(
        parseFloat(location.latitude),
        parseFloat(location.longitude)
    );

    if (weather) {
        // Save to weather history
        try {
            await db.insert(weatherData).values({
                locationId: location.id,
                temperature: weather.temperature.toString(),
                feelsLike: weather.feelsLike.toString(),
                humidity: weather.humidity,
                pressure: weather.pressure,
                windSpeed: weather.windSpeed.toString(),
                windDirection: weather.windDirection,
                visibility: weather.visibility,
                cloudCover: weather.cloudCover,
                uvIndex: (weather.uvIndex || 0).toString(),
                aqi: weather.aqi || 0,
                weatherCondition: weather.weatherCondition,
                weatherDescription: weather.weatherDescription,
                weatherIcon: weather.weatherIcon,
                sunrise: weather.sunrise,
                sunset: weather.sunset,
            });

            // Trigger Alert Service (User Rules)
            import('../services/alertService.js').then(s => {
                s.alertService.checkAlertRules(user.id, location.id, {
                    temperature: weather.temperature,
                    humidity: weather.humidity,
                    windSpeed: weather.windSpeed,
                    pressure: weather.pressure,
                    uvIndex: weather.uvIndex || 0,
                    aqi: weather.aqi || 0,
                });
            }).catch(err => console.error('Failed to trigger Alert Service', err));

            // Trigger ML predictions (async)
            Promise.allSettled([
                import('../services/predictionService.js').then(m => {
                    m.predictionService.generateTemperaturePrediction(location.id);
                    m.predictionService.checkSevereWeather(location.id, user.id, {
                        temperature: weather.temperature,
                        pressure: weather.pressure,
                        humidity: weather.humidity,
                        windSpeed: weather.windSpeed
                    });
                })
            ]).catch(err => console.error('Failed to trigger ML services', err));
        } catch (dbError) {
            console.error('Failed to save weather history:', dbError);
        }
    }

    successResponse(res, { location, weather }, 'Weather data refreshed');
});

// Get historical weather
export const getHistoricalWeather = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const locationId = parseInt(req.params.locationId);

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

    const historicalData = await db
        .select()
        .from(weatherData)
        .where(eq(weatherData.locationId, locationId))
        .orderBy(desc(weatherData.fetchedAt))
        .limit(100);

    successResponse(res, { location, history: historicalData });
});

// Get radar imagery tile URLs
export const getRadarImagery = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const locationId = parseInt(req.params.locationId);

    const [location] = await db
        .select()
        .from(locations)
        .where(and(eq(locations.id, locationId), eq(locations.userId, user.id)))
        .limit(1);

    if (!location) {
        errorResponse(res, 'Location not found', 404);
        return;
    }

    const OWM_API_KEY = process.env.OWM_API_KEY;
    const lat = parseFloat(location.latitude);
    const lon = parseFloat(location.longitude);

    // OpenWeatherMap weather map tile layers
    const layers = {
        precipitation: `https://tile.openweathermap.org/map/precipitation_new/{z}/{x}/{y}.png?appid=${OWM_API_KEY}`,
        temperature: `https://tile.openweathermap.org/map/temp_new/{z}/{x}/{y}.png?appid=${OWM_API_KEY}`,
        wind: `https://tile.openweathermap.org/map/wind_new/{z}/{x}/{y}.png?appid=${OWM_API_KEY}`,
        clouds: `https://tile.openweathermap.org/map/clouds_new/{z}/{x}/{y}.png?appid=${OWM_API_KEY}`,
        pressure: `https://tile.openweathermap.org/map/pressure_new/{z}/{x}/{y}.png?appid=${OWM_API_KEY}`,
    };

    successResponse(res, {
        location: { lat, lon, name: location.city },
        layers,
        center: { lat, lon },
        zoom: 8,
    });
});

// Get official weather alerts
export const getWeatherAlerts = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const locationId = parseInt(req.params.locationId);

    const [location] = await db
        .select()
        .from(locations)
        .where(and(eq(locations.id, locationId), eq(locations.userId, user.id)))
        .limit(1);

    if (!location) {
        errorResponse(res, 'Location not found', 404);
        return;
    }

    const OWM_API_KEY = process.env.OWM_API_KEY;

    try {
        const { default: axios } = await import('axios');
        const response = await axios.get(`https://api.openweathermap.org/data/3.0/onecall`, {
            params: {
                lat: parseFloat(location.latitude),
                lon: parseFloat(location.longitude),
                appid: OWM_API_KEY,
                exclude: 'minutely,hourly,daily,current',
            },
            timeout: 10000,
        });

        const weatherAlerts = response.data.alerts || [];

        successResponse(res, {
            location: location.city,
            alerts: weatherAlerts.map((alert: any) => ({
                event: alert.event,
                sender: alert.sender_name,
                start: new Date(alert.start * 1000),
                end: new Date(alert.end * 1000),
                description: alert.description,
                tags: alert.tags || [],
            })),
        });
    } catch (error) {
        // Fallback: return empty alerts
        successResponse(res, { location: location.city, alerts: [] });
    }
});

// Get ML predictions for a location
export const getMLPredictions = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const locationId = parseInt(req.params.locationId);

    const [location] = await db
        .select()
        .from(locations)
        .where(and(eq(locations.id, locationId), eq(locations.userId, user.id)))
        .limit(1);

    if (!location) {
        errorResponse(res, 'Location not found', 404);
        return;
    }

    const predictions = await db
        .select()
        .from(weatherPredictions)
        .where(eq(weatherPredictions.locationId, locationId))
        .orderBy(desc(weatherPredictions.predictionDate))
        .limit(24);

    successResponse(res, predictions);
});

export default {
    getCurrentWeather,
    getHourlyForecast,
    getDailyForecast,
    getMultipleWeather,
    refreshWeather,
    getHistoricalWeather,
    getRadarImagery,
    getWeatherAlerts,
    getMLPredictions,
};

