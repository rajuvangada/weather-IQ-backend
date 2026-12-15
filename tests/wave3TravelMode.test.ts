/**
 * Wave 3 Travel Mode Alignment Regression Suite
 */
import { jest } from '@jest/globals';
import request from 'supertest';
import app from '../src/app.js';
import { routeguardService } from '../src/routeguard/services/routeguardService.js';

describe('Wave 3: RouteGuard Travel Mode Alignment', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('rejects unsupported non-highway travelMode values (walk, transport) with 400 UNSUPPORTED_TRAVEL_MODE', async () => {
    for (const mode of ['walk', 'transport']) {
      const res = await request(app)
        .post('/api/routeguard/plan')
        .send({
          origin: { lat: 16.5062, lon: 80.648, name: 'Vijayawada' },
          destination: { lat: 17.6868, lon: 83.2185, name: 'Visakhapatnam' },
          travelMode: mode,
        });

      expect(res.status).toBe(400);
      expect(res.body?.error?.code).toBe('UNSUPPORTED_TRAVEL_MODE');
      expect(String(res.body?.error?.message || '')).toMatch(/car, bike/i);
    }
  });

  it('accepts supported motorized road modes (car, bike) and passes through to routeguardService.planJourney', async () => {
    const planSpy = jest.spyOn(routeguardService, 'planJourney').mockResolvedValue({
      planId: 'plan_wave3_bike',
      rankingStatus: 'complete',
      routes: [],
    } as any);

    for (const mode of ['car', 'bike']) {
      const res = await request(app)
        .post('/api/routeguard/plan')
        .send({
          origin: { lat: 16.5062, lon: 80.648, name: 'Vijayawada' },
          destination: { lat: 17.6868, lon: 83.2185, name: 'Visakhapatnam' },
          travelMode: mode,
        });

      expect(res.status).toBe(200);
      expect(res.body.planId).toBe('plan_wave3_bike');
    }

    expect(planSpy).toHaveBeenCalledTimes(2);
  });
});
