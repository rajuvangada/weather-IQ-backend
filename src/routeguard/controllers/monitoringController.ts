/**
 * Phase 4 monitoring endpoints.
 *
 * Routes (mounted under /api/trips):
 *   POST /:id/monitoring/start
 *   POST /:id/monitoring/stop
 *   GET  /:id/monitoring
 *   POST /:id/monitoring/position
 *
 * PRIVACY: the position handler reads latitude/longitude out of the body,
 * validates them, hands them to the service, and never echoes them back. No
 * request body containing coordinates is logged — error paths here log a
 * code, never the payload (blueprint §12.2).
 *
 * Ownership: a non-owner receives 404 via the service's ownership check,
 * matching the established trip contract.
 */
import { Response } from 'express';
import { AuthRequest } from '../../types/index.js';
import { monitoringService } from '../services/monitoringService.js';
import { RoutingError } from '../services/osrmService.js';

/**
 * Hand-rolled body validation.
 *
 * The backend does not depend on `zod` directly — the shared package uses it
 * to define contracts, and RouteGuard controllers validate route-plan and trip
 * bodies through those shared schemas. Monitoring bodies are small and
 * endpoint-specific, so they are validated inline rather than by adding a new
 * dependency to this package.
 *
 * Coordinates are range-checked so a malformed, swapped, or out-of-range
 * lat/lon is rejected before it reaches the projection maths.
 */
interface StartBody {
  consent?: unknown;
}

interface PositionBody {
  latitude?: unknown;
  longitude?: unknown;
  accuracyMeters?: unknown;
  clientTimestamp?: unknown;
}

function validateConsent(body: StartBody): boolean {
  return body?.consent === true;
}

interface ParsedPosition {
  latitude: number;
  longitude: number;
  accuracyMeters?: number;
  clientTimestamp?: string;
}

function validatePosition(body: PositionBody): ParsedPosition | null {
  const { latitude, longitude, accuracyMeters, clientTimestamp } = body ?? {};

  if (typeof latitude !== 'number' || !Number.isFinite(latitude)) return null;
  if (typeof longitude !== 'number' || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90) return null;
  if (longitude < -180 || longitude > 180) return null;

  if (accuracyMeters !== undefined) {
    if (typeof accuracyMeters !== 'number' || !Number.isFinite(accuracyMeters) || accuracyMeters < 0) {
      return null;
    }
  }

  if (clientTimestamp !== undefined) {
    if (typeof clientTimestamp !== 'string' || !Number.isFinite(Date.parse(clientTimestamp))) {
      return null;
    }
  }

  return {
    latitude,
    longitude,
    accuracyMeters: accuracyMeters as number | undefined,
    clientTimestamp: clientTimestamp as string | undefined,
  };
}

function parseTripId(req: AuthRequest): number {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    throw new RoutingError('INVALID_TRIP_ID', 'Trip id must be a positive integer.', 400, false);
  }
  return id;
}

function requireUserId(req: AuthRequest): number {
  const userId = req.user?.id;
  if (!userId) {
    throw new RoutingError('UNAUTHORIZED', 'Authentication required.', 401, false);
  }
  return userId;
}

/** Shared error translation, matching the existing RouteGuard response shape. */
function sendError(res: Response, error: unknown, context: string): void {
  if (error instanceof RoutingError) {
    if (error.statusCode === 429) {
      res.setHeader('Retry-After', error.retryAfterSeconds || 60);
    }
    res.status(error.statusCode).json({
      success: false,
      error: {
        code: error.code,
        message: error.message,
        retryAfterSeconds: error.retryAfterSeconds,
      },
    });
    return;
  }

  // Log the code, never a request body: bodies here may carry coordinates.
  console.error(`MonitoringController ${context} error:`, (error as Error)?.message);
  res.status(500).json({
    success: false,
    error: { code: 'INTERNAL_SERVER_ERROR', message: 'Monitoring request failed.' },
  });
}

export class MonitoringController {
  async start(req: AuthRequest, res: Response): Promise<void> {
    try {
      const tripId = parseTripId(req);
      const userId = requireUserId(req);

      if (!validateConsent(req.body ?? {})) {
        throw new RoutingError(
          'CONSENT_REQUIRED',
          'Explicit consent is required before monitoring can start.',
          400,
          false,
        );
      }

      const status = await monitoringService.start(tripId, userId, true);
      res.status(200).json({
        success: true,
        data: status,
        message: 'Trip monitoring started',
      });
    } catch (error) {
      sendError(res, error, 'start');
    }
  }

  async stop(req: AuthRequest, res: Response): Promise<void> {
    try {
      const tripId = parseTripId(req);
      const userId = requireUserId(req);
      const status = await monitoringService.stop(tripId, userId);
      res.status(200).json({
        success: true,
        data: status,
        message: 'Trip monitoring stopped',
      });
    } catch (error) {
      sendError(res, error, 'stop');
    }
  }

  async status(req: AuthRequest, res: Response): Promise<void> {
    try {
      const tripId = parseTripId(req);
      const userId = requireUserId(req);
      const status = await monitoringService.getStatus(tripId, userId);
      res.status(200).json({ success: true, data: status });
    } catch (error) {
      sendError(res, error, 'status');
    }
  }

  /**
   * Accept a position update. The coordinate is consumed and discarded;
   * the response contains derived scalars only.
   */
  async position(req: AuthRequest, res: Response): Promise<void> {
    try {
      const tripId = parseTripId(req);
      const userId = requireUserId(req);

      const parsed = validatePosition(req.body ?? {});
      if (!parsed) {
        throw new RoutingError(
          'INVALID_POSITION',
          'A valid latitude and longitude are required.',
          400,
          false,
        );
      }

      const outcome = await monitoringService.processProgress(tripId, userId, {
        latitude: parsed.latitude,
        longitude: parsed.longitude,
        accuracyMeters: parsed.accuracyMeters,
        clientTimestamp: parsed.clientTimestamp,
      });

      res.status(200).json({ success: true, data: outcome });
    } catch (error) {
      sendError(res, error, 'position');
    }
  }
}

export const monitoringController = new MonitoringController();
