import { jest } from '@jest/globals';
import { routeguardService } from '../../src/routeguard/services/routeguardService.js';
import { osrmService, RoutingError } from '../../src/routeguard/services/osrmService.js';
import { corridorWeatherService } from '../../src/routeguard/services/corridorWeatherService.js';
import { cache } from '../../src/config/redis.js';

describe('Route Planning End-to-End Integration (TC-05, TC-06, TC-11, TC-32)', () => {
  const origin = { lat: 12.9716, lon: 77.5946, name: 'Bangalore' };
  const destination = { lat: 13.0827, lon: 80.2707, name: 'Chennai' };

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.spyOn(cache, 'get').mockResolvedValue(null);
  });

  it('TC-05: Enforces departure window (now - 15m to now + 120h) -> throws OUT_OF_WINDOW 400', async () => {
    // 150 hours into future (exceeds 120h provider horizon)
    const futureDeparture = new Date(Date.now() + 150 * 3600 * 1000).toISOString();

    await expect(
      routeguardService.planJourney({
        origin,
        destination,
        departureTime: futureDeparture,
      })
    ).rejects.toThrow(RoutingError);

    try {
      await routeguardService.planJourney({
        origin,
        destination,
        departureTime: futureDeparture,
      });
    } catch (err: any) {
      expect(err.statusCode).toBe(400);
      expect(err.code).toBe('OUT_OF_WINDOW');
      expect(err.message).toContain('outside allowable forecast window');
    }
  });

  it('TC-06 & TC-32: Fallback provider integration and plan snapshot persistence', async () => {
    // Mock OSRM driving routes with 10 km route
    jest.spyOn(osrmService, 'getDrivingRoutes').mockResolvedValueOnce([
      {
        distanceMeters: 10000,
        durationSeconds: 600,
        geometry: [
          [12.9716, 77.5946],
          [13.0827, 80.2707],
        ],
        summary: 'NH 48',
        steps: [
          { distance: 5000, duration: 300 },
          { distance: 5000, duration: 300 },
        ],
      },
    ]);

    // Mock corridor weather enrichment demonstrating WeatherAPI fallback
    jest.spyOn(corridorWeatherService, 'enrichCheckpointsWithWeather').mockResolvedValueOnce({
      enrichedCheckpoints: [
        {
          id: 'cp-0',
          index: 0,
          lat: 12.9716,
          lon: 77.5946,
          coordinate: { lat: 12.9716, lon: 77.5946, name: 'Bangalore' },
          distanceFromStartKm: 0,
          segmentDistanceKm: 0,
          estimatedArrivalTime: new Date().toISOString(),
          etaMethod: 'step_duration',
          weather: {
            status: 'available',
            source: 'weatherapi', // Fallback provider answered
            kind: 'forecast',
            isStale: false,
            cacheStatus: 'live',
            cacheAgeSeconds: 0,
            fetchedAt: new Date().toISOString(),
            validFor: new Date().toISOString(),
            precipitationRateMmH: 0.0,
            precipitationProb: 0,
            windSpeedMS: 5.0,
            windGustMS: 7.0,
            visibilityMeters: 10000,
            airTemperature2mC: 25.0,
            pressureHpa: 1012,
            pressureDelta3hHpa: 0.0,
            condition: 'Clear',
            description: 'Clear sky',
            icon: '113',
          },
          risk: {
            score: 0.0,
            tier: 'LOW',
            color: '#22C55E',
            status: 'ok',
            completeness: 'complete',
            coverageRatio: 1.0,
            primaryHazard: 'none',
            missingFactors: [],
            invalidFactors: [],
            model_version: 'wrri-v2',
          },
        },
      ],
      coverageRatio: 1.0,
      weatherStatus: 'ok',
      isStale: false,
    });

    const cacheSetSpy = jest.spyOn(cache, 'set').mockResolvedValue();

    const plan = await routeguardService.planJourney({
      origin,
      destination,
      departureTime: new Date().toISOString(),
    });

    expect(plan.success).toBe(true);
    expect(plan.planId).toBeTruthy();
    expect(plan.routes.length).toBe(1);
    expect((plan.routes[0].checkpoints[0].weather as any)?.source).toBe('weatherapi');
    expect(plan.rankingStatus).toBe('ok');

    // Assert plan snapshot saved to Redis under plan:{planId} with 1800s (30m) TTL
    expect(cacheSetSpy).toHaveBeenCalledWith(
      `plan:${plan.planId}`,
      expect.anything(),
      1800
    );
  });

  it('TC-11: Candidate with weather coverage < 80% invalidates ranking', async () => {
    jest.spyOn(osrmService, 'getDrivingRoutes').mockResolvedValueOnce([
      {
        distanceMeters: 340000,
        durationSeconds: 21600,
        geometry: [[12.9716, 77.5946], [13.0827, 80.2707]],
        summary: 'NH 48',
        steps: [],
      },
    ]);

    // Coverage 0.50 (< 0.80) -> weatherStatus 'unavailable'
    jest.spyOn(corridorWeatherService, 'enrichCheckpointsWithWeather').mockResolvedValueOnce({
      enrichedCheckpoints: [
        {
          id: 'cp-0',
          index: 0,
          lat: 12.9716,
          lon: 77.5946,
          coordinate: { lat: 12.9716, lon: 77.5946 },
          distanceFromStartKm: 0,
          segmentDistanceKm: 0,
          estimatedArrivalTime: new Date().toISOString(),
          etaMethod: 'step_duration',
          weather: {
            status: 'unavailable',
            code: 'PROVIDER_FAILED',
            reason: 'All providers failed',
            retryable: true,
          },
          risk: {
            score: null,
            tier: 'UNAVAILABLE',
            color: '#94A3B8',
            status: 'unavailable',
            completeness: 'unavailable',
            coverageRatio: 0,
            primaryHazard: 'none',
            missingFactors: ['all'],
            invalidFactors: [],
            reason: 'PROVIDER_FAILED',
            model_version: 'wrri-v2',
          },
        },
      ],
      coverageRatio: 0.50,
      weatherStatus: 'unavailable',
      isStale: false,
    });

    const plan = await routeguardService.planJourney({
      origin,
      destination,
      departureTime: new Date().toISOString(),
    });

    expect(plan.rankingStatus).toBe('unavailable');
    expect(plan.rankingReasonCode).toBe('WEATHER_UNAVAILABLE');
    expect(plan.recommendedRouteId).toBe(null);
    expect(plan.routes[0].isRecommended).toBe(false); // Guard prevents safety recommendation
  });

  /**
   * Step 1 wiring regression.
   *
   * The risk-aggregation defect did not live in the engine — it lived in this
   * service, which assigned the blended `routeScore` to BOTH output fields:
   *
   *     averageRiskScore: riskAggregation.routeScore,
   *     maxRiskScore:     riskAggregation.routeScore,
   *
   * A unit test on `aggregateRouteRiskV2` cannot catch that, because the engine
   * was always correct. This test exercises `planJourney` end to end and
   * asserts the two published fields are genuinely different, so re-collapsing
   * them to a single assignment fails here.
   */
  it('Step 1: publishes distinct averageRiskScore and maxRiskScore on a mixed-risk route', async () => {
    jest.spyOn(osrmService, 'getDrivingRoutes').mockResolvedValueOnce([
      {
        distanceMeters: 40000,
        durationSeconds: 2400,
        geometry: [
          [12.9716, 77.5946],
          [13.0827, 80.2707],
        ],
        summary: 'NH 48',
        steps: [
          { distance: 10000, duration: 600 },
          { distance: 10000, duration: 600 },
          { distance: 10000, duration: 600 },
          { distance: 10000, duration: 600 },
        ],
      },
    ]);

    // Four checkpoints: three calm, one severe. Average and max must differ.
    const scores = [0.05, 0.05, 0.9, 0.05];
    const makeCheckpoint = (i: number, score: number) => ({
      id: `cp-${i}`,
      index: i,
      lat: 12.9716 + i * 0.05,
      lon: 77.5946 + i * 0.05,
      coordinate: { lat: 12.9716 + i * 0.05, lon: 77.5946 + i * 0.05, name: `CP ${i}` },
      distanceFromStartKm: i * 10,
      segmentDistanceKm: i === 0 ? 0 : 10,
      estimatedArrivalTime: new Date(Date.now() + i * 600_000).toISOString(),
      etaMethod: 'step_duration',
      weather: { status: 'available', source: 'weatherapi', kind: 'forecast', isStale: false },
      risk: {
        score,
        tier: score > 0.75 ? 'SEVERE' : score > 0.5 ? 'HIGH' : score > 0.25 ? 'MODERATE' : 'LOW',
        color: '#22C55E',
        status: 'ok',
        completeness: 'complete',
        coverageRatio: 1.0,
        primaryHazard: 'none',
        missingFactors: [],
        invalidFactors: [],
        model_version: 'wrri-v2',
      },
    });

    jest
      .spyOn(corridorWeatherService, 'enrichCheckpointsWithWeather')
      .mockResolvedValueOnce({
        enrichedCheckpoints: scores.map((s, i) => makeCheckpoint(i, s)),
        coverageRatio: 1.0,
        weatherStatus: 'ok',
        isStale: false,
      } as never);

    jest.spyOn(cache, 'set').mockResolvedValue();

    const plan = await routeguardService.planJourney({
      origin,
      destination,
      departureTime: new Date().toISOString(),
    });

    expect(plan.success).toBe(true);
    const route = plan.routes[0] as unknown as {
      averageRiskScore: number | null;
      maxRiskScore: number | null;
      overallRiskScore: number | null;
    };

    expect(route.maxRiskScore).not.toBeNull();
    expect(route.averageRiskScore).not.toBeNull();

    // The severe checkpoint must surface as the maximum.
    expect(route.maxRiskScore as number).toBeCloseTo(0.9, 3);

    // THE assertion: the two published metrics are not the same number.
    expect(route.averageRiskScore as number).not.toBeCloseTo(route.maxRiskScore as number, 6);

    // The maximum cannot be below the blended route score.
    expect(route.maxRiskScore as number).toBeGreaterThanOrEqual(
      (route.overallRiskScore as number) - 1e-6,
    );
  });
});
