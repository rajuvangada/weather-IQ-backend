/**
 * Phase 4 monitoring core — lifecycle, progress processing, off-route detection.
 *
 * PRIVACY (blueprint §12.2, D-03 — non-negotiable)
 * A submitted position lives only in the argument object of
 * `processProgress` for the duration of one call. What is written to Redis is
 * `trip:{id}:progress` containing scalars only:
 *   distanceAlongKm, paceRatio, offRouteCount, lastClientTs
 * No latitude or longitude is written to MySQL, Redis, logs, or event
 * payloads. The coordinate never appears in a return value either.
 *
 * Spec source: RouteGuard_AI_Complete_Implementation_Blueprint copy.md §12.
 */
import { and, eq } from 'drizzle-orm';
import { db } from '../../config/database.js';
import { cache } from '../../config/redis.js';
import {
  routeguardTrips,
  routeguardTripCheckpoints,
  routeguardTripEvents,
  routeguardTripMonitorState,
} from '../models/routeguard.js';
import { RoutingError } from './osrmService.js';
import {
  MONITORING_PARAMETERS,
  TrackingMode,
  type RiskTier,
} from '@weatheriq/shared';
import {
  projectOntoRoute,
  isOnRoute,
  plannedDurationAtDistance,
  type RouteGeometryPoint,
} from './routeProjection.js';

/** The ONLY shape persisted to Redis for monitoring. Scalars, no coordinates. */
export interface TripProgress {
  distanceAlongKm: number;
  paceRatio: number;
  offRouteCount: number;
  lastClientTs: number;
  /** Planned cumulative seconds at the last known progress, for pace maths. */
  lastPlannedSeconds: number;
  trackingMode: TrackingMode;
}

export interface ProgressUpdateInput {
  latitude: number;
  longitude: number;
  accuracyMeters?: number;
  clientTimestamp?: string;
}

export interface ProgressOutcome {
  accepted: boolean;
  ignored?: boolean;
  reason?: string;
  distanceAlongKm?: number;
  perpendicularKm?: number;
  offRoute: boolean;
  offRouteEventRaised: boolean;
  arrivalReached: boolean;
  etaDeltaMin: number | null;
  trackingMode: TrackingMode;
  /** Deliberately carries no coordinate. */
  message?: string;
}

export interface MonitoringStatus {
  tripId: number;
  isMonitoring: boolean;
  /** Trip status as stored, plus the derived `inactive` state used when a
   *  planned trip has monitoring switched off. */
  status: 'inactive' | 'planned' | 'active' | 'completed' | 'cancelled';
  trackingMode: TrackingMode | null;
  distanceAlongKm: number | null;
  paceRatio: number | null;
  lastProgressAt: string | null;
  lastEvaluatedAt: string | null;
  lastAlertTier: RiskTier | null;
  cooldownUntil: string | null;
  consecutiveFailures: number;
  /** True when no progress has arrived recently, so ETA is not fresh. */
  progressStale: boolean;
  degradedReason: string | null;
}

const progressKey = (tripId: number) => `trip:${tripId}:progress`;

export class MonitoringService {
  // ---------------------------------------------------------------- lifecycle

  /**
   * Start monitoring. Idempotent: calling twice on an active trip returns the
   * existing state rather than erroring or duplicating work.
   */
  async start(
    tripId: number,
    userId: number,
    consentGranted: boolean,
  ): Promise<MonitoringStatus> {
    if (!consentGranted) {
      throw new RoutingError(
        'CONSENT_REQUIRED',
        'Explicit consent is required before monitoring can start.',
        400,
        false,
      );
    }

    const trip = await this.requireOwnedTrip(tripId, userId);

    // §12.1: start only within [-2h, +6h] of departure, to stop multi-day
    // monitors burning provider quota.
    const now = Date.now();
    const dep = trip.departureTime.getTime();
    const earliest = dep - MONITORING_PARAMETERS.monitorStartWindowHoursBefore * 3600_000;
    const latest = dep + MONITORING_PARAMETERS.monitorStartWindowHoursAfter * 3600_000;
    if (now < earliest || now > latest) {
      throw new RoutingError(
        'OUTSIDE_MONITOR_WINDOW',
        'Monitoring can only start within 2 hours before and 6 hours after departure.',
        400,
        false,
      );
    }

    if (trip.status === 'completed' || trip.status === 'cancelled') {
      throw new RoutingError(
        'TRIP_NOT_MONITORABLE',
        `A ${trip.status} trip cannot be monitored.`,
        409,
        false,
      );
    }

    // Idempotent: already active means return current state unchanged.
    if (trip.status === 'active') {
      await this.ensureMonitorStateRow(tripId);
      return this.getStatus(tripId, userId);
    }

    await db
      .update(routeguardTrips)
      .set({ status: 'active', monitoringStartedAt: new Date() })
      .where(eq(routeguardTrips.id, tripId));

    await this.ensureMonitorStateRow(tripId);

    await this.recordEvent({
      tripId,
      eventType: 'trip_started',
      severity: 'info',
      message: 'Trip monitoring started by the owner.',
      dedupeKey: `trip_started:${tripId}`,
    });

    return this.getStatus(tripId, userId);
  }

