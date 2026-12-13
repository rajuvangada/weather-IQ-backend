import { jest } from '@jest/globals';
import { corridorWeatherService } from '../../src/routeguard/services/corridorWeatherService.js';
import { forecastRegistry, ForecastSeries } from '../../src/routeguard/services/forecastProvider.js';
import { cache } from '../../src/config/redis.js';

describe('Corridor Weather Service Cache & Provenance (TC-07, TC-19, TC-20)', () => {
  const dummyCell = { lat: 12.97, lon: 77.59 };
  const mockSeries: ForecastSeries = {
    providerId: 'openweathermap',
    fetchedAt: new Date().toISOString(),
    steps: [
      {
        t: new Date().toISOString(),
        values: {
          tempC: 28.5,
          rainMmPerH: 0.0,
          rainProbability: 10,
          windMs: 4.2,
          gustMs: 6.0,
          visibilityM: 10000,
          pressureHpa: 1012,
          condition: 'Clear',
          description: 'clear sky',
          icon: '01d',
        },
      },
    ],
  };

  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it('TC-07: Fresh cache hit returns cached series without calling upstream provider', async () => {
    const fetchSpy = jest.spyOn(forecastRegistry, 'fetchWithFallback');
    
    // Simulate cache hit with age = 120s (< 15 min fresh TTL)
    const now = Date.now();
    jest.spyOn(cache, 'get').mockResolvedValueOnce({
      series: mockSeries,
      timestamp: now - 120 * 1000,
    });

    const result = await corridorWeatherService.getForecastSeriesForCell(dummyCell, new Date().toISOString());

    expect(result.cacheStatus).toBe('cached');
    expect(result.cacheAgeSeconds).toBeGreaterThanOrEqual(120);
    expect(result.series.providerId).toBe('openweathermap');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('TC-07: Fresh cache hit within 60s returns live status', async () => {
    const fetchSpy = jest.spyOn(forecastRegistry, 'fetchWithFallback');
    
    // Age = 10s
    const now = Date.now();
    jest.spyOn(cache, 'get').mockResolvedValueOnce({
      series: mockSeries,
      timestamp: now - 10 * 1000,
    });

    const result = await corridorWeatherService.getForecastSeriesForCell(dummyCell, new Date().toISOString());

    expect(result.cacheStatus).toBe('live');
    expect(result.cacheAgeSeconds).toBeLessThanOrEqual(60);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('TC-19: Upstream failure falls back to stale copy within 6 hours and labels stale', async () => {
    // 1. Fresh cache misses
    jest.spyOn(cache, 'get')
      .mockResolvedValueOnce(null) // fresh owm
      .mockResolvedValueOnce(null) // fresh weatherapi
      // 2. Upstream fetch fails
      // 3. Stale cache hit with age = 2 hours (7200s <= 21600s)
      .mockResolvedValueOnce({
        series: mockSeries,
        timestamp: Date.now() - 7200 * 1000,
      });

    jest.spyOn(forecastRegistry, 'fetchWithFallback').mockRejectedValueOnce(
      new Error('Upstream provider timeout')
    );

    const result = await corridorWeatherService.getForecastSeriesForCell(dummyCell, new Date().toISOString());

    expect(result.cacheStatus).toBe('stale');
    expect(result.cacheAgeSeconds).toBeGreaterThanOrEqual(7200);
    expect(result.series).toEqual(mockSeries);
  });

  it('TC-19: Stale copy older than 6 hours (> 21600s) is rejected as provider error', async () => {
    // 1. Fresh cache misses
    jest.spyOn(cache, 'get')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      // 2. Stale copy is 7 hours old (25200s > 21600s)
      .mockResolvedValueOnce({
        series: mockSeries,
        timestamp: Date.now() - 25200 * 1000,
      })
      .mockResolvedValueOnce(null);

    jest.spyOn(forecastRegistry, 'fetchWithFallback').mockRejectedValueOnce(
      new Error('Upstream provider timeout')
    );

    await expect(
      corridorWeatherService.getForecastSeriesForCell(dummyCell, new Date().toISOString())
    ).rejects.toThrow('Upstream provider timeout');
  });

  it('TC-20: Provider circuit breaker opens after 5 failures and prevents upstream storms', () => {
    const registry = forecastRegistry;
    const providerId = 'openweathermap';

    // Simulate 5 consecutive failures
    for (let i = 0; i < 5; i++) {
      registry.recordFailure(providerId, '500 Server Error');
    }

    expect(registry.isCircuitOpen(providerId)).toBe(true);

    const status = registry.getStatus();
    expect(status.openweathermap.circuitOpenUntil).toBeGreaterThan(Date.now());
    expect(status.openweathermap.lastError).toContain('500 Server Error');
  });
});
