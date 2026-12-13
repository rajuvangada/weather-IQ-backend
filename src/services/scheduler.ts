import { db } from '../config/database.js';
import { locations, weatherData, weatherForecast, weatherPredictions } from '../models/index.js';
import { eq, and } from 'drizzle-orm';
import weatherService from './weatherService.js';
import { alertService } from './alertService.js';
import { predictionService } from './predictionService.js';
import { MONITORING_PARAMETERS } from '@weatheriq/shared';

class Scheduler {
    private weatherInterval: ReturnType<typeof setInterval> | null = null;
    private retentionInterval: ReturnType<typeof setInterval> | null = null;
    private monitorInterval: ReturnType<typeof setInterval> | null = null;
    private isRetentionRunning: boolean = false;
    private isMonitorRunning: boolean = false;
    private readonly WEATHER_FETCH_INTERVAL = 30 * 60 * 1000; // 30 minutes
    private readonly RETENTION_INTERVAL = 6 * 60 * 60 * 1000; // 6 hours (Blueprint §9.3)
    /** §12.5: reassess each active trip every MONITOR_INTERVAL_MIN minutes. */
    private readonly MONITOR_INTERVAL =
        MONITORING_PARAMETERS.monitorIntervalMinutes * 60 * 1000;

    start(): void {
        console.log('📅 Scheduler started');

        // Initial run after 5 seconds
        setTimeout(() => this.fetchAllWeather(), 5000);

        // Schedule recurring weather fetches
        this.weatherInterval = setInterval(
            () => this.fetchAllWeather(),
            this.WEATHER_FETCH_INTERVAL
        );

        // Initial RouteGuard retention cleanup after 15 seconds
        setTimeout(() => this.executeRetentionCleanup(), 15000);

        // Recurring RouteGuard retention cleanup every 6 hours
        this.retentionInterval = setInterval(
            () => this.executeRetentionCleanup(),
            this.RETENTION_INTERVAL
        );

        // RouteGuard monitor worker. §12.5 specifies a Bull repeatable job;
        // this repository's Bull queue is not wired into a working dispatch
        // path, so the same cycle runs here behind an overlap guard. The job
        // body is transport-agnostic, so moving to Bull is a wiring change.
        //
        // Initial reconciliation runs shortly after boot so a restart picks
        // up trips that became active while the process was down.
        setTimeout(() => this.executeMonitorCycle(), 20_000);
        this.monitorInterval = setInterval(
            () => this.executeMonitorCycle(),
            this.MONITOR_INTERVAL
        );
    }

    stop(): void {
        if (this.weatherInterval) {
            clearInterval(this.weatherInterval);
            this.weatherInterval = null;
        }
        if (this.retentionInterval) {
            clearInterval(this.retentionInterval);
            this.retentionInterval = null;
        }
        if (this.monitorInterval) {
            clearInterval(this.monitorInterval);
            this.monitorInterval = null;
        }
        console.log('📅 Scheduler stopped');
    }

    /**
     * One reassessment pass over every active trip. Overlap-guarded so a slow
     * pass cannot run concurrently with the next tick, and never throws —
     * a failure here must not kill the interval.
     */
    private async executeMonitorCycle(): Promise<void> {
        if (this.isMonitorRunning) {
            console.log('📅 Monitor cycle already running, skipping overlapping execution');
            return;
        }
        this.isMonitorRunning = true;
        try {
            const { monitorJob } = await import('../routeguard/jobs/monitorJob.js');
            const results = await monitorJob.runAllActiveTrips();
            const fired = results.filter((r) => r.outcome === 'alert_fired').length;
            if (fired > 0) {
                console.log(`📅 Monitor cycle complete: ${fired} alert(s) raised across ${results.length} trip(s)`);
            }
        } catch (error) {
            console.error('❌ Monitor cycle failed:', (error as Error).message);
        } finally {
            this.isMonitorRunning = false;
        }
    }

    private async executeRetentionCleanup(): Promise<void> {
        if (this.isRetentionRunning) {
            console.log('📅 RouteGuard retention job already running, skipping overlapping execution');
            return;
        }
        this.isRetentionRunning = true;
        try {
            const { runRetentionJob } = await import('../routeguard/jobs/retentionJob.js');
            await runRetentionJob();
        } catch (error) {
            console.error('📅 RouteGuard automated retention job error:', error);
        } finally {
            this.isRetentionRunning = false;
        }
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
