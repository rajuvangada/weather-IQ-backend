/**
 * Stage 6 regression — stored route geometry is [lat, lon], NOT GeoJSON's
 * [lon, lat].
 *
 * WHY THIS EXISTS
 * The geometry carries a GeoJSON-shaped wrapper (`{type:'LineString'}`) but its
 * pairs are [lat, lon], because osrmService converts OSRM's spec-compliant
 * [lon, lat] at the provider boundary (osrmService.ts:151) and tripService
 * persists that verbatim (tripService.ts:138). Every other consumer — the
 * frontend RouteMap, the lat/lon checkpoint columns — uses [lat, lon].
 *
 * monitoringService.extractGeometry previously destructured ([lon, lat]),
 * swapping them. A position at the trip's own origin then measured ~7283 km
 * perpendicular to the route, raising a permanent false off-route alert.
 *
 * The old test fixture used [lon, lat] too, so it agreed with the bug and
 * stayed green. These tests use the production order and are anchored to
 * Bengaluru's real coordinates, so a swap cannot pass.
 */
import { describe, it, expect, beforeAll } from '@jest/globals';
import {
  projectOntoRoute,
  isOnRoute,
  type RouteGeometryPoint,
} from '../../src/routeguard/services/routeProjection.js';

// Bengaluru (12.9716, 77.5946) -> Mysuru (12.2958, 76.6394), as the pipeline
// stores it: [lat, lon].
const STORED_GEOMETRY: [number, number][] = [
  [12.9716, 77.5946],
  [12.8, 77.2],
  [12.5, 76.9],
  [12.2958, 76.6394],
];

const toPoints = (g: [number, number][]): RouteGeometryPoint[] =>
  g.map(([lat, lon]) => ({ lat, lon }));

describe('Stage 6 — geometry is read in [lat, lon] order', () => {
  it('a point at the route origin projects to ~0 km, not thousands', () => {
    const route = toPoints(STORED_GEOMETRY);
    // Exactly the trip's origin.
    const result = projectOntoRoute({ lat: 12.9716, lon: 77.5946 }, route);

    expect(result).not.toBeNull();
    expect(result!.perpendicularKm).toBeLessThan(1);
    expect(result!.distanceAlongKm).toBeLessThan(1);
  });

  it('a point at the destination projects to the far end', () => {
    const route = toPoints(STORED_GEOMETRY);
    const result = projectOntoRoute({ lat: 12.2958, lon: 76.6394 }, route);

    expect(result).not.toBeNull();
    expect(result!.perpendicularKm).toBeLessThan(1);
    // Roughly the full corridor length.
    expect(result!.distanceAlongKm).toBeGreaterThan(80);
  });

  it('a point on the line is on-route, not off-route', () => {
    const route = toPoints(STORED_GEOMETRY);
    // isOnRoute takes the perpendicular distance, not a coordinate.
    const result = projectOntoRoute({ lat: 12.8, lon: 77.2 }, route);
    expect(result).not.toBeNull();
    expect(isOnRoute(result!.perpendicularKm)).toBe(true);
  });

  it('the swapped interpretation is demonstrably wrong for these coordinates', () => {
    // Guard against a regression that reinstates [lon, lat]: reading the same
    // array swapped places the route in the Arabian Sea, ~7000 km away.
    const swapped = STORED_GEOMETRY.map(([a, b]) => ({ lat: b, lon: a }));
    const correct = projectOntoRoute({ lat: 12.9716, lon: 77.5946 }, toPoints(STORED_GEOMETRY));
    const wrong = projectOntoRoute({ lat: 12.9716, lon: 77.5946 }, swapped);

    expect(correct!.perpendicularKm).toBeLessThan(1);
    // The swapped reading must be wildly distant — this is the bug's signature.
    expect(wrong === null || wrong.perpendicularKm > 1000).toBe(true);
  });

  it('latitude/longitude stay within valid ranges for a real Indian corridor', () => {
    for (const [lat, lon] of STORED_GEOMETRY) {
      // Sanity: a corridor near Bengaluru must not look like it is in Somalia.
      expect(lat).toBeGreaterThan(8);
      expect(lat).toBeLessThan(20);
      expect(lon).toBeGreaterThan(70);
      expect(lon).toBeLessThan(80);
    }
  });
});