  /**
   * Stop monitoring. Idempotent: stopping an inactive trip is a no-op that
   * still returns coherent status.
   */
  async stop(tripId: number, userId: number): Promise<MonitoringStatus> {
    const trip = await this.requireOwnedTrip(tripId, userId);

    if (trip.status !== 'active') {
      return this.getStatus(tripId, userId);
    }

    await db
      .update(routeguardTrips)
      .set({ status: 'completed', endedAt: new Date() })
      .where(eq(routeguardTrips.id, tripId));

    // §12.2: progress keys are deleted on stop.
    await cache.del(progressKey(tripId));

    await this.recordEvent({
      tripId,
      eventType: 'trip_ended',
      severity: 'info',
      message: 'Trip monitoring stopped by the owner.',
      dedupeKey: `trip_ended:${tripId}:${Date.now()}`,
    });

    return this.getStatus(tripId, userId);
  }

  async getStatus(tripId: number, userId: number): Promise<MonitoringStatus> {
    const trip = await this.requireOwnedTrip(tripId, userId);

    const [state] = await db
      .select()
      .from(routeguardTripMonitorState)
      .where(eq(routeguardTripMonitorState.tripId, tripId))
      .limit(1);

    const progress = await this.readProgress(tripId);
    const progressStale = state?.lastProgressAt
      ? Date.now() - state.lastProgressAt.getTime() >
        MONITORING_PARAMETERS.staleDataMinutes * 60_000
      : trip.status === 'active';

    const isMonitoring = trip.status === 'active';

    let degradedReason: string | null = null;
    if (!isMonitoring) degradedReason = null;
    else if (!progress) degradedReason = 'NO_POSITION_UPDATES';
    else if (progressStale) degradedReason = 'POSITION_STALE';
    else if ((state?.consecutiveFailures ?? 0) > 0) degradedReason = 'WEATHER_REASSESSMENT_FAILING';

    return {
      tripId,
      isMonitoring,
      status: trip.status,
      trackingMode: progress?.trackingMode ?? null,
      distanceAlongKm: progress?.distanceAlongKm ?? null,
      paceRatio: progress?.paceRatio ?? null,
      lastProgressAt: state?.lastProgressAt?.toISOString() ?? null,
      lastEvaluatedAt: state?.lastEvaluatedAt?.toISOString() ?? null,
      lastAlertTier: (state?.lastAlertTier ?? null) as RiskTier | null,
      cooldownUntil: state?.cooldownUntil?.toISOString() ?? null,
      consecutiveFailures: state?.consecutiveFailures ?? 0,
      progressStale,
      degradedReason,
    };
  }

  // ------------------------------------------------------- progress processing

