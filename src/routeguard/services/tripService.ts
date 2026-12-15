import { db } from '../../config/database.js';
import {
  routeguardTrips,
  routeguardTripCheckpoints,
  routeguardTripRiskAssessments,
  RouteguardTrip,
  RouteguardTripCheckpoint,
  RouteguardTripRiskAssessment,
} from '../models/routeguard.js';
import { eq, and, desc, sql } from 'drizzle-orm';
import { cache } from '../../config/redis.js';
import { corridorWeatherService } from './corridorWeatherService.js';
import { computeWRRIv2, aggregateRouteRiskV2 } from './wrriEngine.js';
import { RoutingError } from './osrmService.js';
import { CreateTripRequest, UpdateTripRequest, TripSummary } from '@weatheriq/shared';

export interface ReassessResult {
  trip: RouteguardTrip;
  checkpoints: RouteguardTripCheckpoint[];
  latestAssessment: RouteguardTripRiskAssessment;
  assessmentHistory: RouteguardTripRiskAssessment[];
  dataAgeSeconds: number;
}

export class TripService {
  /**
   * Ownership verification helper per Blueprint §21 D-09 & TC-16.
   * If trip does not exist OR user_id does not match, strictly throws 404 (never 403).
   */
  async getTripWithOwnershipCheck(tripId: number, userId: number): Promise<RouteguardTrip> {
    const [trip] = await db
      .select()
      .from(routeguardTrips)
      .where(and(eq(routeguardTrips.id, tripId), eq(routeguardTrips.userId, userId)))
      .limit(1);

    if (!trip) {
      throw new RoutingError(
        'TRIP_NOT_FOUND',
        `Trip with ID ${tripId} not found`,
        404,
        false
      );
    }
    return trip;
  }

