import {
    calculateRainHazard,
    calculateWindHazard,
    calculateVisibilityHazard,
    calculateTempHazard,
    calculateStormHazard,
    assessCheckpointRisk,
    RISK_COLORS,
} from '../../src/routeguard/services/riskScoringService.js';
import { CheckpointWeather } from '../../src/routeguard/services/types.js';

describe('RouteGuard Risk Scoring Service', () => {
    describe('Hazard Sub-indices', () => {
        test('calculateRainHazard should score torrential and heavy rain high', () => {
            expect(calculateRainHazard(undefined, undefined, 'Heavy Thunderstorm')).toBe(1.0);
            expect(calculateRainHazard(50, 90, 'Rain')).toBe(1.0); // 50 mm/h is torrential
            expect(calculateRainHazard(0, 0, 'Clear')).toBe(0.0);
            expect(calculateRainHazard(undefined, undefined, 'Light Drizzle')).toBeLessThanOrEqual(0.35);
        });

        test('calculateWindHazard should scale from 6 m/s to 25 m/s', () => {
            expect(calculateWindHazard(4)).toBe(0.0); // Gentle breeze
            expect(calculateWindHazard(25)).toBe(1.0); // Severe gale
            expect(calculateWindHazard(30)).toBe(1.0); // Cap at 1.0
            const mid = calculateWindHazard(15.5);
            expect(mid).toBeGreaterThan(0.4);
            expect(mid).toBeLessThan(0.6);
        });

        test('calculateVisibilityHazard should scale from 10,000m to 300m', () => {
            expect(calculateVisibilityHazard(10000)).toBe(0.0); // Crystal clear
            expect(calculateVisibilityHazard(12000)).toBe(0.0);
            expect(calculateVisibilityHazard(200)).toBe(1.0);   // Dense fog
            const fog = calculateVisibilityHazard(2000);
            expect(fog).toBeGreaterThan(0.7);
        });

        test('calculateTempHazard should flag freezing and extreme heat', () => {
            expect(calculateTempHazard(-2)).toBe(1.0); // Black ice hazard
            expect(calculateTempHazard(22)).toBe(0.0); // Normal driving temp
            expect(calculateTempHazard(46)).toBe(0.75); // Extreme heat: (46-40)/8 = 0.75
        });

        test('calculateStormHazard detects severe keywords', () => {
            expect(calculateStormHazard('Tornado', 'severe rotating squall')).toBe(1.0);
            expect(calculateStormHazard('Thunderstorm', 'heavy lightning')).toBe(0.85);
            expect(calculateStormHazard('Clear', 'sunny day')).toBe(0.0);
        });
    });

    describe('Rule 5 Compliance: Missing Weather Data is NEVER Safe', () => {
        test('null weather returns UNAVAILABLE in grey color', () => {
            const result = assessCheckpointRisk(null);
            expect(result.riskLevel).toBe('UNAVAILABLE');
            expect(result.riskScore).toBeNull();
            expect(result.riskColor).toBe(RISK_COLORS.UNAVAILABLE);
            expect(result.riskColor).toBe('#94A3B8');
        });

        test('undefined weather returns UNAVAILABLE in grey color', () => {
            const result = assessCheckpointRisk(undefined);
            expect(result.riskLevel).toBe('UNAVAILABLE');
            expect(result.riskScore).toBeNull();
            expect(result.riskColor).toBe('#94A3B8');
        });

        test('isUnavailable flag returns UNAVAILABLE in grey color', () => {
            const weather: CheckpointWeather = {
                temperature: 0,
                humidity: 0,
                windSpeed: 0,
                visibility: 0,
                condition: 'Unavailable',
                description: 'Failed to fetch',
                icon: '50d',
                source: 'unavailable',
                forecastTime: new Date().toISOString(),
                isUnavailable: true,
            };
            const result = assessCheckpointRisk(weather);
            expect(result.riskLevel).toBe('UNAVAILABLE');
            expect(result.riskScore).toBeNull();
            expect(result.riskColor).toBe('#94A3B8');
        });
    });

    describe('Composite WRRI Assessment', () => {
        test('clear weather classifies as LOW risk', () => {
            const weather: CheckpointWeather = {
                temperature: 25,
                humidity: 50,
                windSpeed: 3,
                visibility: 10000,
                condition: 'Clear',
                description: 'clear sky',
                icon: '01d',
                precipitationRate: 0,
                source: 'openweathermap',
                forecastTime: new Date().toISOString(),
            };
            const result = assessCheckpointRisk(weather);
            expect(result.riskLevel).toBe('LOW');
            expect(result.riskColor).toBe(RISK_COLORS.LOW);
            expect(result.riskScore).toBeLessThan(0.25);
            expect(result.hazardBreakdown).toBeDefined();
        });

        test('severe thunderstorm with high winds and low visibility classifies as SEVERE', () => {
            const weather: CheckpointWeather = {
                temperature: 18,
                humidity: 95,
                windSpeed: 24, // strong gale
                visibility: 400, // poor visibility
                condition: 'Thunderstorm',
                description: 'heavy thunderstorm with hail',
                icon: '11d',
                precipitationRate: 45, // torrential
                source: 'openweathermap',
                forecastTime: new Date().toISOString(),
            };
            const result = assessCheckpointRisk(weather);
            expect(result.riskLevel).toBe('SEVERE');
            expect(result.riskColor).toBe(RISK_COLORS.SEVERE);
            expect(result.riskScore).toBeGreaterThanOrEqual(0.75);
        });

        test('moderate rain classifies as MODERATE or HIGH', () => {
            const weather: CheckpointWeather = {
                temperature: 22,
                humidity: 80,
                windSpeed: 10,
                visibility: 5000,
                condition: 'Rain',
                description: 'moderate rain',
                icon: '10d',
                precipitationRate: 8,
                source: 'openweathermap',
                forecastTime: new Date().toISOString(),
            };
            const result = assessCheckpointRisk(weather);
            expect(['MODERATE', 'HIGH']).toContain(result.riskLevel);
        });
    });
});
