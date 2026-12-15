import { Request, Response } from 'express';
import { RoutePlanRequestSchema } from '@weatheriq/shared';
import { routeguardService } from '../services/routeguardService.js';
import { geocodingService } from '../services/geocodingService.js';
import { RoutingError } from '../services/osrmService.js';
import { forecastRegistry } from '../services/forecastProvider.js';
import { groundedAiService, parseExplainRouteInput } from '../services/groundedAiService.js';
import { cache } from '../../config/redis.js';
import { successResponse, errorResponse } from '../../utils/helpers.js';
import { AuthRequest } from '../../types/index.js';

export const planRoute = async (req: Request, res: Response): Promise<void> => {
  try {
    const requestedMode = req.body?.travelMode ?? req.body?.mode;
    if (
      requestedMode !== undefined &&
      requestedMode !== null &&
      typeof requestedMode === 'string' &&
      !['car', 'driving', 'bike'].includes(requestedMode.toLowerCase())
    ) {
      res.status(400).json({
        success: false,
        error: {
          code: 'UNSUPPORTED_TRAVEL_MODE',
          message: `Travel mode '${requestedMode}' is not supported by the continuous road corridor router. Supported modes: car, bike.`,
          timestamp: new Date().toISOString(),
        },
      });
      return;
    }

    const parseResult = RoutePlanRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Invalid route plan request parameters',
          details: parseResult.error.format(),
          timestamp: new Date().toISOString(),
        },
      });
      return;
    }

    const result = await routeguardService.planJourney(parseResult.data);
    res.status(200).json(result);
  } catch (error: any) {
    if (error instanceof RoutingError) {
      res.status(error.statusCode).json({
        success: false,
        error: {
          code: error.code,
          message: error.message,
          provider: error.provider,
          retryable: error.retryable,
          retryAfterSeconds: error.retryAfterSeconds,
          timestamp: new Date().toISOString(),
        },
      });
      return;
    }

    console.error('RouteGuard planRoute unhandled error:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: error.message || 'Failed to plan route preview',
        timestamp: new Date().toISOString(),
      },
    });
  }
};

export const geocode = async (req: Request, res: Response): Promise<void> => {
  try {
    const q = req.query.q as string;
    if (!q || !q.trim()) {
      res.status(400).json({
        success: false,
        error: {
          code: 'MISSING_QUERY',
          message: 'Query parameter q is required',
          timestamp: new Date().toISOString(),
        },
      });
      return;
    }

    const results = await geocodingService.searchPlace(q);
    res.status(200).json({
      success: true,
      data: results,
    });
  } catch (error: any) {
    if (error instanceof RoutingError) {
      res.status(error.statusCode).json({
        success: false,
        error: {
          code: error.code,
          message: error.message,
          retryable: error.retryable,
          timestamp: new Date().toISOString(),
        },
      });
      return;
    }
    console.error('Geocode error:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'GEOCODING_ERROR',
        message: error.message || 'Failed to geocode query',
        timestamp: new Date().toISOString(),
      },
    });
  }
};

export const saveTrip = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      errorResponse(res, 'Unauthorized', 401);
      return;
    }

    const { tripData, originName, destinationName } = req.body;
    if (!tripData || !tripData.geometry) {
      errorResponse(res, 'Trip data with route geometry is required', 400);
      return;
    }

    const tripId = await routeguardService.saveTrip(
      userId,
      tripData,
      originName || 'Origin',
      destinationName || 'Destination'
    );

    successResponse(res, { tripId }, 'Trip saved successfully', 201);
  } catch (error: any) {
    console.error('RouteGuard saveTrip error:', error);
    errorResponse(res, error.message || 'Failed to save trip', 500);
  }
};

export const getTrip = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tripId = parseInt(req.params.id);
    if (isNaN(tripId)) {
      errorResponse(res, 'Invalid trip ID', 400);
      return;
    }

    const trip = await routeguardService.getTripById(tripId, req.user?.id);
    if (!trip) {
      errorResponse(res, 'Trip not found', 404);
      return;
    }

    successResponse(res, trip);
  } catch (error: any) {
    console.error('RouteGuard getTrip error:', error);
    errorResponse(res, error.message || 'Failed to retrieve trip', 500);
  }
};

export const getPresets = async (_req: Request, res: Response): Promise<void> => {
  const presets = [
    {
      id: 'vja-vtg',
      title: 'Vijayawada to Visakhapatnam (NH 16)',
      origin: { name: 'Vijayawada, Andhra Pradesh', lat: 16.5062, lon: 80.6480 },
      destination: { name: 'Visakhapatnam, Andhra Pradesh', lat: 17.6868, lon: 83.2185 },
      distanceApprox: '365 km',
    },
    {
      id: 'bom-pnq',
      title: 'Mumbai to Pune (Expressway)',
      origin: { name: 'Mumbai, Maharashtra', lat: 19.0760, lon: 72.8777 },
      destination: { name: 'Pune, Maharashtra', lat: 18.5204, lon: 73.8567 },
      distanceApprox: '150 km',
    },
    {
      id: 'del-agr',
      title: 'Delhi to Agra (Yamuna Expressway)',
      origin: { name: 'New Delhi, Delhi', lat: 28.6139, lon: 77.2090 },
      destination: { name: 'Agra, Uttar Pradesh', lat: 27.1767, lon: 78.0081 },
      distanceApprox: '210 km',
    },
  ];

  successResponse(res, presets);
};

export const getProviderStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const status = forecastRegistry.getStatus();
    res.status(200).json({
      success: true,
      timestamp: new Date().toISOString(),
      providers: status,
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      error: {
        code: 'PROVIDER_STATUS_ERROR',
        message: error.message || 'Failed to retrieve provider status',
        timestamp: new Date().toISOString(),
      },
    });
  }
};

export const explainRoute = async (req: Request, res: Response): Promise<void> => {
  try {
    let payload: unknown = req.body;

    if (req.body?.planId && req.body?.routeId && !req.body?.route) {
      const snapshot = await cache.get<any>(`plan:${String(req.body.planId)}`).catch(() => null);
      const matched = snapshot?.routes?.find((r: any) => r.id === req.body.routeId);
      if (!matched) {
        res.status(404).json({
          success: false,
          error: {
            code: 'PLAN_ROUTE_NOT_FOUND',
            message: 'Route plan snapshot expired or route not found for explanation.',
            timestamp: new Date().toISOString(),
          },
        });
        return;
      }
      payload = {
        travelMode: req.body.travelMode === 'bike' ? 'bike' : 'car',
        alternativeCount: Array.isArray(snapshot.routes) ? snapshot.routes.length : 1,
        route: matched,
        officialAlerts: Array.isArray(req.body.officialAlerts) ? req.body.officialAlerts : [],
        incidents: Array.isArray(req.body.incidents) ? req.body.incidents : [],
      };
    }

    const parsedData = parseExplainRouteInput(payload);
    if (!parsedData) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Invalid route explanation input payload',
          timestamp: new Date().toISOString(),
        },
      });
      return;
    }

    const explanation = await groundedAiService.explainRoute(parsedData);
    res.status(200).json({
      success: true,
      data: explanation,
    });
  } catch (error: any) {
    console.error('RouteGuard explainRoute error:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'EXPLANATION_ERROR',
        message: error.message || 'Failed to generate route explanation',
        timestamp: new Date().toISOString(),
      },
    });
  }
};