  /**
   * Blueprint §8.4 E3: POST /api/trips
   * Creates a trip from a server-held Redis plan snapshot in ONE atomic transaction.
   * TC-30: Enforces that clients cannot submit arbitrary geometries, scores, or ETAs.
   */
  async createTripFromSnapshot(
    userId: number,
    req: CreateTripRequest,
    idempotencyKey?: string
  ): Promise<{ tripId: number; trip: RouteguardTrip }> {
    const normalizedIdemKey = idempotencyKey?.trim() ? idempotencyKey.trim().slice(0, 128) : undefined;
    const idemKey = normalizedIdemKey ? `idem:${userId}:${normalizedIdemKey}` : null;
    const lockKey = normalizedIdemKey ? `lock:idem:${userId}:${normalizedIdemKey}` : null;

    // 1. Check idempotency if key provided (Redis first, then authoritative DB unique index)
    if (idemKey && normalizedIdemKey) {
      const existingTripId = await cache.get<string | number>(idemKey);
      if (existingTripId) {
        const idNum = typeof existingTripId === 'number' ? existingTripId : parseInt(String(existingTripId), 10);
        try {
          const trip = await this.getTripWithOwnershipCheck(idNum, userId);
          return { tripId: trip.id, trip };
        } catch {
          await cache.del(idemKey);
        }
      }

      const [existingDbTrip] = await db
        .select()
        .from(routeguardTrips)
        .where(
          and(
            eq(routeguardTrips.userId, userId),
            eq(routeguardTrips.idempotencyKey, normalizedIdemKey)
          )
        )
        .limit(1);
      if (existingDbTrip) {
        await cache.set(idemKey, existingDbTrip.id.toString(), 86400);
        return { tripId: existingDbTrip.id, trip: existingDbTrip };
      }
    }

    // 2. Fetch server-held plan snapshot from Redis
    const planKey = `plan:${req.planId}`;
    const rawSnapshot = await cache.get(planKey);
    if (!rawSnapshot) {
      throw new RoutingError(
        'PLAN_EXPIRED',
        `The requested route plan snapshot has expired or does not exist. Please preview routes again.`,
        404,
        false
      );
    }

    const snapshot = typeof rawSnapshot === 'string' ? JSON.parse(rawSnapshot) : rawSnapshot;

    // Verify user binding if snapshot includes userId
    if (snapshot.userId && snapshot.userId !== userId && snapshot.userId !== 'anonymous') {
      throw new RoutingError(
        'TRIP_NOT_FOUND',
        `Plan snapshot does not belong to the authenticated user.`,
        404,
        false
      );
    }

    // 3. Find selected route
    const selectedRoute = snapshot.routes?.find((r: any) => r.id === req.routeId) || snapshot.routes?.[0];
    if (!selectedRoute) {
      throw new RoutingError(
        'ROUTE_NOT_FOUND',
        `Route option ${req.routeId} not found in plan snapshot.`,
        404,
        false
      );
    }

    // Read canonical snapshot.query.* (produced by routeguardService) with fallback for legacy/test fixtures
    const queryOrigin = snapshot.query?.origin || snapshot.origin;
    const queryDest = snapshot.query?.destination || snapshot.destination;
    const queryDepTime = snapshot.query?.departureTime || snapshot.departureTime;

    const originName = queryOrigin?.name || 'Origin';
    const destinationName = queryDest?.name || 'Destination';
    const originCoords = selectedRoute.geometry?.[0] || [queryOrigin?.lat ?? 0, queryOrigin?.lon ?? 0];
    const destCoords = selectedRoute.geometry?.[selectedRoute.geometry.length - 1] || [queryDest?.lat ?? 0, queryDest?.lon ?? 0];

    const assessedAt = new Date();

    let acquiredLock = false;
    if (lockKey && typeof (cache as any).setIfNotExists === 'function') {
      acquiredLock = await (cache as any).setIfNotExists(lockKey, 'pending', 15);
    }

    let tripId: number;
    try {
      // 4-6. ONE atomic transaction covering every database write that
      // constitutes the trip. Unique (user_id, idempotency_key) prevents duplicates
      // under concurrent double-click race conditions even if Redis misses.
      tripId = await db.transaction(async (tx) => {
        const [insertResult] = await tx.insert(routeguardTrips).values({
          userId,
          title: req.title,
          originName,
          originLat: Number(originCoords[0]).toFixed(6),
          originLon: Number(originCoords[1]).toFixed(6),
          destinationName,
          destinationLat: Number(destCoords[0]).toFixed(6),
          destinationLon: Number(destCoords[1]).toFixed(6),
          departureTime: new Date(queryDepTime || Date.now()),
          selectedRouteId: selectedRoute.id,
          idempotencyKey: normalizedIdemKey ?? null,
          routeSummary: selectedRoute.summary || `${originName} to ${destinationName}`,
          vehicleType: 'car',
          totalDistanceKm: Number(selectedRoute.totalDistanceKm).toFixed(2),
          totalDurationMin: Math.round(selectedRoute.totalDurationMinutes),
          routeGeometryGeojson: { type: 'LineString', coordinates: selectedRoute.geometry },
          providerRouting: 'osrm',
          status: 'planned',
          contractVersion: '1.0.0',
        });

        const newTripId = Number(insertResult.insertId);

        // 5. Insert checkpoints
        if (selectedRoute.checkpoints && selectedRoute.checkpoints.length > 0) {
          await tx.insert(routeguardTripCheckpoints).values(
            selectedRoute.checkpoints.map((cp: any, idx: number) => ({
              tripId: newTripId,
              sequenceOrder: idx,
              lat: Number(cp.coordinate?.lat ?? cp.lat).toFixed(6),
              lon: Number(cp.coordinate?.lon ?? cp.lon).toFixed(6),
              name: cp.name || cp.coordinate?.name || `Checkpoint #${idx}`,
              segmentDistanceKm: Number(cp.segmentDistanceKm ?? 0).toFixed(2),
              distanceFromStartKm: Number(cp.distanceFromStartKm ?? 0).toFixed(2),
              estimatedArrivalTime: new Date(cp.estimatedArrivalTime || cp.estimatedArrival),
              etaSource: cp.etaMethod || 'step_duration',
              weatherSnapshotJson: cp.weather || null,
              wrriScore: cp.risk?.score !== null && cp.risk?.score !== undefined ? Number(cp.risk.score).toFixed(4) : null,
              riskTier: cp.risk?.tier || 'UNAVAILABLE',
              riskStatus: cp.risk?.status || 'ok',
            }))
          );
        }

        // 6. Insert initial risk assessment
        await tx.insert(routeguardTripRiskAssessments).values({
          tripId: newTripId,
          assessmentKind: 'plan',
          routeId: selectedRoute.id,
          compositeWrri: selectedRoute.overallRiskScore !== null && selectedRoute.overallRiskScore !== undefined
            ? Number(selectedRoute.overallRiskScore).toFixed(4)
            : null,
          maxRiskTier: selectedRoute.overallRiskTier || 'UNAVAILABLE',
          riskStatus: selectedRoute.weatherStatus || 'ok',
          coverageDistancePct: Number((selectedRoute.weatherCoverage ?? 1.0) * 100).toFixed(2),
          primaryHazard: selectedRoute.exposure?.primaryHazard || null,
          rankingScore: selectedRoute.ranking?.compositeScore !== null && selectedRoute.ranking?.compositeScore !== undefined
            ? Number(selectedRoute.ranking.compositeScore).toFixed(4)
            : null,
          weightsJson: { duration: 0.40, distance: 0.15, weatherRisk: 0.35, uncertainty: 0.10 },
          modelVersion: 'wrri-v2',
          explanationJson: { summary: selectedRoute.summary, reasonCode: selectedRoute.ranking?.reasonCode },
          forecastFetchedAt: assessedAt,
          assessedAt,
        });

        return newTripId;
      });
    } catch (err: any) {
      const errCode = err?.code || err?.cause?.code;
      if (errCode === 'ER_DUP_ENTRY' && normalizedIdemKey) {
        const [winnerTrip] = await db
          .select()
          .from(routeguardTrips)
          .where(
            and(
              eq(routeguardTrips.userId, userId),
              eq(routeguardTrips.idempotencyKey, normalizedIdemKey)
            )
          )
          .limit(1);
        if (winnerTrip) {
          if (idemKey) {
            await cache.set(idemKey, winnerTrip.id.toString(), 86400);
          }
          return { tripId: winnerTrip.id, trip: winnerTrip };
        }
      }
      throw err;
    } finally {
      if (lockKey && acquiredLock) {
        await cache.del(lockKey);
      }
    }

    // 7. Store idempotency key if provided (TTL 24 hours).
    // Outside the transaction: external side effect, not part of the DB unit.
    if (idemKey) {
      await cache.set(idemKey, tripId.toString(), 86400);
    }

    const createdTrip = await this.getTripWithOwnershipCheck(tripId, userId);
    return { tripId, trip: createdTrip };
  }

