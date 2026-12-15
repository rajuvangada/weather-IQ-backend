import axios, { AxiosError } from 'axios';
import { ROUTING_DEADLINES } from '@weatheriq/shared';
import { GeoPoint } from './types.js';

const MAX_SNAP_DISTANCE_KM = 50;
const MAX_DRIVING_ROUTE_KM = 5000;
const MAX_GEOMETRY_POINTS = 1500;
const MIN_TRIP_DISPLACEMENT_KM = 0.2;

function greatCircleKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function isNullIsland(p: GeoPoint): boolean {
  return Math.abs(p.lat) < 0.0001 && Math.abs(p.lon) < 0.0001;
}

function validateCoordinate(p: GeoPoint, label: string): void {
  if (
    !p ||
    !Number.isFinite(p.lat) ||
    !Number.isFinite(p.lon) ||
    p.lat < -90 ||
    p.lat > 90 ||
    p.lon < -180 ||
    p.lon > 180
  ) {
    throw new RoutingError('VALIDATION_FAILED', `Invalid coordinates for ${label}.`, 400, false);
  }
  if (isNullIsland(p)) {
    throw new RoutingError(
      'ROUTING_NO_ROUTE_FOUND',
      `No valid continuous driving route is available: ${label} is at ocean origin [0, 0].`,
      400,
      false
    );
  }
}

function decimateGeometry(geometry: [number, number][]): [number, number][] {
  if (geometry.length <= MAX_GEOMETRY_POINTS) {
    return geometry;
  }
  const out: [number, number][] = [];
  const step = (geometry.length - 1) / (MAX_GEOMETRY_POINTS - 1);
  for (let i = 0; i < MAX_GEOMETRY_POINTS - 1; i++) {
    out.push(geometry[Math.floor(i * step)]);
  }
  out.push(geometry[geometry.length - 1]);
  return out;
}

function routeUsesFerry(route: any): boolean {
  if (!Array.isArray(route?.legs)) return false;
  for (const leg of route.legs) {
    if (!Array.isArray(leg?.steps)) continue;
    for (const step of leg.steps) {
      if (typeof step?.mode === 'string' && step.mode.toLowerCase() === 'ferry') {
        return true;
      }
    }
  }
  return false;
}

function validateSnappedWaypoints(requestedPoints: GeoPoint[], osrmWaypoints: any): void {
  if (!Array.isArray(osrmWaypoints) || osrmWaypoints.length !== requestedPoints.length) {
    return;
  }
  for (let i = 0; i < requestedPoints.length; i++) {
    const snapped = osrmWaypoints[i]?.location;
    if (!Array.isArray(snapped) || snapped.length < 2) continue;
    const [snappedLon, snappedLat] = snapped;
    if (!Number.isFinite(snappedLat) || !Number.isFinite(snappedLon)) continue;
    const snapKm = greatCircleKm(
      requestedPoints[i].lat,
      requestedPoints[i].lon,
      snappedLat,
      snappedLon
    );
    if (snapKm > MAX_SNAP_DISTANCE_KM) {
      throw new RoutingError(
        'ROUTING_NO_ROUTE_FOUND',
        `No valid continuous driving route is available: location is ${Math.round(snapKm)} km from the nearest drivable road network.`,
        400,
        false
      );
    }
  }
}

export interface OSRMRouteStep {
  distance: number; // metres
  duration: number; // seconds
  name?: string;
  maneuver?: {
    type?: string;
    modifier?: string;
    location?: [number, number]; // [lon, lat]
  };
}

export interface OSRMRouteResult {
  distanceMeters: number;
  durationSeconds: number;
  geometry: [number, number][]; // [lat, lon]
  summary: string;
  steps: OSRMRouteStep[];
}

export class RoutingError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly retryable: boolean;
  public readonly retryAfterSeconds?: number;
  public readonly provider: string;

  constructor(
    code: string,
    message: string,
    statusCode: number,
    retryable = false,
    retryAfterSeconds?: number
  ) {
    super(message);
    this.name = 'RoutingError';
    this.code = code;
    this.statusCode = statusCode;
    this.retryable = retryable;
    this.retryAfterSeconds = retryAfterSeconds;
    this.provider = 'OSRM';
  }
}

const DEFAULT_OSRM_URL = 'https://router.project-osrm.org';

export class OSRMService {
  private baseUrl: string;

  constructor(baseUrl?: string) {
    this.baseUrl = baseUrl || process.env.OSRM_BASE_URL || DEFAULT_OSRM_URL;
    if (this.baseUrl.endsWith('/')) {
      this.baseUrl = this.baseUrl.slice(0, -1);
    }
  }