  /**
   * Process one position update.
   *
   * The coordinate is used here and discarded when this call returns. It is
   * never logged, never written to Redis, and never placed in an event.
   */
  async processProgress(
    tripId: number,
    userId: number,
    input: ProgressUpdateInput,
  ): Promise<ProgressOutcome> {
    const trip = await this.requireOwnedTrip(tripId, userId);

    if (trip.status !== 'active') {
      throw new RoutingError(
        'MONITORING_NOT_ACTIVE',
        'Monitoring is not active for this trip.',
        409,
        false,
      );
    }

    // §12.3 step 1: reject inaccurate fixes outright. Returning ignored:true
    // rather than an error keeps the client loop simple.
    if (
      typeof input.accuracyMeters === 'number' &&
      input.accuracyMeters > MONITORING_PARAMETERS.maxGpsAccuracyMeters
    ) {
      return this.ignoredOutcome(tripId, 'LOW_ACCURACY');
    }

    // §12.3 step 1: timestamp sanity. A stale or future fix is not progress.
    if (input.clientTimestamp) {
      const ts = Date.parse(input.clientTimestamp);
      if (Number.isFinite(ts)) {
        const ageMin = (Date.now() - ts) / 60_000;
        if (ageMin > MONITORING_PARAMETERS.maxClientTimestampAgeMinutes) {
          return this.ignoredOutcome(tripId, 'TIMESTAMP_TOO_OLD');
        }
        if (ageMin < -(MONITORING_PARAMETERS.maxClientTimestampFutureSeconds / 60)) {
          return this.ignoredOutcome(tripId, 'TIMESTAMP_IN_FUTURE');
        }
      }
    }

    const geometry = this.extractGeometry(trip.routeGeometryGeojson);
    if (!geometry) {
      return this.ignoredOutcome(tripId, 'NO_GEOMETRY');
    }

    const prior = await this.readProgress(tripId);

    // §12.3 step 2: search a window around last progress when we have one,
    // otherwise the whole route (resumed session).
    const projection = prior
      ? projectOntoRoute(
          { lat: input.latitude, lon: input.longitude },
          geometry,
          {
            windowFromKm: prior.distanceAlongKm - MONITORING_PARAMETERS.snapWindowBackKm,
            windowToKm: prior.distanceAlongKm + MONITORING_PARAMETERS.snapWindowForwardKm,
          },
        )
      : projectOntoRoute({ lat: input.latitude, lon: input.longitude }, geometry);

    if (!projection) {
      return this.ignoredOutcome(tripId, 'NO_GEOMETRY');
    }

    // §12.3 step 3: off-route counter, reset on-route.
    const onRoute = isOnRoute(projection.perpendicularKm);
    const offRouteCount = onRoute ? 0 : (prior?.offRouteCount ?? 0) + 1;
    const offRouteEventRaised =
      !onRoute &&
      offRouteCount === MONITORING_PARAMETERS.offRouteConsecutiveThreshold;

    const checkpoints = await db
      .select()
      .from(routeguardTripCheckpoints)
      .where(eq(routeguardTripCheckpoints.tripId, tripId));

    const cpForPace = checkpoints
      .map((c) => ({
        distanceFromStartKm: Number(c.distanceFromStartKm ?? 0),
        durationFromStartSeconds: Math.max(
          0,
          (c.estimatedArrivalTime.getTime() - trip.departureTime.getTime()) / 1000,
        ),
      }))
      .sort((a, b) => a.distanceFromStartKm - b.distanceFromStartKm);

    const plannedSeconds =
      plannedDurationAtDistance(projection.distanceAlongKm, cpForPace) ?? 0;

    // §12.3 step 4: pace only updates on meaningful movement in time and space.
    let paceRatio = prior?.paceRatio ?? 1.0;
    if (prior && prior.lastClientTs) {
      const kmDelta = projection.distanceAlongKm - prior.distanceAlongKm;
      const minDelta = (Date.now() - prior.lastClientTs) / 60_000;
      if (kmDelta >= 1 && minDelta >= 2) {
        const plannedDeltaMin = (plannedSeconds - prior.lastPlannedSeconds) / 60;
        if (plannedDeltaMin > 0) {
          const ratio = minDelta / plannedDeltaMin;
          const blended =
            MONITORING_PARAMETERS.paceSmoothingNewWeight * ratio +
            MONITORING_PARAMETERS.paceSmoothingPrevWeight * paceRatio;
          paceRatio = Math.min(
            MONITORING_PARAMETERS.paceRatioMax,
            Math.max(MONITORING_PARAMETERS.paceRatioMin, blended),
          );
        }
      }
    }

    // §12.3 step 5: arrival on consecutive near-zero remaining distance.
    const totalKm = cpForPace.length
      ? cpForPace[cpForPace.length - 1].distanceFromStartKm
      : Number(trip.totalDistanceKm);
    const remainingKm = Math.max(0, totalKm - projection.distanceAlongKm);
    const nearArrival = remainingKm <= MONITORING_PARAMETERS.arrivalRemainingKm;

    const nextCp = cpForPace.find((c) => c.distanceFromStartKm > projection.distanceAlongKm);
    let etaDeltaMin: number | null = null;
    if (nextCp) {
      const plannedArrivalSec = nextCp.durationFromStartSeconds;
      const adjustedArrivalSec =
        plannedSeconds + (plannedArrivalSec - plannedSeconds) * paceRatio;
      etaDeltaMin = Math.round((adjustedArrivalSec - plannedArrivalSec) / 60);
    }

    // Persist scalars only. The coordinate stops here.
    const next: TripProgress = {
      distanceAlongKm: Number(projection.distanceAlongKm.toFixed(4)),
      paceRatio: Number(paceRatio.toFixed(4)),
      offRouteCount,
      lastClientTs: Date.now(),
      lastPlannedSeconds: plannedSeconds,
      trackingMode: 'gps',
    };
    await cache.set(progressKey(tripId), next, MONITORING_PARAMETERS.progressTtlSeconds);

    await this.ensureMonitorStateRow(tripId);
    await db
      .update(routeguardTripMonitorState)
      .set({ lastProgressAt: new Date() })
      .where(eq(routeguardTripMonitorState.tripId, tripId));

    if (offRouteEventRaised) {
      await this.recordEvent({
        tripId,
        eventType: 'route_deviation',
        severity: 'warning',
        message: `Off planned route for ${MONITORING_PARAMETERS.offRouteConsecutiveThreshold} consecutive updates. Re-plan from here?`,
        // Bucket the key so a sustained deviation does not re-alert every update.
        dedupeKey: `route_deviation:${tripId}:${Math.floor(offRouteCount / MONITORING_PARAMETERS.offRouteConsecutiveThreshold)}`,
        payloadJson: {
          distanceAlongKm: next.distanceAlongKm,
          offRouteCount,
          // No perpendicular coordinate or position is included.
        },
      });
    }

    if (nearArrival) {
      await this.handleArrival(tripId);
    }

    return {
      accepted: true,
      distanceAlongKm: next.distanceAlongKm,
      perpendicularKm: Number(projection.perpendicularKm.toFixed(4)),
      offRoute: !onRoute,
      offRouteEventRaised,
      arrivalReached: nearArrival,
      etaDeltaMin,
      trackingMode: 'gps',
    };
  }