  /**
   * Blueprint §8.4 E4: GET /api/trips
   * List trips for authenticated user with status filtering and pagination.
   */
  async listUserTrips(
    userId: number,
    status?: 'planned' | 'active' | 'completed' | 'cancelled',
    limit: number = 20,
    cursor?: number
  ): Promise<{ items: TripSummary[]; nextCursor: number | null }> {
    let query = db
      .select()
      .from(routeguardTrips)
      .where(
        status
          ? and(eq(routeguardTrips.userId, userId), eq(routeguardTrips.status, status))
          : eq(routeguardTrips.userId, userId)
      )
      .orderBy(desc(routeguardTrips.id))
      .limit(limit + 1);

    const rows = await query;
    const hasNext = rows.length > limit;
    const resultRows = hasNext ? rows.slice(0, limit) : rows;

    const items: TripSummary[] = await Promise.all(
      resultRows.map(async (trip) => {
        // Fetch latest assessment for summary
        const [latestAssessment] = await db
          .select()
          .from(routeguardTripRiskAssessments)
          .where(eq(routeguardTripRiskAssessments.tripId, trip.id))
          .orderBy(desc(routeguardTripRiskAssessments.assessedAt))
          .limit(1);

        const assessedAtDate = latestAssessment?.assessedAt || trip.updatedAt;
        const dataAgeSeconds = Math.max(0, Math.floor((Date.now() - assessedAtDate.getTime()) / 1000));

        return {
          id: trip.id,
          userId: trip.userId,
          title: trip.title,
          originName: trip.originName,
          destinationName: trip.destinationName,
          departureTime: trip.departureTime.toISOString(),
          status: trip.status as any,
          totalDistanceKm: Number(trip.totalDistanceKm),
          totalDurationMinutes: trip.totalDurationMin,
          overallRiskTier: latestAssessment?.maxRiskTier || 'UNAVAILABLE',
          overallRiskScore: latestAssessment?.compositeWrri ? Number(latestAssessment.compositeWrri) : null,
          dataAgeSeconds,
          lastAssessedAt: assessedAtDate.toISOString(),
          createdAt: trip.createdAt.toISOString(),
          updatedAt: trip.updatedAt.toISOString(),
        };
      })
    );

    const nextCursor = hasNext ? resultRows[resultRows.length - 1].id : null;
    return { items, nextCursor };
  }

