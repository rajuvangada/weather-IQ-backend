import { osrmService, RoutingError } from './osrmService.js';
import { sampleRouteCheckpoints } from './checkpointSampler.js';
import { RoutePlanRequest, RoutePlanResponse, CandidateRoute } from './types.js';
import { db } from '../../config/database.js';
import { routeguardTrips, routeguardCheckpoints } from '../models/routeguard.js';
import { eq } from 'drizzle-orm';
import { cache } from '../../config/redis.js';
import { corridorWeatherService } from './corridorWeatherService.js';
import { aggregateRouteRiskV2 } from './wrriEngine.js';
import { rankCandidateRoutes } from './routeRanker.js';
import { WRRI_V2_PARAMETERS } from '@weatheriq/shared';
import crypto from 'crypto';

export class RouteguardService {
  /**
   * Complete RouteGuard AI journey planning pipeline.
   * Phase 2: Real routes, step-duration interpolated checkpoints, arrival-time forecasts,
   * pure WRRI-v2 risk scoring, telescoping route aggregation, and multi-objective ranking.
   */
  async planJourney(request: RoutePlanRequest): Promise<RoutePlanResponse> {
    const { origin, destination } = request;
    const waypoints = Array.isArray(request.waypoints) ? request.waypoints : [];
    const departureDate = request.departureTime ? new Date(request.departureTime) : new Date();
    const departureIso = departureDate.toISOString();
    const now = Date.now();
    const depMs = departureDate.getTime();

    // 1. Enforce departure window (D-24/D-13: now - 15m to now + 120h)
    const minDep = now - 15 * 60 * 1000;
    const maxDep = now + 120 * 3600 * 1000;
    if (depMs < minDep || depMs > maxDep) {
      throw new RoutingError(
        'OUT_OF_WINDOW',
        `Departure time ${departureIso} is outside allowable forecast window (now - 15m to now + 120h) for providers openweathermap/weatherapi`,
        400,
        false
      );
    }

    // Cache key per Blueprint §7.4: coordinates rounded to 4 d.p., departure rounded to 15m
    const oLat = origin.lat.toFixed(4);
    const oLon = origin.lon.toFixed(4);
    const dLat = destination.lat.toFixed(4);
    const dLon = destination.lon.toFixed(4);
    const wpSegment =
      waypoints.length > 0
        ? waypoints.map((w) => `${w.lat.toFixed(4)},${w.lon.toFixed(4)}`).join('|')
        : 'none';
    const depTimeRounded = Math.floor(departureDate.getTime() / (15 * 60 * 1000));
    const cacheKey = `route:plan:${oLat}:${oLon}:${dLat}:${dLon}:${wpSegment}:${depTimeRounded}`;

    try {
      const cached = await cache.get<RoutePlanResponse>(cacheKey);
      if (cached) {
        return cached;
      }
    } catch (e) {
      // cache miss or read error, proceed to fetch
    }

    // 2. Retrieve candidate driving routes from OSRM
    const osrmRoutes = await osrmService.getDrivingRoutes(origin, destination, true, waypoints);

    // 3. Sample checkpoints and enrich each route with arrival-time weather and risk
    const candidateRoutes: any[] = await Promise.all(
      osrmRoutes.map(async (r, idx) => {
        const totalDistanceKm = Math.round((r.distanceMeters / 1000) * 10) / 10;
        const totalDurationMinutes = Math.round(r.durationSeconds / 60);
        const estimatedArrivalTime = new Date(
          departureDate.getTime() + r.durationSeconds * 1000
        ).toISOString();

        // Sample checkpoints along polyline using OSRM step durations
        const sampledCheckpoints = sampleRouteCheckpoints(
          r.geometry,
          r.durationSeconds,
          departureDate,
          10, // 10 km default spacing clamped [4, 20]
          origin.name || 'Origin',
          destination.name || 'Destination',
          r.steps
        );

        // Enrich checkpoints with ETA-aligned weather
        const weatherResult = await corridorWeatherService.enrichCheckpointsWithWeather(
          sampledCheckpoints,
          departureIso
        );

        // Aggregate route-level risk using telescoping weights and WRRI-v2
        const riskAggregation = aggregateRouteRiskV2(
          weatherResult.enrichedCheckpoints,
          totalDistanceKm,
          totalDurationMinutes
        );

        // Calculate lead hours of destination checkpoint
        const lastCp = weatherResult.enrichedCheckpoints[weatherResult.enrichedCheckpoints.length - 1];
        const lastEtaMs = lastCp?.estimatedArrivalTime
          ? new Date(lastCp.estimatedArrivalTime).getTime()
          : departureDate.getTime() + r.durationSeconds * 1000;
        const leadHours = Math.max(0, (lastEtaMs - now) / (1000 * 3600));

        // Map checkpoints with legacy fields for backward compatibility
        const checkpointsWithLegacy = weatherResult.enrichedCheckpoints.map((cp) => ({
          ...cp,
          lat: cp.coordinate?.lat ?? cp.lat,
          lon: cp.coordinate?.lon ?? cp.lon,
          riskLevel: cp.risk?.tier ?? 'UNAVAILABLE',
          riskScore: cp.risk?.score ?? null,
          riskColor: cp.risk?.color ?? '#94A3B8',
          estimatedArrival: cp.estimatedArrivalTime || cp.estimatedArrival,
        }));

        const isPrimary = idx === 0;

        return {
          id: `route-${idx + 1}`,
          name: isPrimary ? `Primary: ${r.summary}` : `Alternative ${idx}: ${r.summary}`,
          summary: r.summary,
          isRecommended: false,
          totalDistanceKm,
          totalDurationMinutes,
          departureTime: departureIso,
          estimatedArrivalTime,
          overallRiskTier: riskAggregation.overallRiskTier,
          overallRiskScore: riskAggregation.routeScore,
          overallRiskColor: riskAggregation.overallRiskColor,
          overallRiskLevel: riskAggregation.overallRiskTier,
          // Distinct metrics, not the blended route score twice.
          //
          // Both used to be assigned `riskAggregation.routeScore`, so the
          // "maximum" was really the 0.7*average + 0.3*max blend. The UI
          // prefers maxRiskScore when choosing what to display
          // (RouteComparisonCard), so a route containing one severe segment
          // showed a score below that segment's actual risk. A route is only as
          // safe as its worst assessed point, and that is what this field must
          // report.
          averageRiskScore: riskAggregation.averageScore,
          maxRiskScore: riskAggregation.maxScore,
          compositeScore: totalDurationMinutes,
          weatherCoverage: riskAggregation.coverageRatio,
          weatherStatus: riskAggregation.status,
          exposure: {
            kmHighOrWorse: Math.round(riskAggregation.kmHighOrWorse * 10) / 10,
            minutesHighOrWorse: Math.round(riskAggregation.minutesHighOrWorse * 10) / 10,
          },
          isStale: weatherResult.isStale,
          leadHours,
          geometry: r.geometry,
          checkpoints: checkpointsWithLegacy,
        };
      })
    );

    // 4. Rank candidate routes with multi-objective criteria
    const rankingResult = rankCandidateRoutes(candidateRoutes);

    let planId: string | null = crypto.randomUUID();
    const warnings: string[] = [...rankingResult.warnings];

    if (rankingResult.routes.some((r) => r.ranking?.isStale)) {
      warnings.push('One or more routes include cached forecast data older than 15 minutes.');
    }

    const response: RoutePlanResponse = {
      success: true,
      planId,
      query: {
        origin,
        destination,
        departureTime: departureIso,
      },
      routes: rankingResult.routes as any,
      recommendedRouteId: rankingResult.recommendedRouteId,
      summary: rankingResult.summary,
      rankingStatus: rankingResult.rankingStatus,
      rankingReasonCode: rankingResult.rankingReasonCode,
      warnings,
      forecastHorizonHours: 120,
      providers: {
        routing: 'osrm',
        weather: ['openweathermap', 'weatherapi'],
        forecastHorizonHours: 120,
      },
    };

    // 5. Store snapshot in Redis under plan:{planId} (TTL 30 min) per Blueprint §8.3
    // Guard against exceeding Upstash Redis 10 MB request cap.
    const MAX_REDIS_PAYLOAD_BYTES = 4 * 1024 * 1024;
    const responseBytes = Buffer.byteLength(JSON.stringify(response), 'utf8');
    if (responseBytes <= MAX_REDIS_PAYLOAD_BYTES) {
      try {
        if (planId) {
          await cache.set(
            `plan:${planId}`,
            response,
            WRRI_V2_PARAMETERS.planTtlMinutes * 60
          );
        }
      } catch (e) {
        response.planId = null;
        response.warnings.push('Failed to store plan snapshot in Redis cache.');
      }

      // 6. Cache valid route plan response in Redis for 10 minutes (600s)
      try {
        await cache.set(cacheKey, response, 600);
      } catch (e) {
        // non-blocking cache write failure
      }
    } else {
      response.planId = null;
      response.warnings.push('Route plan response exceeded cache size safety threshold.');
    }

    return response;
  }