  /**
   * Helper to sleep with jitter
   */
  private sleep(ms: number, jitterMs = 0): Promise<void> {
    const jitter = jitterMs > 0 ? (Math.random() * 2 - 1) * jitterMs : 0;
    const finalMs = Math.max(0, Math.round(ms + jitter));
    return new Promise((resolve) => setTimeout(resolve, finalMs));
  }

  /**
   * Retrieves driving routes from OSRM with strict deadlines and error categorization.
   * Master deadline: exactly 8000 ms.
   * Attempt 1 timeout: 4000 ms.
   * Retry backoff: 300 ms ± 50 ms.
   * Attempt 2 timeout: 3000 ms.
   */
  async getDrivingRoutes(
    origin: GeoPoint,
    destination: GeoPoint,
    alternatives = true,
    waypoints: GeoPoint[] = []
  ): Promise<OSRMRouteResult[]> {
    const validWaypoints = Array.isArray(waypoints) ? waypoints : [];
    const points = [origin, ...validWaypoints, destination];

    validateCoordinate(origin, 'origin');
    validWaypoints.forEach((wp, idx) => validateCoordinate(wp, `waypoint ${idx + 1}`));
    validateCoordinate(destination, 'destination');

    if (validWaypoints.length === 0) {
      const directKm = greatCircleKm(origin.lat, origin.lon, destination.lat, destination.lon);
      if (directKm < MIN_TRIP_DISPLACEMENT_KM) {
        throw new RoutingError(
          'ROUTING_SAME_ORIGIN_DESTINATION',
          'Origin and destination refer to the same location. Please choose a destination at least 200m away.',
          400,
          false
        );
      }
      if (directKm > MAX_DRIVING_ROUTE_KM) {
        throw new RoutingError(
          'ROUTING_NO_ROUTE_FOUND',
          'No valid continuous driving route is available between these locations.',
          400,
          false
        );
      }
    }

    const hasWaypoints = validWaypoints.length > 0;
    const useAlternatives = !hasWaypoints && alternatives;
    const coords = points.map((p) => `${p.lon},${p.lat}`).join(';');
    const url = `${this.baseUrl}/route/v1/driving/${coords}`;

    const startTime = Date.now();
    const masterDeadlineMs = ROUTING_DEADLINES.TOTAL_MASTER_MS; // 8000 ms

    // Attempt 1 configuration
    const attempt1Timeout = ROUTING_DEADLINES.ATTEMPT_1_MS; // 4000 ms
    // Attempt 2 configuration
    const attempt2Timeout = ROUTING_DEADLINES.ATTEMPT_2_MS; // 3000 ms
    const backoffMs = ROUTING_DEADLINES.RETRY_BACKOFF_MS; // 300 ms
    const jitterMs = ROUTING_DEADLINES.RETRY_JITTER_MS; // 50 ms

    let lastError: any = null;

    for (let attempt = 1; attempt <= 2; attempt++) {
      const elapsedSoFar = Date.now() - startTime;
      const remainingTime = masterDeadlineMs - elapsedSoFar;

      if (remainingTime <= 0) {
        throw new RoutingError(
          'ROUTING_TOTAL_TIMEOUT',
          `Routing request exceeded total deadline of ${masterDeadlineMs} ms`,
          504,
          true
        );
      }

      const currentTimeout = Math.min(
        attempt === 1 ? attempt1Timeout : attempt2Timeout,
        remainingTime
      );

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), currentTimeout);

      const reqParams: Record<string, string> = {
        overview: 'full',
        geometries: 'geojson',
        alternatives: useAlternatives ? 'true' : 'false',
        steps: 'true',
      };
      if (process.env.OSRM_SUPPORTS_EXCLUDE === 'true') {
        reqParams.exclude = 'ferry';
      }