  /**
   * Blueprint §8.4 E5: GET /api/trips/:id
   */
  async getTripDetails(tripId: number, userId: number): Promise<any> {
    const trip = await this.getTripWithOwnershipCheck(tripId, userId);

    const checkpoints = await db
      .select()
      .from(routeguardTripCheckpoints)
      .where(eq(routeguardTripCheckpoints.tripId, tripId))
      .orderBy(routeguardTripCheckpoints.sequenceOrder);

    const assessments = await db
      .select()
      .from(routeguardTripRiskAssessments)
      .where(eq(routeguardTripRiskAssessments.tripId, tripId))
      .orderBy(desc(routeguardTripRiskAssessments.assessedAt))
      .limit(20);

    const latestAssessment = assessments[0] || null;
    const lastAssessedAt = latestAssessment?.assessedAt || trip.updatedAt;
    const dataAgeSeconds = Math.max(0, Math.floor((Date.now() - lastAssessedAt.getTime()) / 1000));

    return {
      trip,
      checkpoints,
      latestAssessment,
      assessmentHistory: assessments,
      dataAgeSeconds,
      isStale: dataAgeSeconds > 3600, // > 1 hr
    };
  }

  /**
   * Blueprint §8.4 E6: PATCH /api/trips/:id
   */
  async updateTrip(tripId: number, userId: number, req: UpdateTripRequest): Promise<RouteguardTrip> {
    await this.getTripWithOwnershipCheck(tripId, userId);

    await db
      .update(routeguardTrips)
      .set({
        title: req.title,
        updatedAt: new Date(),
      })
      .where(and(eq(routeguardTrips.id, tripId), eq(routeguardTrips.userId, userId)));

    return this.getTripWithOwnershipCheck(tripId, userId);
  }

  /**
   * Blueprint §8.4 E7: DELETE /api/trips/:id
   * Cascade deletes database rows, clears Redis progress keys, and returns clean state.
   */
  async deleteTrip(tripId: number, userId: number): Promise<void> {
    await this.getTripWithOwnershipCheck(tripId, userId);

    // Delete database row (cascades checkpoints, assessments, events, deliveries, monitor_state)
    await db
      .delete(routeguardTrips)
      .where(and(eq(routeguardTrips.id, tripId), eq(routeguardTrips.userId, userId)));

    // Clean up Redis keys
    await cache.del(`trip:${tripId}:progress`);
    await cache.del(`trip:${tripId}:reassess_cooldown`);
  }

