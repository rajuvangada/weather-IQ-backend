import { db } from '../config/database.js';
import { weatherData, weatherPredictions, alerts } from '../models/index.js';
import { eq, desc, and } from 'drizzle-orm';
import mlService from './mlService.js';
import { logger } from '../utils/logger.js';

class PredictionService {
    /**
     * Generate temperature predictions for a location
     * based on recent weather history
     */
    async generateTemperaturePrediction(locationId: number): Promise<void> {
        try {
            // 1. Fetch recent temperature history (last 24 hours)
            const history = await db
                .select({
                    temperature: weatherData.temperature,
                    fetchedAt: weatherData.fetchedAt,
                })
                .from(weatherData)
                .where(eq(weatherData.locationId, locationId))
                .orderBy(desc(weatherData.fetchedAt))
                .limit(24);

            if (history.length < 6) {
                logger.debug('Not enough history for prediction', { locationId, count: history.length });
                return;
            }

            // Prepare data for ML service (needs chronological order)
            const temperatures = history.reverse().map(h => Number(h.temperature));

            // 2. Call ML service
            const predictions = await mlService.predictTemperature(temperatures, 24);

            if (!predictions) {
                logger.warn('ML service returned no predictions', { locationId });
                return;
            }

            // 3. Store predictions
            const predictionValues = predictions.map(p => ({
                locationId,
                predictionType: 'temperature',
                predictionDate: new Date(Date.now() + p.hour * 3600000), // Future timestamp
                predictedValue: p.temperature.toFixed(2),
                confidence: p.confidence.toFixed(4),
                modelVersion: 'v1.0.0',
            }));

            await db.insert(weatherPredictions).values(predictionValues);

            logger.info('Generated temperature predictions', { locationId, count: predictions.length });

        } catch (error) {
            logger.error('Failed to generate predictions', {
                locationId,
                error: (error as Error).message
            });
        }
    }

    /**
     * Check for severe weather conditions and create alerts if necessary
     */
    async checkSevereWeather(locationId: number, userId: number, conditions: {
        temperature: number;
        pressure: number;
        humidity: number;
        windSpeed: number;
    }): Promise<void> {
        try {
            // 1. Call ML service
            const result = await mlService.predictSevereWeather(conditions);

            if (!result || result.overall_risk === 'Low') {
                return;
            }

            // 2. Process high-risk predictions
            for (const prediction of result.predictions) {
                if (prediction.probability > 0.7) { // High confidence threshold

                    // Check if similar alert already exists recently to avoid spam
                    // (Implementation simplified for now)

                    logger.info('Severe weather predicted', {
                        locationId,
                        type: prediction.type,
                        severity: prediction.severity
                    });

                    // Create an alert record
                    const [res] = await db.insert(alerts).values({
                        userId,
                        locationId,
                        alertTitle: `Severe Weather Warning: ${prediction.type}`,
                        message: `${prediction.description} (Confidence: ${Math.round(prediction.probability * 100)}%)`,
                        severity: prediction.severity as any,
                        isRead: false,
                        weatherData: JSON.stringify(conditions),
                    });

                    // Dispatch Notification
                    try {
                        const alertId = (res as any).insertId;
                        const { notificationQueue } = await import('./notificationQueue.js');
                        // Default to push and email for severe weather
                        await notificationQueue.addNotification(alertId, userId, ['push', 'email']);
                    } catch (notifyError) {
                        logger.error('Failed to dispatch severe weather notification', { error: (notifyError as Error).message });
                    }
                }
            }
        } catch (error) {
            logger.error('Failed to check severe weather', {
                locationId,
                error: (error as Error).message
            });
        }
    }

    /**
     * Generate precipitation and wind predictions for a location
     */
    async generateAdvancedPredictions(locationId: number): Promise<void> {
        try {
            // 1. Fetch recent conditions
            const latest = await db
                .select()
                .from(weatherData)
                .where(eq(weatherData.locationId, locationId))
                .orderBy(desc(weatherData.fetchedAt))
                .limit(12);

            if (latest.length < 1) return;

            const current = latest[0];
            const history = latest.map(l => ({
                speed: Number(l.windSpeed),
                direction: Number(l.windDirection || 0)
            })).reverse();

            // 2. Get Precipitation Prediction
            const precipResult = await mlService.predictPrecipitation({
                humidity: Number(current.humidity),
                pressure: Number(current.pressure),
                temperature: Number(current.temperature),
                pressureChange: latest.length > 1 ? Number(current.pressure) - Number(latest[1].pressure) : 0
            });

            if (precipResult) {
                await db.insert(weatherPredictions).values({
                    locationId,
                    predictionType: 'precipitation',
                    predictionDate: new Date(),
                    predictedValue: precipResult.probability.toString(),
                    confidence: precipResult.confidence.toString(),
                    modelVersion: precipResult.model_version
                });
            }

            // 3. Get Wind Prediction
            const windResult = await mlService.predictWind(history);
            if (windResult) {
                await db.insert(weatherPredictions).values({
                    locationId,
                    predictionType: 'wind',
                    predictionDate: new Date(Date.now() + 3600000), // Next hour
                    predictedValue: windResult.predicted_speed.toString(),
                    confidence: windResult.confidence.toString(),
                    modelVersion: windResult.model_version
                });
            }

            logger.info('Generated advanced ML predictions', { locationId });

        } catch (error) {
            logger.error('Failed to generate advanced predictions', {
                locationId,
                error: (error as Error).message
            });
        }
    }
}

export const predictionService = new PredictionService();
export default predictionService;
