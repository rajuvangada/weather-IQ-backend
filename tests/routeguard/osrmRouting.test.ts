import { jest } from '@jest/globals';
import { OSRMService, RoutingError } from '../../src/routeguard/services/osrmService.js';
import axios from 'axios';

describe('OSRM Routing Service Tests', () => {
  let service: OSRMService;
  let getSpy: any;

  beforeEach(() => {
    service = new OSRMService('https://router.project-osrm.org');
    jest.clearAllMocks();
    getSpy = jest.spyOn(axios, 'get');
  });

  afterEach(() => {
    getSpy.mockRestore();
  });

  const validOrigin = { lat: 12.9716, lon: 77.5946, name: 'Bengaluru' };
  const validDest = { lat: 13.0827, lon: 80.2707, name: 'Chennai' };

  it('Parses valid OSRM response with steps, geometry, distance, and duration', async () => {
    const mockOSRMResponse = {
      data: {
        code: 'Ok',
        routes: [
          {
            distance: 346200,
            duration: 22500,
            geometry: {
              coordinates: [
                [77.5946, 12.9716],
                [78.0000, 12.9800],
                [80.2707, 13.0827],
              ],
            },
            legs: [
              {
                summary: 'NH 48',
                steps: [
                  { distance: 150000, duration: 9000, name: 'NH 48' },
                  { distance: 196200, duration: 13500, name: 'NH 48 Bypass' },
                ],
              },
            ],
          },
        ],
      },
    };

    getSpy.mockResolvedValueOnce(mockOSRMResponse);

    const routes = await service.getDrivingRoutes(validOrigin, validDest, false);
    expect(routes).toHaveLength(1);
    expect(routes[0].distanceMeters).toBe(346200);
    expect(routes[0].durationSeconds).toBe(22500);
    expect(routes[0].geometry).toHaveLength(3);
    expect(routes[0].geometry[0]).toEqual([12.9716, 77.5946]);
    expect(routes[0].steps).toHaveLength(2);
    expect(routes[0].summary).toBe('NH 48');
  });

  it('Throws ROUTING_NO_ROUTE_FOUND (400) for unroutable coordinates without retrying', async () => {
    getSpy.mockResolvedValueOnce({
      data: {
        code: 'NoRoute',
        message: 'Impossible route between land and ocean coordinates',
      },
    });

    try {
      await service.getDrivingRoutes(validOrigin, validDest);
      fail('Expected ROUTING_NO_ROUTE_FOUND');
    } catch (err: any) {
      expect(err).toBeInstanceOf(RoutingError);
      expect(err.code).toBe('ROUTING_NO_ROUTE_FOUND');
      expect(err.statusCode).toBe(400);
      expect(err.retryable).toBe(false);
    }

    expect(getSpy).toHaveBeenCalledTimes(1);
  });

  it('Throws ROUTING_RATE_LIMITED (429) and parses Retry-After header', async () => {
    const error429 = {
      isAxiosError: true,
      response: {
        status: 429,
        headers: { 'retry-after': '15' },
        data: { message: 'Too Many Requests' },
      },
    };
    jest.spyOn(axios, 'isAxiosError').mockReturnValue(true);
    getSpy.mockRejectedValue(error429);

    try {
      await service.getDrivingRoutes(validOrigin, validDest);
      fail('Expected ROUTING_RATE_LIMITED');
    } catch (err: any) {
      expect(err.code).toBe('ROUTING_RATE_LIMITED');
      expect(err.statusCode).toBe(429);
      expect(err.retryAfterSeconds).toBe(15);
    }
  });

  it('Retries once on 502/503 upstream provider error before throwing ROUTING_PROVIDER_ERROR', async () => {
    const error503 = {
      isAxiosError: true,
      response: {
        status: 503,
        data: { message: 'Service Unavailable' },
      },
    };
    jest.spyOn(axios, 'isAxiosError').mockReturnValue(true);
    getSpy.mockRejectedValue(error503);

    try {
      await service.getDrivingRoutes(validOrigin, validDest);
      fail('Expected ROUTING_PROVIDER_ERROR');
    } catch (err: any) {
      expect(err.code).toBe('ROUTING_PROVIDER_ERROR');
      expect(err.statusCode).toBe(502);
      expect(getSpy).toHaveBeenCalledTimes(2); // Attempt 1 + Attempt 2
    }
  });

  it('Verifies that osrmService does NOT have createFallbackRoute method (zero fabricated routes)', () => {
    expect((service as any).createFallbackRoute).toBeUndefined();
  });
});
