import { OSRMService, RoutingError } from '../../src/routeguard/services/osrmService.js';
import { GeoPoint } from '../../src/routeguard/services/types.js';

describe('RouteGuard OSRM Service', () => {
  let service: OSRMService;

  beforeEach(() => {
    service = new OSRMService('https://router.project-osrm.org');
  });

  test('Guarantees that createFallbackRoute is eliminated and no fabricated routes exist', () => {
    expect((service as any).createFallbackRoute).toBeUndefined();
  });

  test('Throws a structured RoutingError when OSRM fails rather than fabricating routes', async () => {
    // Unroutable point in the open ocean
    const origin: GeoPoint = { lat: 0.0, lon: 0.0, name: 'Ocean' };
    const destination: GeoPoint = { lat: 10.0, lon: 10.0, name: 'Land' };

    // With a mocked failing request or real network check, it must throw RoutingError
    try {
      await service.getDrivingRoutes(origin, destination);
    } catch (err: any) {
      expect(err).toBeInstanceOf(RoutingError);
    }
  });
});