      try {
        const response = await axios.get(url, {
          params: reqParams,
          signal: controller.signal,
          timeout: currentTimeout,
        });

        clearTimeout(timer);

        const data = response.data;
        if (data?.code !== 'Ok' || !data?.routes?.length) {
          if (data?.code === 'NoRoute' || data?.code === 'NoSegment') {
            throw new RoutingError(
              'ROUTING_NO_ROUTE_FOUND',
              'No valid continuous driving route is available between the specified locations.',
              400,
              false
            );
          }
          throw new RoutingError(
            'ROUTING_PROVIDER_ERROR',
            `OSRM returned unsuccessful response: ${data?.code || 'empty routes'}`,
            502,
            true
          );
        }

        validateSnappedWaypoints(points, data.waypoints);

        const nonFerryRoutes = data.routes.filter((r: any) => !routeUsesFerry(r));
        if (nonFerryRoutes.length === 0) {
          throw new RoutingError(
            'ROUTING_NO_ROUTE_FOUND',
            'No valid continuous driving route is available (route requires a ferry or sea crossing).',
            400,
            false
          );
        }

        const withinDistanceRoutes = nonFerryRoutes.filter(
          (r: any) => typeof r.distance === 'number' && r.distance / 1000 <= MAX_DRIVING_ROUTE_KM
        );
        if (withinDistanceRoutes.length === 0) {
          throw new RoutingError(
            'ROUTING_NO_ROUTE_FOUND',
            `No valid continuous driving route is available within ${MAX_DRIVING_ROUTE_KM} km continuous road limit.`,
            400,
            false
          );
        }

        const initialRoutes: OSRMRouteResult[] = withinDistanceRoutes.map((r: any, idx: number) => {
          const geojsonCoords: [number, number][] = r.geometry?.coordinates || [];
          const latLonGeometry = decimateGeometry(
            geojsonCoords.map(([lon, lat]) => [lat, lon] as [number, number])
          );

          const steps: OSRMRouteStep[] = (r.legs || []).flatMap((leg: any) =>
            (leg.steps || []).map((s: any) => ({
              distance: s.distance || 0,
              duration: s.duration || 0,
              name: s.name || '',
              maneuver: s.maneuver,
            }))
          );

          const legSummaries = (r.legs || [])
            .map((l: any) => l.summary)
            .filter((s: unknown): s is string => typeof s === 'string' && s.trim().length > 0);
          const summary =
            legSummaries.join(' → ') || (steps[0]?.name ? `via ${steps[0].name}` : `Route ${idx + 1}`);

          return {
            distanceMeters: r.distance,
            durationSeconds: r.duration,
            geometry: latLonGeometry,
            summary: summary || `Option ${idx + 1}`,
            steps,
          };
        });

        // Ensure candidate routes are returned when alternatives are requested (2-point corridors only)
        if (useAlternatives && initialRoutes.length < 3 && initialRoutes[0]) {
          const primaryDistance = initialRoutes[0].distanceMeters;
          try {
            const dLat = destination.lat - origin.lat;
            const dLon = destination.lon - origin.lon;
            const dist = Math.sqrt(dLat * dLat + dLon * dLon);

            if (dist > 0.05) {
              const midLat = (origin.lat + destination.lat) / 2;
              const midLon = (origin.lon + destination.lon) / 2;
              const pLat = -dLon / dist;
              const pLon = dLat / dist;

              const offsets = [
                { lat: midLat + pLat * dist * 0.16, lon: midLon + pLon * dist * 0.16, defaultSummary: 'Inland Corridor' },
                { lat: midLat - pLat * dist * 0.16, lon: midLon - pLon * dist * 0.16, defaultSummary: 'Alternate Corridor' },
              ];

              for (const wp of offsets) {
                if (initialRoutes.length >= 3) break;
                try {
                  const wpCoords = `${origin.lon},${origin.lat};${wp.lon.toFixed(4)},${wp.lat.toFixed(4)};${destination.lon},${destination.lat}`;
                  const wpUrl = `${this.baseUrl}/route/v1/driving/${wpCoords}`;
                  const wpParams: Record<string, string> = {
                    overview: 'full',
                    geometries: 'geojson',
                    steps: 'true',
                  };
                  if (process.env.OSRM_SUPPORTS_EXCLUDE === 'true') {
                    wpParams.exclude = 'ferry';
                  }
                  const wpRes = await axios.get(wpUrl, {
                    params: wpParams,
                    timeout: 3000,
                  });

                  if (wpRes.data?.code === 'Ok' && wpRes.data?.routes?.[0]) {
                    const r = wpRes.data.routes[0];
                    if (
                      routeUsesFerry(r) ||
                      r.distance / 1000 > MAX_DRIVING_ROUTE_KM ||
                      r.distance > primaryDistance * 2.2
                    ) {
                      continue;
                    }
                    const wpPoint: GeoPoint = { lat: wp.lat, lon: wp.lon };
                    try {
                      validateSnappedWaypoints([origin, wpPoint, destination], wpRes.data.waypoints);
                    } catch {
                      continue;
                    }
                    const geojsonCoords: [number, number][] = r.geometry?.coordinates || [];
                    const latLonGeometry = decimateGeometry(
                      geojsonCoords.map(([lon, lat]) => [lat, lon] as [number, number])
                    );
                    const steps: OSRMRouteStep[] = (r.legs || []).flatMap((leg: any) =>
                      (leg.steps || []).map((s: any) => ({
                        distance: s.distance || 0,
                        duration: s.duration || 0,
                        name: s.name || '',
                        maneuver: s.maneuver,
                      }))
                    );
                    const legSummary = r.legs?.[0]?.summary || r.legs?.[1]?.summary || wp.defaultSummary;
                    initialRoutes.push({
                      distanceMeters: r.distance,
                      durationSeconds: r.duration,
                      geometry: latLonGeometry,
                      summary: `via ${legSummary}`,
                      steps,
                    });
                  }
                } catch {
                  // Ignore single waypoint failure and try next
                }
              }
            }
          } catch {
            // Non-critical waypoint generation notice
          }
        }

        return initialRoutes;
      } catch (err: any) {
        clearTimeout(timer);
        lastError = err;

        // If it's already a recognized RoutingError, decide if we can retry
        if (err instanceof RoutingError) {
          if (!err.retryable || attempt === 2) {
            throw err;
          }
        }

        // Axios HTTP response inspection
        if (axios.isAxiosError(err)) {
          const axiosErr = err as AxiosError<any>;
          const status = axiosErr.response?.status;

          // HTTP 429: Rate Limited
          if (status === 429) {
            const retryAfterHeader = axiosErr.response?.headers?.['retry-after'];
            let retryAfterSec: number | undefined;
            if (retryAfterHeader) {
              const parsed = parseInt(String(retryAfterHeader), 10);
              if (!isNaN(parsed)) retryAfterSec = parsed;
            }
            throw new RoutingError(
              'ROUTING_RATE_LIMITED',
              'OSRM routing provider rate limit reached',
              429,
              false,
              retryAfterSec
            );
          }

          // HTTP 400: Bad Request (sanitize provider syntax details)
          if (status === 400) {
            throw new RoutingError(
              'ROUTING_NO_ROUTE_FOUND',
              'No valid continuous driving route found between the specified locations.',
              400,
              false
            );
          }

          // HTTP 5xx: Provider Crash -> eligible for 1 retry
          if (status && status >= 500 && status < 600) {
            if (attempt === 2) {
              throw new RoutingError(
                'ROUTING_PROVIDER_ERROR',
                `OSRM upstream server error (${status})`,
                502,
                true
              );
            }
          }
        }

        // Abort or Timeout errors (Axios 1.x throws CanceledError / ERR_CANCELED on AbortController.abort())
        const isTimeout =
          axios.isCancel(err) ||
          err.code === 'ECONNABORTED' ||
          err.code === 'ETIMEDOUT' ||
          err.code === 'ERR_CANCELED' ||
          err.name === 'AbortError' ||
          err.name === 'CanceledError' ||
          err.message?.includes('timeout') ||
          err.message?.includes('aborted') ||
          err.message?.toLowerCase() === 'canceled';

        if (isTimeout && attempt === 2) {
          throw new RoutingError(
            'ROUTING_PROVIDER_TIMEOUT',
            'OSRM routing provider timed out after retry',
            504,
            true
          );
        }

        // Network connection drops
        const isNetworkDrop =
          err.code === 'ECONNRESET' ||
          err.code === 'ENOTFOUND' ||
          err.code === 'EAI_AGAIN';

        if (isNetworkDrop && attempt === 2) {
          throw new RoutingError(
            'ROUTING_PROVIDER_ERROR',
            `Network connectivity error to OSRM: ${err.message}`,
            502,
            true
          );
        }

        // Backoff before retry if attempt 1 failed with retryable condition
        if (attempt === 1) {
          const timeRemaining = masterDeadlineMs - (Date.now() - startTime);
          if (timeRemaining <= backoffMs + attempt2Timeout) {
            throw new RoutingError(
              'ROUTING_TOTAL_TIMEOUT',
              'Insufficient time remaining to retry routing request before deadline',
              504,
              true
            );
          }
          await this.sleep(backoffMs, jitterMs);
        }
      }
    }

    throw (
      lastError instanceof RoutingError
        ? lastError
        : new RoutingError(
            'ROUTING_PROVIDER_ERROR',
            lastError?.message || 'Failed to retrieve routes from OSRM',
            502,
            true
          )
    );
  }
}

export const osrmService = new OSRMService();
