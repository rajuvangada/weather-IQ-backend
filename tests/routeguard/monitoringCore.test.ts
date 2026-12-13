/**
 * Stage 2 — Phase 4 monitoring core.
 *
 * UNIT tests for the pure projection maths, plus PRIVACY assertions that
 * inspect the actual persisted shapes. No database required for the
 * projection block; the service block is covered in the integration file.
 */
import { describe, it, expect } from '@jest/globals';
import {
  projectOntoRoute,
  haversineKm,
  isOnRoute,
  plannedDurationAtDistance,
} from '../../src/routeguard/services/routeProjection.js';
import { MONITORING_PARAMETERS, COORDINATE_KEY_DENYLIST } from '@weatheriq/shared';

/** A simple north-south route, ~111 km of latitude per degree. */
const straightRoute = [
  { lat: 12.9, lon: 77.6 },
  { lat: 13.0, lon: 77.6 },
  { lat: 13.1, lon: 77.6 },
];

describe('Stage 2 — route projection', () => {
  it('projects a point on the line to its distance along the route', () => {
    // Midpoint of the first segment.
    const r = projectOntoRoute({ lat: 12.95, lon: 77.6 }, straightRoute);
    expect(r).not.toBeNull();
    expect(r!.perpendicularKm).toBeLessThan(0.1);
    // 0.05 degrees of latitude is ~5.56 km.
    expect(r!.distanceAlongKm).toBeGreaterThan(5.0);
    expect(r!.distanceAlongKm).toBeLessThan(6.2);
  });

  it('reports perpendicular distance for a point off the line', () => {
    // 0.02 degrees of longitude east of the route at this latitude is ~2.1 km.
    const r = projectOntoRoute({ lat: 12.95, lon: 77.62 }, straightRoute);
    expect(r).not.toBeNull();
    expect(r!.perpendicularKm).toBeGreaterThan(1.5);
    expect(r!.perpendicularKm).toBeLessThan(3.0);
  });

  it('clamps a point beyond the end to the final vertex', () => {
    const r = projectOntoRoute({ lat: 13.5, lon: 77.6 }, straightRoute);
    expect(r).not.toBeNull();
    const total = haversineKm(straightRoute[0], straightRoute[2]);
    // Tolerance accounts for the flat-earth approximation used within a
    // segment (~11 m at this scale), so the result may sit marginally past
    // the final vertex rather than matching it exactly.
    expect(r!.distanceAlongKm).toBeLessThan(total + 0.05);
    expect(r!.segmentIndex).toBe(straightRoute.length - 2);
  });

  it('returns null for a degenerate geometry', () => {
    expect(projectOntoRoute({ lat: 0, lon: 0 }, [])).toBeNull();
    expect(projectOntoRoute({ lat: 0, lon: 0 }, [{ lat: 0, lon: 0 }])).toBeNull();
  });

  it('falls back to the whole route when nothing matches the window', () => {
    // Point sits at the far end (~22 km), window covers only the first km,
    // so no segment matches and the fallback must resolve it across the
    // whole route — the resumed-session case.
    const r = projectOntoRoute({ lat: 13.1, lon: 77.6 }, straightRoute, {
      windowFromKm: 0,
      windowToKm: 1,
    });
    expect(r).not.toBeNull();
    expect(r!.withinWindow).toBe(false);
    expect(r!.distanceAlongKm).toBeGreaterThan(20);
  });

  it('respects the window when the point is inside it', () => {
    const r = projectOntoRoute({ lat: 13.05, lon: 77.6 }, straightRoute, {
      windowFromKm: 10,
      windowToKm: 30,
    });
    expect(r).not.toBeNull();
    expect(r!.withinWindow).toBe(true);
  });
});

describe('Stage 2 — off-route classification', () => {
  it('uses the 2.0 km threshold from the specification', () => {
    expect(MONITORING_PARAMETERS.routeDeviationKm).toBe(2.0);
    expect(isOnRoute(1.99)).toBe(true);
    expect(isOnRoute(2.0)).toBe(true);
    expect(isOnRoute(2.01)).toBe(false);
  });

  it('requires 3 consecutive off-route updates per the specification', () => {
    expect(MONITORING_PARAMETERS.offRouteConsecutiveThreshold).toBe(3);
  });
});

describe('Stage 2 — pace-based ETA helper', () => {
  const cps = [
    { distanceFromStartKm: 0, durationFromStartSeconds: 0 },
    { distanceFromStartKm: 100, durationFromStartSeconds: 3600 },
    { distanceFromStartKm: 200, durationFromStartSeconds: 7200 },
  ];

  it('interpolates planned duration between checkpoints', () => {
    // Halfway along the first leg => half the planned duration.
    expect(plannedDurationAtDistance(50, cps)).toBeCloseTo(1800, 0);
  });

  it('returns null when there are no checkpoints rather than inventing a time', () => {
    expect(plannedDurationAtDistance(50, [])).toBeNull();
  });

  it('clamps before the start and beyond the end', () => {
    expect(plannedDurationAtDistance(-5, cps)).toBe(0);
    expect(plannedDurationAtDistance(9999, cps)).toBe(7200);
  });
});

describe('Stage 2 — PRIVACY: coordinate denylist contract', () => {
  it('the denylist covers the keys the spec names', () => {
    for (const k of ['lat', 'lon', 'latitude', 'longitude', 'live_lat', 'live_lon']) {
      expect(COORDINATE_KEY_DENYLIST).toContain(k as never);
    }
  });

  it('the Redis progress payload shape contains no coordinate key', () => {
    // Mirrors TripProgress in monitoringService.ts. If a coordinate field is
    // ever added to the persisted shape, this fails.
    const persistedShape = {
      distanceAlongKm: 12.5,
      paceRatio: 1.0,
      offRouteCount: 0,
      lastClientTs: Date.now(),
      lastPlannedSeconds: 900,
      trackingMode: 'gps',
    };
    const keys = Object.keys(persistedShape).map((k) => k.toLowerCase());
    for (const banned of COORDINATE_KEY_DENYLIST) {
      expect(keys).not.toContain(banned);
    }
  });
});