  /**
   * Blueprint §8.4 E8: POST /api/trips/:id/reassess
   * Re-evaluates forecasts for upcoming checkpoints, re-runs WRRI-v2, and appends assessment.
   * Rate limited: 1 per 2 minutes per trip.
   */
  async reassessTrip(tripId: number, userId: number): Promise<ReassessResult> {
    const trip = await this.getTripWithOwnershipCheck(tripId, userId);

    // 1. Rate-limit guard: 1 per 2 minutes (120 seconds)
    const cooldownKey = `trip:${tripId}:reassess_cooldown`;
    const cooldown = await cache.get(cooldownKey);
    if (cooldown) {
      const ttl = await cache.ttl(cooldownKey);
      throw new RoutingError(
        'REASSESS_RATE_LIMITED',
        `Reassessment rate limit reached. Please wait ${ttl > 0 ? ttl : 60} seconds before refreshing again.`,
        429,
        true,
        ttl > 0 ? ttl : 60
      );
    }

    // Set 2 min cooldown
    await cache.set(cooldownKey, '1', 120);

    // 2. Fetch checkpoints
    const checkpoints = await db
      .select()
      .from(routeguardTripCheckpoints)
      .where(eq(routeguardTripCheckpoints.tripId, tripId))
      .orderBy(routeguardTripCheckpoints.sequenceOrder);

    // 3. Re-evaluate checkpoints via corridorWeatherService
    const candidateCheckpoints: any[] = checkpoints.map((cp) => ({
      index: cp.sequenceOrder,
      name: cp.name,
      lat: Number(cp.lat),
      lon: Number(cp.lon),
      distanceFromStartKm: Number(cp.distanceFromStartKm),
      segmentDistanceKm: Number(cp.segmentDistanceKm),
      estimatedArrivalTime: cp.estimatedArrivalTime.toISOString(),
      etaMethod: cp.etaSource,
    }));

    const enrichedResult = await corridorWeatherService.enrichCheckpointsWithWeather(
      candidateCheckpoints,
      trip.departureTime.toISOString()
    );

    // Update checkpoints in database
    for (const ec of enrichedResult.enrichedCheckpoints) {
      const match = checkpoints.find((c) => c.sequenceOrder === ec.index);
      if (match) {
        await db
          .update(routeguardTripCheckpoints)
          .set({
            weatherSnapshotJson: ec.weather || null,
            wrriScore: ec.risk?.score !== null && ec.risk?.score !== undefined ? Number(ec.risk.score).toFixed(4) : null,
            riskTier: ec.risk?.tier || 'UNAVAILABLE',
            riskStatus: ec.risk?.status || 'ok',
          })
          .where(eq(routeguardTripCheckpoints.id, match.id));
      }
    }

    // 4. Re-aggregate overall route risk
    const aggResult = aggregateRouteRiskV2(
      enrichedResult.enrichedCheckpoints.map((cp) => ({
        distanceFromStartKm: cp.distanceFromStartKm,
        durationFromStartSeconds: 0,
        riskResult: cp.risk,
      })),
      Number(trip.totalDistanceKm),
      trip.totalDurationMin * 60
    );

    const assessedAt = new Date();

    // 5. Insert new reassessment row
    await db.insert(routeguardTripRiskAssessments).values({
      tripId,
      assessmentKind: 'reassess',
      compositeWrri: aggResult.routeScore !== null ? Number(aggResult.routeScore).toFixed(4) : null,
      maxRiskTier: aggResult.overallRiskTier,
      riskStatus: aggResult.status,
      coverageDistancePct: Number(aggResult.coverageRatio * 100).toFixed(2),
      primaryHazard: null,
      rankingScore: null,
      weightsJson: { avgWeight: 0.70, maxWeight: 0.30 },
      modelVersion: 'wrri-v2',
      explanationJson: { reassessedAt: assessedAt.toISOString() },
      forecastFetchedAt: assessedAt,
      assessedAt,
    });

    // 6. Enforce retention: keep latest 20 assessments per trip
    await db.execute(sql`
      DELETE FROM routeguard_trip_risk_assessments
      WHERE trip_id = ${tripId}
        AND id NOT IN (
          SELECT id FROM (
            SELECT id FROM routeguard_trip_risk_assessments
            WHERE trip_id = ${tripId}
            ORDER BY assessed_at DESC
            LIMIT 20
          ) as latest_assessments
        )
    `);

    return this.getTripDetails(tripId, userId);
  }

  /**
   * Blueprint §9.3 & §6 / Task A4: DELETE /api/me/data
   * Deletes all trip data, checkpoints, assessments, events, and Redis keys for a user.
   */
  async deleteAllUserData(userId: number): Promise<{ deletedTripsCount: number }> {
    const userTrips = await db
      .select({ id: routeguardTrips.id })
      .from(routeguardTrips)
      .where(eq(routeguardTrips.userId, userId));

    for (const t of userTrips) {
      await cache.del(`trip:${t.id}:progress`);
      await cache.del(`trip:${t.id}:reassess_cooldown`);
    }

    const deleteResult = await db
      .delete(routeguardTrips)
      .where(eq(routeguardTrips.userId, userId));

    const count = (deleteResult as any)?.[0]?.affectedRows ?? userTrips.length;
    return { deletedTripsCount: count };
  }
}

export const tripService = new TripService();
