/**
 * Phase 5 delivery endpoints.
 *
 *   POST /api/trips/alerts/:eventId/acknowledge
 *   GET  /api/trips/alerts/:eventId/delivery
 *   GET  /api/trips/alerts/pending
 *
 * Acknowledgement is the ONLY path to the `confirmed` delivery state, per the
 * specification: the recipient acted. Ownership is enforced inside the service
 * by joining through the trip, and a non-owner receives 404 so the existence
 * of another user's alert is not leaked.
 */
import { Response } from 'express';
import { AuthRequest } from '../../types/index.js';
import { deliveryService } from '../services/deliveryService.js';
import { RoutingError } from '../services/osrmService.js';

function requireUserId(req: AuthRequest): number {
  const userId = req.user?.id;
  if (!userId) {
    throw new RoutingError('UNAUTHORIZED', 'Authentication required.', 401, false);
  }
  return userId;
}

function parseEventId(raw: string | undefined): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw new RoutingError('INVALID_EVENT_ID', 'Event id must be a positive integer.', 400, false);
  }
  return id;
}

function sendError(res: Response, error: unknown, context: string): void {
  if (error instanceof RoutingError) {
    res.status(error.statusCode).json({
      success: false,
      error: { code: error.code, message: error.message },
    });
    return;
  }
  console.error(`DeliveryController ${context} error:`, (error as Error)?.message);
  res.status(500).json({
    success: false,
    error: { code: 'INTERNAL_SERVER_ERROR', message: 'Delivery request failed.' },
  });
}

export class DeliveryController {
  /**
   * Acknowledge an in-app alert. Idempotent: acknowledging twice is a success,
   * flagged as already acknowledged, and never creates a second transition.
   */
  async acknowledge(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = requireUserId(req);
      const eventId = parseEventId(req.params.eventId);

      const result = await deliveryService.acknowledge(eventId, userId);
      if (result === null) {
        // Not found, or owned by someone else. Same response either way.
        throw new RoutingError('ALERT_NOT_FOUND', 'Alert not found.', 404, false);
      }

      res.status(200).json({
        success: true,
        data: {
          eventId,
          acknowledged: true,
          alreadyAcknowledged: result.alreadyAcknowledged,
          // `updatedAt` on the delivery row is the acknowledgement time.
          acknowledgedState: 'confirmed',
        },
        message: result.alreadyAcknowledged ? 'Alert already acknowledged' : 'Alert acknowledged',
      });
    } catch (error) {
      sendError(res, error, 'acknowledge');
    }
  }

  /** Per-channel delivery state for one alert, for the UI. */
  async status(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = requireUserId(req);
      const eventId = parseEventId(req.params.eventId);

      const rows = await deliveryService.statusForEvent(eventId, userId);
      if (rows.length === 0) {
        // Either the alert does not exist or it is not this user's.
        throw new RoutingError('ALERT_NOT_FOUND', 'Alert not found.', 404, false);
      }

      res.status(200).json({
        success: true,
        data: {
          eventId,
          channels: rows.map((r) => ({
            channel: r.channel,
            state: r.state,
            attempts: r.attempts,
            errorCode: r.errorCode,
            updatedAt: r.updatedAt,
            // Honest labelling: 'accepted' is provider acceptance, NOT receipt.
            isConfirmedReceipt: r.state === 'confirmed',
          })),
        },
      });
    } catch (error) {
      sendError(res, error, 'status');
    }
  }

  /** Alerts still awaiting acknowledgement, so an offline client can catch up. */
  async pending(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = requireUserId(req);
      const rows = await deliveryService.pendingInAppForUser(userId);
      res.status(200).json({
        success: true,
        data: { count: rows.length, alerts: rows },
      });
    } catch (error) {
      sendError(res, error, 'pending');
    }
  }
}

export const deliveryController = new DeliveryController();