  // ----------------------------------------------------------------- internals

  private async handleArrival(tripId: number): Promise<void> {
    const existing = await db
      .select({ id: routeguardTripEvents.id })
      .from(routeguardTripEvents)
      .where(
        and(
          eq(routeguardTripEvents.tripId, tripId),
          eq(routeguardTripEvents.eventType, 'trip_ended'),
        ),
      )
      .limit(1);
    if (existing.length > 0) return;

    await db
      .update(routeguardTrips)
      .set({ status: 'completed', endedAt: new Date() })
      .where(eq(routeguardTrips.id, tripId));
    await cache.del(progressKey(tripId));
    await this.recordEvent({
      tripId,
      eventType: 'trip_ended',
      severity: 'info',
      message: 'Destination reached. Monitoring completed.',
      dedupeKey: `trip_ended:arrival:${tripId}`,
    });
  }

  private async ignoredOutcome(tripId: number, reason: string): Promise<ProgressOutcome> {
    const progress = await this.readProgress(tripId);
    return {
      accepted: false,
      ignored: true,
      reason,
      offRoute: false,
      offRouteEventRaised: false,
      arrivalReached: false,
      etaDeltaMin: null,
      trackingMode: progress?.trackingMode ?? 'time-based',
      message: 'Update ignored; the previous known progress is retained.',
    };
  }

  async readProgress(tripId: number): Promise<TripProgress | null> {
    try {
      const raw = await cache.get<TripProgress>(progressKey(tripId));
      return raw ?? null;
    } catch {
      return null;
    }
  }

