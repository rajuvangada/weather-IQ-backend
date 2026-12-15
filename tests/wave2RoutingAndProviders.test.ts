/**
 * Wave 2 Routing & Provider Stability Regression Suite
 */
import { jest } from '@jest/globals';
import axios from 'axios';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import app from '../src/app.js';
import { db } from '../src/config/database.js';
import { cache } from '../src/config/redis.js';
import { users, userPreferences, locations } from '../src/models/index.js';
import { OSRMService, RoutingError } from '../src/routeguard/services/osrmService.js';
import { sampleRouteCheckpoints } from '../src/routeguard/services/checkpointSampler.js';
import { aggregateRouteRiskV2 } from '../src/routeguard/services/wrriEngine.js';
import { OwmForecastAdapter } from '../src/routeguard/services/forecastProvider.js';
import { CorridorWeatherService } from '../src/routeguard/services/corridorWeatherService.js';
import { GeocodingService } from '../src/routeguard/services/geocodingService.js';
import { weatherService } from '../src/services/weatherService.js';
import { createBullRedisOptions } from '../src/config/bullRedis.js';

describe('Wave 2: Routing & Provider Stability Regressions', () => {
  let getSpy: any;

  beforeEach(() => {
    jest.clearAllMocks();
    getSpy = jest.spyOn(axios, 'get');
  });

  afterEach(() => {
    getSpy.mockRestore();
  });

  describe('1. OSRM Validation, Ferry Exclusion, Snap-Radius, Timeout & Decimation', () => {
    it('rejects same origin & destination (<0.2 km) without calling OSRM', async () => {
      const svc = new OSRMService('https://router.project-osrm.org');
      await expect(
        svc.getDrivingRoutes(
          { lat: 17.385, lon: 78.4867, name: 'HYD' },
          { lat: 17.3851, lon: 78.4868, name: 'HYD' }
        )
      ).rejects.toMatchObject({ code: 'ROUTING_SAME_ORIGIN_DESTINATION', statusCode: 400 });
      expect(getSpy).not.toHaveBeenCalled();
    });

    it('rejects impossible intercontinental car routes (India -> America) immediately with clear explanation', async () => {
      const svc = new OSRMService('https://router.project-osrm.org');
      await expect(
        svc.getDrivingRoutes(
          { lat: 28.6139, lon: 77.209, name: 'New Delhi' },
          { lat: 40.7128, lon: -74.006, name: 'New York' }
        )
      ).rejects.toMatchObject({
        code: 'ROUTING_NO_ROUTE_FOUND',
        statusCode: 400,
      });
      expect(getSpy).not.toHaveBeenCalled();
    });

    it('allows valid continuous international car route (<5000 km, exclude=ferry passed)', async () => {
      const svc = new OSRMService('https://router.project-osrm.org');
      getSpy.mockResolvedValueOnce({
        data: {
          code: 'Ok',
          waypoints: [
            { location: [77.209, 28.6139] },
            { location: [85.324, 27.7172] },
          ],
          routes: [
            {
              distance: 980000,
              duration: 64000,
              geometry: {
                coordinates: [
                  [77.209, 28.6139],
                  [81.0, 27.8],
                  [85.324, 27.7172],
                ],
              },
              legs: [{ summary: 'NH 9 / Mahendra Hwy', steps: [{ distance: 980000, duration: 64000, mode: 'driving' }] }],
            },
          ],
        },
      });

      const routes = await svc.getDrivingRoutes(
        { lat: 28.6139, lon: 77.209, name: 'Delhi' },
        { lat: 27.7172, lon: 85.324, name: 'Kathmandu' },
        false
      );
      expect(routes).toHaveLength(1);
      expect(getSpy.mock.calls[0][1]?.params?.steps).toBe('true');
    });

    it('rejects routes snapped >50 km away from nearest drivable road (e.g. island or offshore coords)', async () => {
      const svc = new OSRMService('https://router.project-osrm.org');
      getSpy.mockResolvedValueOnce({
        data: {
          code: 'Ok',
          waypoints: [
            { location: [80.2707, 13.0827] },
            { location: [91.8, 22.3] }, // >1000 km from Port Blair [92.7265, 11.6234]
          ],
          routes: [
            {
              distance: 3800000,
              duration: 180000,
              geometry: { coordinates: [[80.2707, 13.0827], [91.8, 22.3]] },
              legs: [{ summary: 'Detour', steps: [{ distance: 3800000, duration: 180000, mode: 'driving' }] }],
            },
          ],
        },
      });

      await expect(
        svc.getDrivingRoutes(
          { lat: 13.0827, lon: 80.2707, name: 'Chennai' },
          { lat: 11.6234, lon: 92.7265, name: 'Port Blair' },
          false
        )
      ).rejects.toMatchObject({ code: 'ROUTING_NO_ROUTE_FOUND', statusCode: 400 });
    });

    it('rejects ferry-dependent routes when OSRM steps contain mode=ferry', async () => {
      const svc = new OSRMService('https://router.project-osrm.org');
      getSpy.mockResolvedValueOnce({
        data: {
          code: 'Ok',
          waypoints: [
            { location: [80.2707, 13.0827] },
            { location: [92.7265, 11.6234] },
          ],
          routes: [
            {
              distance: 1500000,
              duration: 90000,
              geometry: { coordinates: [[80.2707, 13.0827], [92.7265, 11.6234]] },
              legs: [{ summary: 'Sea Ferry', steps: [{ distance: 1500000, duration: 90000, mode: 'ferry' }] }],
            },
          ],
        },
      });

      await expect(
        svc.getDrivingRoutes(
          { lat: 13.0827, lon: 80.2707, name: 'Chennai' },
          { lat: 11.6234, lon: 92.7265, name: 'Port Blair' },
          false
        )
      ).rejects.toMatchObject({ code: 'ROUTING_NO_ROUTE_FOUND', statusCode: 400 });
    });

    it('classifies Axios AbortController CanceledError/ERR_CANCELED cleanly as 504 ROUTING_PROVIDER_TIMEOUT', async () => {
      const svc = new OSRMService('https://router.project-osrm.org');
      const canceledErr = Object.assign(new Error('canceled'), {
        name: 'CanceledError',
        code: 'ERR_CANCELED',
        __CANCEL__: true,
      });
      getSpy.mockRejectedValue(canceledErr);

      try {
        await svc.getDrivingRoutes(
          { lat: 16.5062, lon: 80.648, name: 'VJA' },
          { lat: 17.385, lon: 78.4867, name: 'HYD' },
          false
        );
        throw new Error('Expected RoutingError');
      } catch (err: any) {
        expect(err).toBeInstanceOf(RoutingError);
        expect(err.code).toBe('ROUTING_PROVIDER_TIMEOUT');
        expect(err.statusCode).toBe(504);
      }
    });

    it('decimates huge OSRM geometry arrays above 1500 vertices while preserving endpoints', async () => {
      const svc = new OSRMService('https://router.project-osrm.org');
      const coords = Array.from({ length: 6000 }, (_, i) => [77 + i * 0.0005, 12 + i * 0.0005]);
      getSpy.mockResolvedValueOnce({
        data: {
          code: 'Ok',
          routes: [
            {
              distance: 350000,
              duration: 18000,
              geometry: { coordinates: coords },
              legs: [{ summary: 'NH', steps: [{ distance: 350000, duration: 18000 }] }],
            },
          ],
        },
      });

      const routes = await svc.getDrivingRoutes(
        { lat: 12.0, lon: 77.0 },
        { lat: 15.0, lon: 80.0 },
        false
      );
      expect(routes[0].geometry.length).toBeLessThanOrEqual(1500);
      expect(routes[0].geometry[0]).toEqual([12, 77]);
      expect(routes[0].geometry[routes[0].geometry.length - 1]).toEqual([coords[5999][1], coords[5999][0]]);
    });

    it('rejects unsupported travel mode at POST /api/routeguard/plan with 400 UNSUPPORTED_TRAVEL_MODE', async () => {
      const res = await request(app)
        .post('/api/routeguard/plan')
        .send({
          origin: { lat: 16.5062, lon: 80.648, name: 'VJA' },
          destination: { lat: 17.385, lon: 78.4867, name: 'HYD' },
          travelMode: 'walk',
        })
        .expect(400);

      expect(res.body.error.code).toBe('UNSUPPORTED_TRAVEL_MODE');
    });
  });

  describe('2. Checkpoint Sampling Caps & WRRI Coverage Clamping', () => {
    it('caps ultra-long valid corridors at <= 35 checkpoints', () => {
      // Simulate ~2,200 km line (~20 degrees latitude)
      const geom: [number, number][] = Array.from({ length: 201 }, (_, i) => [8.0 + (i / 200) * 20, 77.0]);
      const cps = sampleRouteCheckpoints(geom, 100000, new Date('2026-12-15T06:00:00Z'), 10, 'Kanyakumari', 'Delhi');
      expect(cps.length).toBeLessThanOrEqual(35);
      expect(cps[0].distanceFromStartKm).toBe(0);
      expect(cps[cps.length - 1].name).toBe('Delhi');
    });

    it('clamps WRRI route coverageRatio to <= 1.0 even with float edge cases', () => {
      const cps = [
        { distanceFromStartKm: 0, risk: { score: 0.1, status: 'ok' } },
        { distanceFromStartKm: 100.05, risk: { score: 0.1, status: 'ok' } },
      ];
      const agg = aggregateRouteRiskV2(cps as any, 100.0, 120);
      expect(agg.coverageRatio).toBeLessThanOrEqual(1);
    });
  });

  describe('3. Weather Provider Stability, In-Flight Coalescing, Geocoding Timeouts & Daily Timezone', () => {
    it('OwmForecastAdapter skips an isolated step omitting visibility rather than failing valid steps', async () => {
      process.env.OPENWEATHERMAP_API_KEY = 'test-owm-key';
      const adapter = new OwmForecastAdapter();
      getSpy.mockResolvedValueOnce({
        data: {
          list: [
            { dt: 1700000000, main: { temp: 25 }, wind: { speed: 4 }, visibility: 9000 },
            { dt: 1700010800, main: { temp: 24 }, wind: { speed: 5 } }, // isolated missing visibility
          ],
        },
      });

      const series = await adapter.fetchSeries({ lat: 16.5, lon: 80.6 });
      expect(series.steps).toHaveLength(1);
      expect(series.steps[0].values.visibilityM).toBe(9000);
    });

    it('CorridorWeatherService coalesces concurrent requests for the same grid cell into one upstream call', async () => {
      process.env.OPENWEATHERMAP_API_KEY = 'test-owm-key';
      const cacheGetSpy = jest.spyOn(cache, 'get').mockResolvedValue(null);
      const cacheSetSpy = jest.spyOn(cache, 'set').mockResolvedValue(undefined);
      getSpy.mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  data: {
                    list: [
                      {
                        dt: Math.floor(Date.now() / 1000) + 3600,
                        main: { temp: 26, pressure: 1012 },
                        wind: { speed: 4 },
                        visibility: 10000,
                      },
                    ],
                  },
                }),
              40
            )
          )
      );

      const svc = new CorridorWeatherService();
      const cell = { lat: 16.5, lon: 80.6 };
      const eta = new Date(Date.now() + 3600_000).toISOString();

      await Promise.all([
        svc.getForecastSeriesForCell(cell, eta),
        svc.getForecastSeriesForCell(cell, eta),
        svc.getForecastSeriesForCell(cell, eta),
      ]);

      expect(getSpy).toHaveBeenCalledTimes(1);
      cacheGetSpy.mockRestore();
      cacheSetSpy.mockRestore();
    });

    it('GeocodingService returns 504 GEOCODING_TIMEOUT instead of silent empty array on timeout', async () => {
      const geo = new GeocodingService();
      const uniqueQuery = `TimeoutCity_${Date.now()}`;
      const cacheGetSpy = jest.spyOn(cache, 'get').mockResolvedValue(null);
      getSpy.mockRejectedValue(Object.assign(new Error('timeout of 5000ms exceeded'), { code: 'ECONNABORTED' }));

      await expect(geo.searchPlace(uniqueQuery)).rejects.toMatchObject({
        code: 'GEOCODING_TIMEOUT',
        statusCode: 504,
      });

      const res = await request(app).get(`/api/routeguard/geocode?q=${uniqueQuery}_http`);
      expect(res.status).toBe(504);
      expect(res.body.error.code).toBe('GEOCODING_TIMEOUT');
      cacheGetSpy.mockRestore();
    });

    it('WeatherService.getDailyForecast groups intervals by city timezone rather than UTC date', async () => {
      process.env.OPENWEATHERMAP_API_KEY = 'test-owm-key';
      const cacheGetSpy = jest.spyOn(cache, 'get').mockResolvedValue(null);
      const cacheSetSpy = jest.spyOn(cache, 'set').mockResolvedValue(undefined);

      // Both timestamps fall on 2026-12-15 in UTC, but split across Dec 15 (22:30 IST) and Dec 16 (01:30 IST)
      const istDec15Evening = Math.floor(Date.UTC(2026, 11, 15, 17, 0, 0) / 1000);
      const istDec16Early = Math.floor(Date.UTC(2026, 11, 15, 20, 0, 0) / 1000);
      getSpy.mockResolvedValueOnce({
        data: {
          city: { timezone: 19800 },
          list: [
            {
              dt: istDec15Evening,
              main: { temp: 25, humidity: 65 },
              wind: { speed: 2 },
              pop: 0.0,
              weather: [{ main: 'Clear', icon: '01n' }],
            },
            {
              dt: istDec16Early,
              main: { temp: 22, humidity: 70 },
              wind: { speed: 2 },
              pop: 0.1,
              weather: [{ main: 'Clear', icon: '01n' }],
            },
          ],
        },
      });

      const daily = await weatherService.getDailyForecast(16.51, 80.65);
      // Without timezone offset, both UTC 17:00 & 20:00 collapse into 1 day (Dec 15 UTC).
      // With IST +19800s offset, they properly split into 2 local calendar days.
      expect(daily).toHaveLength(2);

      cacheGetSpy.mockRestore();
      cacheSetSpy.mockRestore();
    });

    it('Radar endpoint returns proxied URLs never exposing OPENWEATHERMAP_API_KEY', async () => {
      const uniqueEmail = `wave2_radar_${Date.now()}@test.com`;
      const regRes = await request(app)
        .post('/api/auth/register')
        .send({ name: 'Wave2 Radar', email: uniqueEmail, password: 'TestPassword123!' });
      const tok = regRes.body.data.token;
      const uid = regRes.body.data.user.id;

      const locRes = await request(app)
        .post('/api/locations')
        .set('Authorization', `Bearer ${tok}`)
        .send({
          locationName: 'Radar City',
          city: 'Vijayawada',
          country: 'IN',
          latitude: '16.5062',
          longitude: '80.6480',
        });
      const locId = locRes.body.data.id;

      try {
        const radarRes = await request(app)
          .get(`/api/weather/radar/${locId}`)
          .set('Authorization', `Bearer ${tok}`)
          .expect(200);

        const precipUrl: string = radarRes.body.data.layers.precipitation;
        expect(precipUrl).toContain(`/api/weather/radar/${locId}/tile/precipitation/`);
        expect(precipUrl).not.toContain('appid=');
      } finally {
        await db.delete(locations).where(eq(locations.userId, uid));
        await db.delete(userPreferences).where(eq(userPreferences.userId, uid));
        await db.delete(users).where(eq(users.id, uid));
      }
    });
  });

  describe('4. Bull Redis Worker Compatibility Options', () => {
    it('configures Upstash-safe maxRetriesPerRequest=null and enableReadyCheck=false across client types', async () => {
      const opts = createBullRedisOptions({ attempts: 3 });
      expect(typeof opts.createClient).toBe('function');

      const bclient = opts.createClient!('bclient', {} as any);
      const subscriber = opts.createClient!('subscriber', {} as any);
      expect(bclient.options.maxRetriesPerRequest).toBeNull();
      expect(bclient.options.enableReadyCheck).toBe(false);
      expect(subscriber.options.maxRetriesPerRequest).toBeNull();

      await Promise.allSettled([bclient.disconnect(), subscriber.disconnect()]);
    });
  });
});
