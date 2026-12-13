import { Response } from 'express';
import { AuthRequest } from '../../types/index.js';
import { tripService } from '../services/tripService.js';
import { CreateTripRequestSchema, UpdateTripRequestSchema } from '@weatheriq/shared';
import { RoutingError } from '../services/osrmService.js';

export class TripController {
  /**
   * Blueprint §8.4 E3: POST /api/trips
   */
  async createTrip(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
        });
        return;
      }

      const idempotencyKey = (req.headers['idempotency-key'] as string) || undefined;

      // Handle both Blueprint format ({ planId, routeId, title }) and legacy ({ tripData, originName... })
      let parseResult = CreateTripRequestSchema.safeParse(req.body);
      if (!parseResult.success) {
        // Fallback for legacy format if planId provided
        if (req.body.planId && req.body.routeId) {
          parseResult = {
            success: true,
            data: {
              planId: req.body.planId,
              routeId: req.body.routeId,
              title: req.body.title || 'Trip',
            },
          } as any;
        } else {
          res.status(400).json({
            success: false,
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Invalid trip creation request. planId, routeId, and title are required.',
              details: parseResult.error.format(),
            },
          });
          return;
        }
      }

      const tripInput: { planId: string; routeId: string; title: string } = parseResult.data || {
        planId: String(req.body.planId),
        routeId: String(req.body.routeId),
        title: String(req.body.title || 'Trip'),
      };

      const { tripId, trip } = await tripService.createTripFromSnapshot(
        userId,
        tripInput,
        idempotencyKey
      );

      res.status(201).json({
        success: true,
        data: { tripId, trip },
        message: 'Trip created successfully from plan snapshot',
      });
    } catch (error: any) {
      if (error instanceof RoutingError) {
        res.status(error.statusCode).json({
          success: false,
          error: { code: error.code, message: error.message },
        });
        return;
      }

      console.error('TripController createTrip error:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: error.message },
      });
    }
  }

  /**
   * Blueprint §8.4 E4: GET /api/trips
   */
  async listTrips(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
        });
        return;
      }

      const status = req.query.status as any;
      const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 20;
      const cursor = req.query.cursor ? parseInt(req.query.cursor as string, 10) : undefined;

      const result = await tripService.listUserTrips(userId, status, limit, cursor);

      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error: any) {
      console.error('TripController listTrips error:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: error.message },
      });
    }
  }

  /**
   * Blueprint §8.4 E5: GET /api/trips/:id
   */
  async getTrip(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
        });
        return;
      }

      const tripId = parseInt(req.params.id, 10);
      if (isNaN(tripId)) {
        res.status(400).json({
          success: false,
          error: { code: 'INVALID_ID', message: 'Trip ID must be an integer' },
        });
        return;
      }

      const details = await tripService.getTripDetails(tripId, userId);

      res.status(200).json({
        success: true,
        data: details,
      });
    } catch (error: any) {
      if (error instanceof RoutingError) {
        res.status(error.statusCode).json({
          success: false,
          error: { code: error.code, message: error.message },
        });
        return;
      }

      console.error('TripController getTrip error:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: error.message },
      });
    }
  }

  /**
   * Blueprint §8.4 E6: PATCH /api/trips/:id
   */
  async updateTrip(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
        });
        return;
      }

      const tripId = parseInt(req.params.id, 10);
      if (isNaN(tripId)) {
        res.status(400).json({
          success: false,
          error: { code: 'INVALID_ID', message: 'Trip ID must be an integer' },
        });
        return;
      }

      const parseResult = UpdateTripRequestSchema.safeParse(req.body);
      if (!parseResult.success) {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Invalid title update',
            details: parseResult.error.format(),
          },
        });
        return;
      }

      const updated = await tripService.updateTrip(tripId, userId, parseResult.data);

      res.status(200).json({
        success: true,
        data: updated,
        message: 'Trip renamed successfully',
      });
    } catch (error: any) {
      if (error instanceof RoutingError) {
        res.status(error.statusCode).json({
          success: false,
          error: { code: error.code, message: error.message },
        });
        return;
      }

      console.error('TripController updateTrip error:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: error.message },
      });
    }
  }

  /**
   * Blueprint §8.4 E7: DELETE /api/trips/:id
   */
  async deleteTrip(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
        });
        return;
      }

      const tripId = parseInt(req.params.id, 10);
      if (isNaN(tripId)) {
        res.status(400).json({
          success: false,
          error: { code: 'INVALID_ID', message: 'Trip ID must be an integer' },
        });
        return;
      }

      await tripService.deleteTrip(tripId, userId);

      res.status(204).send();
    } catch (error: any) {
      if (error instanceof RoutingError) {
        res.status(error.statusCode).json({
          success: false,
          error: { code: error.code, message: error.message },
        });
        return;
      }

      console.error('TripController deleteTrip error:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: error.message },
      });
    }
  }

  /**
   * Blueprint §8.4 E8: POST /api/trips/:id/reassess
   */
  async reassessTrip(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
        });
        return;
      }

      const tripId = parseInt(req.params.id, 10);
      if (isNaN(tripId)) {
        res.status(400).json({
          success: false,
          error: { code: 'INVALID_ID', message: 'Trip ID must be an integer' },
        });
        return;
      }

      const result = await tripService.reassessTrip(tripId, userId);

      res.status(200).json({
        success: true,
        data: result,
        message: 'Trip forecasts reassessed successfully',
      });
    } catch (error: any) {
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

      console.error('TripController reassessTrip error:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: error.message },
      });
    }
  }

  /**
   * Task A4: DELETE /api/me/data
   */
  async deleteUserData(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
        });
        return;
      }

      const result = await tripService.deleteAllUserData(userId);

      res.status(200).json({
        success: true,
        data: result,
        message: 'All user trip data and history wiped successfully',
      });
    } catch (error: any) {
      console.error('TripController deleteUserData error:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: error.message },
      });
    }
  }
}

export const tripController = new TripController();