  private async requireOwnedTrip(tripId: number, userId: number) {
    const [trip] = await db
      .select()
      .from(routeguardTrips)
      .where(eq(routeguardTrips.id, tripId))
      .limit(1);

    // Spec: another user's trip returns 404, never 403 (short prompts line 57).
    if (!trip || trip.userId !== userId) {
      throw new RoutingError('TRIP_NOT_FOUND', `Trip with ID ${tripId} not found`, 404, false);
    }
    return trip;
  }

  private async ensureMonitorStateRow(tripId: number): Promise<void> {
    const [existing] = await db
      .select({ tripId: routeguardTripMonitorState.tripId })
      .from(routeguardTripMonitorState)
      .where(eq(routeguardTripMonitorState.tripId, tripId))
      .limit(1);
    if (existing) return;
    await db.insert(routeguardTripMonitorState).values({ tripId });
  }

  /** Insert an event, tolerating a duplicate dedupe key (idempotent by design). */
  private async recordEvent(e: {
    tripId: number;
    eventType:
      | 'risk_escalation'
      | 'risk_clear'
      | 'route_deviation'
      | 'delay_warning'
      | 'monitoring_degraded'
      | 'monitoring_restored'
      | 'trip_started'
      | 'trip_ended';
    severity: 'info' | 'warning' | 'severe';
    message: string;
    dedupeKey: string;
    checkpointSequence?: number | null;
    payloadJson?: unknown;
  }): Promise<number | null> {
    try {
      const [res] = await db.insert(routeguardTripEvents).values({
        tripId: e.tripId,
        eventType: e.eventType,
        severity: e.severity,
        checkpointSequence: e.checkpointSequence ?? null,
        message: e.message,
        dedupeKey: e.dedupeKey,
        payloadJson: (e.payloadJson ?? null) as never,
      });
      return Number(res.insertId);
    } catch (err) {
      // Unique violation on dedupe_key means this event already exists.
      if (isDuplicateKeyError(err)) return null;
      throw err;
    }
  }

  /**
   * Pull the coordinate array out of a stored GeoJSON LineString.
   * Converts [lon, lat] to {lat, lon} for the projection helpers.
   */
  private extractGeometry(geojson: unknown): RouteGeometryPoint[] | null {
    const g = geojson as { type?: string; coordinates?: number[][] } | null;
    if (!g || g.type !== 'LineString' || !Array.isArray(g.coordinates)) return null;
    if (g.coordinates.length < 2) return null;

    // IMPORTANT: despite the GeoJSON-shaped wrapper, these pairs are stored as
    // [lat, lon], not the GeoJSON-spec [lon, lat].
    //
    // osrmService converts OSRM's spec-compliant [lon, lat] into [lat, lon] at
    // the provider boundary (osrmService.ts:151), and every consumer downstream
    // uses that order: the frontend's RouteMap reads ([lat, lon]) and the
    // checkpoint rows store lat/lon columns. tripService persists the geometry
    // verbatim (tripService.ts:138), so what arrives here is [lat, lon].
    //
    // Reading these as [lon, lat] swapped every projected position by thousands
    // of kilometres: a point at the trip's own origin measured ~7283 km off
    // route, so monitoring reported a permanent false "off the road" state.
    return g.coordinates.map(([lat, lon]) => ({ lat: Number(lat), lon: Number(lon) }));
  }
}

/**
 * Detect a MySQL duplicate-key violation.
 *
 * Drizzle wraps driver errors: the raw `ER_DUP_ENTRY` / errno 1062 sit on
 * `error.cause`, not on the thrown error itself. Checking only the top level
 * returns false for every real violation, which would let a retried alert
 * throw instead of being absorbed — the exact duplicate the dedupe key
 * exists to prevent. So walk the cause chain, with a bounded depth.
 */
export function isDuplicateKeyError(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current; depth++) {
    const e = current as { code?: string; errno?: number; message?: string; cause?: unknown };
    if (e.code === 'ER_DUP_ENTRY' || e.errno === 1062) return true;
    if (typeof e.message === 'string' && /duplicate entry/i.test(e.message)) return true;
    current = e.cause;
  }
  return false;
}

export const monitoringService = new MonitoringService();
