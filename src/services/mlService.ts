import axios from 'axios';
import { cache } from '../config/redis.js';

const ML_SERVICE_URL = process.env.ML_SERVICE_URL || 'http://localhost:5001';

interface TemperaturePrediction {
    hour: number;
    temperature: number;
    confidence: number;
    trend: string;
}

interface SevereWeatherPrediction {
    type: string;
    probability: number;
    severity: string;
    description: string;
}

interface SevereWeatherResult {
    predictions: SevereWeatherPrediction[];
    overall_risk: string;
    confidence: number;
}

interface AnomalyResult {
    is_anomalous: boolean;
    anomaly_count: number;
    anomalies: Array<{
        parameter: string;
        current_value: number;
        average_value: number;
        z_score: number;
        direction: string;
        severity: string;
    }>;
}

interface TrendResult {
    period_days: number;
    trends: Record<string, any>;
    insights: string[];
}

class MLService {
    private baseUrl: string;
    private timeout: number;

    constructor() {
        this.baseUrl = ML_SERVICE_URL;
        this.timeout = 10000;
    }

    /**
     * Check if ML service is available
     */
    async isAvailable(): Promise<boolean> {
        try {
            const response = await axios.get(`${this.baseUrl}/health`, { timeout: 2000 });
            return response.data.status === 'ok';
        } catch {
            return false;
        }
    }

    /**
     * Predict temperature trends
     */
    async predictTemperature(
        temperatures: number[],
        hoursAhead: number = 24
    ): Promise<TemperaturePrediction[] | null> {
        const cacheKey = `ml:temp:${temperatures.slice(-6).join(',')}:${hoursAhead}`;

        const cached = await cache.get<TemperaturePrediction[]>(cacheKey);
        if (cached) return cached;

        try {
            const response = await axios.post(
                `${this.baseUrl}/predict/temperature`,
                { temperatures, hours_ahead: hoursAhead },
                { timeout: this.timeout }
            );

            if (response.data.success) {
                const predictions = response.data.data.predictions;
                await cache.set(cacheKey, predictions, 1800); // Cache for 30 min
                return predictions;
            }
            return null;
        } catch (error: any) {
            console.warn('ML temperature prediction unavailable:', error?.message || 'Connection refused');
            return null;
        }
    }

    /**
     * Predict severe weather events
     */
    async predictSevereWeather(conditions: {
        temperature: number;
        pressure: number;
        humidity: number;
        windSpeed: number;
        pressureChange?: number;
        tempChange?: number;
    }): Promise<SevereWeatherResult | null> {
        try {
            const response = await axios.post(
                `${this.baseUrl}/predict/severe-weather`,
                conditions,
                { timeout: this.timeout }
            );

            if (response.data.success) {
                return response.data.data;
            }
            return null;
        } catch (error: any) {
            console.warn('ML severe weather prediction unavailable:', error?.message || 'Connection refused');
            return null;
        }
    }

    /**
     * Detect weather anomalies
     */
    async detectAnomaly(
        current: Record<string, number>,
        historicalAvg: Record<string, number>
    ): Promise<AnomalyResult | null> {
        try {
            const response = await axios.post(
                `${this.baseUrl}/predict/anomaly`,
                { current, historical_avg: historicalAvg },
                { timeout: this.timeout }
            );

            if (response.data.success) {
                return response.data.data;
            }
            return null;
        } catch (error: any) {
            console.warn('ML anomaly detection unavailable:', error?.message || 'Connection refused');
            return null;
        }
    }

    /**
     * Analyze weather trends
     */
    async analyzeTrends(weatherData: Array<Record<string, any>>): Promise<TrendResult | null> {
        try {
            const response = await axios.post(
                `${this.baseUrl}/analyze/trends`,
                { data: weatherData },
                { timeout: this.timeout }
            );

            if (response.data.success) {
                return response.data.data;
            }
            return null;
        } catch (error: any) {
            console.warn('ML trend analysis unavailable:', error?.message || 'Connection refused');
            return null;
        }
    }

    /**
     * Predict precipitation probability
     */
    async predictPrecipitation(conditions: {
        humidity: number;
        pressure: number;
        temperature: number;
        pressureChange?: number;
    }): Promise<any> {
        try {
            const response = await axios.post(
                `${this.baseUrl}/predict/precipitation`,
                conditions,
                { timeout: this.timeout }
            );
            return response.data.success ? response.data.data : null;
        } catch (error: any) {
            console.warn('ML precipitation prediction unavailable:', error?.message || 'Connection refused');
            return null;
        }
    }

    /**
     * Predict wind changes
     */
    async predictWind(history: Array<{ speed: number; direction: number }>): Promise<any> {
        try {
            const response = await axios.post(
                `${this.baseUrl}/predict/wind`,
                { history },
                { timeout: this.timeout }
            );
            return response.data.success ? response.data.data : null;
        } catch (error: any) {
            console.warn('ML wind prediction unavailable:', error?.message || 'Connection refused');
            return null;
        }
    }

    /**
     * Trigger model retraining
     */
    async retrainModels(): Promise<boolean> {
        try {
            const response = await axios.post(`${this.baseUrl}/admin/retrain`);
            return response.data.success;
        } catch (error) {
            console.error('ML models retraining failed:', error);
            return false;
        }
    }

    /**
     * Get model metrics
     */
    async getModelMetrics(): Promise<any> {
        try {
            const response = await axios.get(`${this.baseUrl}/admin/metrics`);
            return response.data.success ? response.data.data : null;
        } catch (error) {
            console.error('Fetching ML metrics failed:', error);
            return null;
        }
    }
}

export const mlService = new MLService();
export default mlService;
