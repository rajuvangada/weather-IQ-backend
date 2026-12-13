/**
 * Pure route-projection geometry for Phase 4 monitoring.
 *
 * Projects a raw lat/lon onto the saved route polyline and returns the
 * distance along the route plus the perpendicular offset.
 *
 * PRIVACY CONTRACT (blueprint §12.2, D-03)
 * The caller passes coordinates in, and this module returns ONLY scalars:
 * distance along the route, perpendicular distance, and the index of the
 * segment matched. No coordinate is retained, cached, or returned. Every
 * function here is pure and stateless, so there is nowhere for a coordinate
 * to persist even by accident.
 *
 * Zero I/O: no database, Redis, provider calls, or logging.
 */
import { MONITORING_PARAMETERS } from '@weatheriq/shared';

export interface RouteGeometryPoint {
  /** Latitude. Consumed immediately; never stored by this module. */
  lat: number;
  /** Longitude. Consumed immediately; never stored by this module. */
  lon: number;
}

export interface ProjectionResult {
  /** Distance from the route start to the projected point, in km. */
  distanceAlongKm: number;
  /** Perpendicular distance from the route, in km. */
  perpendicularKm: number;
  /** Index of the matched segment (segment i runs from point i to i+1). */
  segmentIndex: number;
  /** Whether the point fell inside the requested search window. */
  withinWindow: boolean;
}

const EARTH_RADIUS_KM = 6371;

/** Great-circle distance between two points, in km. */
export function haversineKm(a: RouteGeometryPoint, b: RouteGeometryPoint): number {
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Cumulative distance from the start to each vertex, in km. */
export function cumulativeDistances(geometry: RouteGeometryPoint[]): number[] {
  const cum: number[] = new Array(geometry.length);
  cum[0] = 0;
  for (let i = 1; i < geometry.length; i++) {
    cum[i] = cum[i - 1] + haversineKm(geometry[i - 1], geometry[i]);
  }
  return cum;
}

/**
 * Local equirectangular projection of a point onto a segment, in km.
 *
 * Uses a flat approximation around the segment's origin. Valid because route
 * segments are short relative to Earth's radius; the error is far below GPS
 * accuracy at the scales involved.
 */
function projectOntoSegment(
  p: RouteGeometryPoint,
  a: RouteGeometryPoint,
  b: RouteGeometryPoint,
): { alongKm: number; perpendicularKm: number } {
  const latRad = (a.lat * Math.PI) / 180;
  const kmPerDegLat = 111.32;
  const kmPerDegLon = 111.32 * Math.cos(latRad);

  // Segment vector in local km.
  const bx = (b.lon - a.lon) * kmPerDegLon;
  const by = (b.lat - a.lat) * kmPerDegLat;
  // Point vector from segment start, in local km.
  const px = (p.lon - a.lon) * kmPerDegLon;
  const py = (p.lat - a.lat) * kmPerDegLat;

  const segLenSq = bx * bx + by * by;
  if (segLenSq === 0) {
    // Degenerate segment: treat as a point.
    const d = Math.sqrt(px * px + py * py);
    return { alongKm: 0, perpendicularKm: d };
  }

  // Clamped projection parameter so the point maps inside the segment.
  let t = (px * bx + py * by) / segLenSq;
  t = Math.min(1, Math.max(0, t));

  const projX = bx * t;
  const projY = by * t;
  const dx = px - projX;
  const dy = py - projY;

  return {
    alongKm: Math.sqrt(projX * projX + projY * projY),
    perpendicularKm: Math.sqrt(dx * dx + dy * dy),
  };
}

export interface ProjectOptions {
  /**
   * Restrict the search to a window around the last known progress
   * (§12.3 step 2). Omit to search the whole route, which is what a resumed
   * session needs.
   */
  windowFromKm?: number;
  windowToKm?: number;
}

/**
 * Snap a position to the route polyline.
 *
 * Returns the closest projection. When a window is supplied and no segment in
 * it is within the window bounds, falls back to the whole route and reports
 * `withinWindow: false`, so the caller can tell "resumed session" from
 * "genuinely far away".
 */
export function projectOntoRoute(
  point: RouteGeometryPoint,
  geometry: RouteGeometryPoint[],
  options: ProjectOptions = {},
): ProjectionResult | null {
  if (geometry.length < 2) return null;

  const cum = cumulativeDistances(geometry);
  const totalKm = cum[cum.length - 1];

  const { windowFromKm, windowToKm } = options;
  const hasWindow =
    typeof windowFromKm === 'number' && typeof windowToKm === 'number';

  let best: ProjectionResult | null = null;

  for (let i = 0; i < geometry.length - 1; i++) {
    const segStartKm = cum[i];
    const segEndKm = cum[i + 1];

    if (hasWindow) {
      const from = windowFromKm!;
      const to = Math.min(windowToKm!, totalKm);
      // Skip segments entirely outside the window.
      if (segEndKm < from || segStartKm > to) continue;
    }

    const { alongKm, perpendicularKm } = projectOntoSegment(
      point,
      geometry[i],
      geometry[i + 1],
    );

    // The projection must LAND inside the window, not merely come from a
    // segment that overlaps it. Without this, a long segment overlapping the
    // window's edge wins with a projection far outside it, and the
    // whole-route fallback below never fires — silently reporting a position
    // tens of km from the real one.
    const absoluteKm = segStartKm + alongKm;
    if (hasWindow) {
      const from = windowFromKm!;
      const to = Math.min(windowToKm!, totalKm);
      if (absoluteKm < from || absoluteKm > to) continue;
    }

    if (best === null || perpendicularKm < best.perpendicularKm) {
      best = {
        distanceAlongKm: absoluteKm,
        perpendicularKm,
        segmentIndex: i,
        withinWindow: hasWindow,
      };
    }
  }

  if (best === null && hasWindow) {
    // Nothing landed inside the window: retry over the entire route.
    // Handles a resumed session whose stored progress is stale, and a
    // genuinely large deviation from the last known point.
    const full = projectOntoRoute(point, geometry, {});
    return full ? { ...full, withinWindow: false } : null;
  }

  return best;
}

/** Whether a projected position counts as on-route (§12.3 step 3). */
export function isOnRoute(perpendicularKm: number): boolean {
  return perpendicularKm <= MONITORING_PARAMETERS.routeDeviationKm;
}

/**
 * Total planned duration at a given distance along the route, derived from
 * checkpoint ETAs. Used for pace-based ETA re-estimation (§12.3 step 4).
 *
 * Returns null when no checkpoint brackets the distance, so the caller can
 * fall back to the planned ETA rather than inventing one.
 */
export function plannedDurationAtDistance(
  distanceKm: number,
  checkpoints: Array<{ distanceFromStartKm: number; durationFromStartSeconds: number }>,
): number | null {
  if (checkpoints.length === 0) return null;

  const sorted = [...checkpoints].sort(
    (a, b) => a.distanceFromStartKm - b.distanceFromStartKm,
  );

  if (distanceKm <= sorted[0].distanceFromStartKm) return sorted[0].durationFromStartSeconds;

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    if (distanceKm <= cur.distanceFromStartKm) {
      const span = cur.distanceFromStartKm - prev.distanceFromStartKm;
      if (span <= 0) return cur.durationFromStartSeconds;
      const t = (distanceKm - prev.distanceFromStartKm) / span;
      return (
        prev.durationFromStartSeconds +
        t * (cur.durationFromStartSeconds - prev.durationFromStartSeconds)
      );
    }
  }

  return sorted[sorted.length - 1].durationFromStartSeconds;
}
