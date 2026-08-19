import { db } from '../config/database.js';
import { locations, weatherData, weatherForecast, weatherPredictions } from '../models/index.js';
import { eq, and } from 'drizzle-orm';
import weatherService from './weatherService.js';
import { alertService } from './alertService.js';
import { predictionService } from './predictionService.js';

class Scheduler {
    private weatherInterval: ReturnType<typeof setInterval> | null = null;
    private readonly WEATHER_FETCH_INTERVAL = 30 * 60 * 1000; // 30 minutes

    start(): void {
        console.log('📅 Scheduler started');

        // Initial run after 5 seconds
        setTimeout(() => this.fetchAllWeather(), 5000);

        // Schedule recurring weather fetches
        this.weatherInterval = setInterval(
            () => this.fetchAllWeather(),
            this.WEATHER_FETCH_INTERVAL
        );
    }

    stop(): void {
        if (this.weatherInterval) {
            clearInterval(this.weatherInterval);
            this.weatherInterval = null;
        }
        console.log('📅 Scheduler stopped');
    }

    private async fetchAllWeather(): Promise<void> {
        try {
            const allLocations = await db
                .select()
                .from(locations)
                .where(and(eq(locations.isDeleted, false), eq(locations.isActive, true)));

            console.log(`📅 Fetching weather for ${allLocations.length} active locations`);

            for (const location of allLocations) {
                try {
                    const weather = await weatherService.getCurrentWeather(
                        parseFloat(location.latitude),
                        parseFloat(location.longitude)
                    );

                    if (weather) {
                        // Save weather data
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
                            weatherCondition: weather.weatherCondition,
                            weatherDescription: weather.weatherDescription,
                            weatherIcon: weather.weatherIcon,
                            sunrise: new Date(weather.sunrise),
                            sunset: new Date(weather.sunset),
                        }).catch(err => console.error(`DB save failed for location ${location.id}:`, err));

                        // Evaluate alert rules for location owner
                        alertService.checkAlertRules(location.userId, location.id, {
                            temperature: weather.temperature,
                            humidity: weather.humidity,
                            windSpeed: weather.windSpeed,
                            pressure: weather.pressure,
                            uvIndex: 0,
                            aqi: 0,
                        }).catch(err => console.error(`Alert check failed for location ${location.id}:`, err));

                        // Generate predictions
                        predictionService.generateTemperaturePrediction(location.id).catch(err => console.error(`Temp prediction failed for location ${location.id}:`, err));
                        predictionService.generateAdvancedPredictions(location.id).catch(err => console.error(`Advanced prediction failed for location ${location.id}:`, err));
                        predictionService.checkSevereWeather(location.id, location.userId, {
                            temperature: weather.temperature,
                            pressure: weather.pressure,
                            humidity: weather.humidity,
                            windSpeed: weather.windSpeed
                        }).catch(err => console.error(`Severe weather check failed for location ${location.id}:`, err));

                        // Emit socket event for forecast update
                        import('../config/socket.js').then(s => {
                            s.emitForecastUpdate(location.id, weather);
                        }).catch(err => console.error('Socket emit failed', err));
                    }
                } catch (err) {
                    console.error(`Failed to fetch weather for location ${location.id}:`, err);
                }
            }
        } catch (error) {
            console.error('Scheduler error fetching weather:', error);
        }
    }
}

export const scheduler = new Scheduler();
export default scheduler;