  /**
   * Saves a planned trip to the database for an authenticated user.
   */
  async saveTrip(
    userId: number,
    tripData: CandidateRoute,
    originName: string,
    destinationName: string
  ): Promise<number> {
    const [originLat, originLon] = tripData.geometry[0] || [0, 0];
    const [destLat, destLon] = tripData.geometry[tripData.geometry.length - 1] || [0, 0];

    const [insertResult] = await db.insert(routeguardTrips).values({
      userId,
      title: `${originName} to ${destinationName}`,
      originName,
      originLat: Number(originLat).toFixed(6),
      originLon: Number(originLon).toFixed(6),
      destinationName,
      destinationLat: Number(destLat).toFixed(6),
      destinationLon: Number(destLon).toFixed(6),
      departureTime: new Date(tripData.departureTime),
      status: 'planned',
      selectedRouteId: tripData.id,
      routeSummary: tripData.summary,
      totalDistanceKm: Number(tripData.totalDistanceKm).toFixed(2),
      totalDurationMin: Math.round(tripData.totalDurationMinutes),
      routeGeometryGeojson: { type: 'LineString', coordinates: tripData.geometry },
      providerRouting: 'osrm',
    });

    const tripId = Number(insertResult.insertId);

    // Insert checkpoints
    if (tripData.checkpoints?.length > 0) {
      await db.insert(routeguardCheckpoints).values(
        tripData.checkpoints.map((cp: any, idx: number) => ({
          tripId,
          sequenceOrder: idx,
          lat: Number(cp.coordinate?.lat ?? cp.lat).toFixed(6),
          lon: Number(cp.coordinate?.lon ?? cp.lon).toFixed(6),
          name: cp.name || cp.coordinate?.name || `Checkpoint #${idx}`,
          segmentDistanceKm: Number(cp.segmentDistanceKm ?? 0).toFixed(2),
          distanceFromStartKm: Number(cp.distanceFromStartKm ?? 0).toFixed(2),
          estimatedArrivalTime: new Date(cp.estimatedArrivalTime || cp.estimatedArrival),
          etaSource: cp.etaMethod || 'step_duration',
          weatherSnapshotJson: cp.weather || null,
          wrriScore: cp.risk?.score !== null && cp.risk?.score !== undefined 
            ? Number(cp.risk.score).toFixed(4) 
            : null,
          riskTier: cp.risk?.tier || 'UNAVAILABLE',
          riskStatus: cp.risk?.status || 'ok',
        }))
      );
    }

    return tripId;
  }

  /**
   * Retrieves saved trip by ID.
   */
  async getTripById(tripId: number, userId?: number): Promise<any | null> {
    const [trip] = await db
      .select()
      .from(routeguardTrips)
      .where(eq(routeguardTrips.id, tripId))
      .limit(1);

    if (!trip) return null;
    if (userId && trip.userId !== userId) return null;

    const checkpoints = await db
      .select()
      .from(routeguardCheckpoints)
      .where(eq(routeguardCheckpoints.tripId, tripId));

    return {
      ...trip,
      checkpoints,
    };
  }
}

export const routeguardService = new RouteguardService();
