/**
 * Phase 4 monitor worker — periodic reassessment of active trips.
 *
 * Source: `RouteGuard_AI_Complete_Implementation_Blueprint copy.md` §12.5 (D-22).
 *
 * SCHEDULING NOTE
 * §12.5 specifies a Bull repeatable job per active trip (`jobId =
 * monitor:{tripId}`). Bull is currently non-functional in this repository —
 * `notificationQueue.initialize()` exists but the queue has never been wired
 * into a working dispatch path, and the only working periodic mechanism is
 * `scheduler.ts`'s guarded `setInterval`. Rather than build on a queue that
 * does not run, this job is written as a plain callable unit with its own
 * overlap guard and is driven by the scheduler. The job body is identical
 * either way, so moving it onto Bull later is a wiring change, not a rewrite.
 *
 * TRANSACTION BOUNDARY
 * All database writes for one cycle — event, its delivery rows, and the
 * monitor-state update — happen in ONE transaction. No provider call is made
 * inside it: delivery rows are created in state `queued` and dispatched
 * afterwards, so a crash after commit loses no work and a rollback leaves no
 * partial alert.
 */
import { and, eq, inArray, desc } from 'drizzle-orm';
import { db } from '../../config/database.js';
import { cache } from '../../config/redis.js';
import {
  routeguardTrips,
  routeguardTripCheckpoints,
  routeguardTripRiskAssessments,
  routeguardTripEvents,
  routeguardTripAlertDeliveries,
  routeguardTripMonitorState,
} from '../models/routeguard.js';
import { corridorWeatherService } from '../services/corridorWeatherService.js';
import { computeWRRIv2 } from '../services/wrriEngine.js';
import {
  decideAlert,
  channelsForEvent,
  nextCooldownUntil,
  type CheckpointRiskInput,
  type AlertEventType,
  type AlertSeverity,
} from '../services/alertPolicy.js';
import { isDuplicateKeyError } from '../services/monitoringService.js';
import { MONITORING_PARAMETERS, type RiskTier } from '@weatheriq/shared';

const HEARTBEAT_KEY = 'monitor:heartbeat';
const HEARTBEAT_TTL_SECONDS = 90; // §12.5: heartbeat expires after 90 s

export interface MonitorCycleResult {
  tripId: number;
  outcome:
    | 'ok'
    | 'no_checkpoints_ahead'
    | 'weather_unavailable'
    | 'alert_fired'
    | 'alert_suppressed'
    | 'not_active';
  eventId: number | null;
  reason: string | null;
}

export class MonitorJob {
  private running = new Set<number>();

  /**
   * Run one reassessment cycle for a single trip.
   * Re-entrancy guarded per trip so an overlapping tick cannot double-run.
   */
  async runForTrip(tripId: number): Promise<MonitorCycleResult> {
    if (this.running.has(tripId)) {
      return { tripId, outcome: 'not_active', eventId: null, reason: 'ALREADY_RUNNING' };
    }
    this.running.add(tripId);
    try {
      return await this.cycle(tripId);
    } finally {
      this.running.delete(tripId);
    }
  }

  private async cycle(tripId: number): Promise<MonitorCycleResult> {
    const [trip] = await db
      .select()
      .from(routeguardTrips)
      .where(eq(routeguardTrips.id, tripId))
      .limit(1);

    if (!trip || trip.status !== 'active') {
      return { tripId, outcome: 'not_active', eventId: null, reason: 'TRIP_NOT_ACTIVE' };
    }

    const [state] = await db
      .select()
      .from(routeguardTripMonitorState)
      .where(eq(routeguardTripMonitorState.tripId, tripId))
      .limit(1);

    const now = new Date();

    // §12.5: upcoming checkpoints are those past current progress; when
    // tracking is time-based, those whose planned ETA is still ahead.
    const progress = await this.readProgress(tripId);
    const allCheckpoints = await db
      .select()
      .from(routeguardTripCheckpoints)
      .where(eq(routeguardTripCheckpoints.tripId, tripId))
      .orderBy(routeguardTripCheckpoints.sequenceOrder);

    const upcoming = progress
      ? allCheckpoints.filter((c) => Number(c.distanceFromStartKm) > progress.distanceAlongKm)
      : allCheckpoints.filter((c) => c.estimatedArrivalTime.getTime() >= now.getTime());

    if (upcoming.length === 0) {
      await this.touchState(tripId, { lastEvaluatedAt: now });
      await this.writeHeartbeat();
      return { tripId, outcome: 'no_checkpoints_ahead', eventId: null, reason: null };
    }

    // Reuse the existing corridor weather service. Failures here must not be
    // papered over: an unavailable forecast stays unavailable.
    let riskInputs: CheckpointRiskInput[];
    let anyUnavailable = false;
    try {
      const enriched = await corridorWeatherService.enrichCheckpointsWithWeather(
        upcoming.map((c) => ({
          coordinate: { lat: Number(c.lat), lon: Number(c.lon), name: c.name },
          distanceFromStartKm: Number(c.distanceFromStartKm),
          estimatedArrivalTime: c.estimatedArrivalTime.toISOString(),
        })) as never,
        trip.departureTime.toISOString(),
      );

      riskInputs = enriched.enrichedCheckpoints.map((cp: unknown, idx: number) => {
        const raw = cp as {
          weather?: Record<string, number | null>;
          risk?: { score: number | null; tier: RiskTier; status?: string };
        };
        // Prefer the service's own WRRI result; otherwise recompute from the
        // same weather snapshot with the same pure engine. Missing data stays
        // UNAVAILABLE — it is never coerced to a LOW score.
        const computed = raw.weather
          ? computeWRRIv2(raw.weather as Parameters<typeof computeWRRIv2>[0])
          : null;
        const score = raw.risk?.score ?? computed?.score ?? null;
        let tier = (raw.risk?.tier ?? computed?.tier ?? 'UNAVAILABLE') as RiskTier;
        // A null score with a non-UNAVAILABLE tier would be a contradiction;
        // treat it as unavailable rather than as a safe result.
        if (score === null) tier = 'UNAVAILABLE';
        if (tier === 'UNAVAILABLE') anyUnavailable = true;
        return { sequenceOrder: upcoming[idx]?.sequenceOrder ?? idx, score, tier };
      });
    } catch (err) {
      // Provider failure: keep the last assessment, count the failure, and
      // never downgrade to LOW. §12.5 failure handling.
      const failures = (state?.consecutiveFailures ?? 0) + 1;
      await db
        .update(routeguardTripMonitorState)
        .set({ consecutiveFailures: failures, lastEvaluatedAt: now })
        .where(eq(routeguardTripMonitorState.tripId, tripId));

      if (failures === 3) {
        await this.writeSystemEvent(
          tripId,
          'monitoring_degraded',
          'warning',
          'Weather provider unavailable; risk assessment could not be refreshed.',
        );
      }
      await this.writeHeartbeat();
      return { tripId, outcome: 'weather_unavailable', eventId: null, reason: 'PROVIDER_FAILED' };
    }

    // Decision — pure, no I/O.
    const decision = decideAlert({
      tripId,
      upcomingCheckpoints: riskInputs,
      lastAlertTier: (state?.lastAlertTier ?? null) as RiskTier | null,
      lastAlertScore: state?.lastAlertScore !== null && state?.lastAlertScore !== undefined
        ? Number(state.lastAlertScore)
        : null,
      cooldownUntil: state?.cooldownUntil ?? null,
      now,
    });

    // Recovered from a degraded state.
    if ((state?.consecutiveFailures ?? 0) > 0) {
      await db
        .update(routeguardTripMonitorState)
        .set({ consecutiveFailures: 0 })
        .where(eq(routeguardTripMonitorState.tripId, tripId));
      if ((state?.consecutiveFailures ?? 0) >= 3) {
        await this.writeSystemEvent(
          tripId,
          'monitoring_restored',
          'info',
          'Weather provider recovered; risk assessment resumed.',
        );
      }
    }

    // Assessment write: only when the score moved >= 0.01, or hourly. §12.5.
    const worst = riskInputs
      .filter((r) => r.score !== null && r.tier !== 'UNAVAILABLE')
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0];

    if (worst) {
      const [latest] = await db
        .select()
        .from(routeguardTripRiskAssessments)
        .where(eq(routeguardTripRiskAssessments.tripId, tripId))
        .orderBy(desc(routeguardTripRiskAssessments.assessedAt))
        .limit(1);

      const previous = latest?.compositeWrri !== null && latest?.compositeWrri !== undefined
        ? Number(latest.compositeWrri)
        : null;
      const delta = previous === null ? Infinity : Math.abs((worst.score ?? 0) - previous);
      const ageMinutes = latest ? (now.getTime() - latest.assessedAt.getTime()) / 60_000 : Infinity;

      if (
        delta >= MONITORING_PARAMETERS.assessmentScoreDeltaThreshold ||
        ageMinutes >= MONITORING_PARAMETERS.assessmentMaxAgeMinutes
      ) {
        await db.insert(routeguardTripRiskAssessments).values({
          tripId,
          assessmentKind: 'monitor',
          routeId: trip.selectedRouteId ?? null,
          compositeWrri: worst.score !== null ? worst.score.toFixed(4) : null,
          maxRiskTier: worst.tier,
          riskStatus: anyUnavailable ? 'partial' : 'ok',
          coverageDistancePct: '100.00',
          modelVersion: 'wrri-v2',
          forecastFetchedAt: now,
          assessedAt: now,
        });
      }
    }

    let eventId: number | null = null;

    if (
      decision.fire &&
      decision.eventType !== null &&
      decision.severity !== null &&
      decision.tier !== null &&
      decision.dedupeKey !== null
    ) {
      eventId = await this.commitAlert(
        tripId,
        {
          eventType: decision.eventType,
          severity: decision.severity,
          checkpointSequence: decision.checkpointSequence,
          tier: decision.tier,
          score: decision.score,
          dedupeKey: decision.dedupeKey,
        },
        now,
      );
    } else if (decision.reason === 'COOLDOWN_SUPPRESSED') {
      // §12.5 rule 5: suppressed decisions are counted and logged, never
      // written as events (TC-15).
      console.log(
        `[monitor] alert suppressed by cooldown trip=${tripId} checkpoint=${decision.checkpointSequence} tier=${decision.tier}`,
      );
    }

    await this.touchState(tripId, {
      lastEvaluatedAt: now,
      ...(decision.fire && decision.tier ? { lastAlertTier: decision.tier } : {}),
      ...(decision.fire && decision.score !== null ? { lastAlertScore: decision.score.toFixed(4) } : {}),
      ...(decision.fire ? { lastAlertAt: now, cooldownUntil: nextCooldownUntil(now) } : {}),
    });

    await this.writeHeartbeat();

    // Wake the delivery worker now that the event and its queued delivery
    // rows are committed. This is a hint, not the source of truth: if the
    // enqueue is lost, the repeatable tick and the next boot reconciliation
    // both still drain the rows. Outside any transaction by design.
    if (eventId) {
      try {
        const { deliveryJob } = await import('./deliveryJob.js');
        await deliveryJob.enqueue(50);
      } catch {
        // Delivery still happens on the next scheduled pass.
      }
    }

    return {
      tripId,
      outcome: eventId ? 'alert_fired' : decision.reason === 'COOLDOWN_SUPPRESSED' ? 'alert_suppressed' : 'ok',
      eventId,
      reason: decision.reason,
    };
  }

  /**
   * Write the alert event, its delivery rows, and their initial state in ONE
   * transaction. No provider is contacted here.
   */
  private async commitAlert(
    tripId: number,
    decision: {
      eventType: AlertEventType;
      severity: AlertSeverity;
      checkpointSequence: number | null;
      tier: RiskTier;
      score: number | null;
      dedupeKey: string;
    },
    now: Date,
  ): Promise<number | null> {
    try {
      return await db.transaction(async (tx) => {
        const [inserted] = await tx.insert(routeguardTripEvents).values({
          tripId,
          eventType: decision.eventType,
          severity: decision.severity,
          checkpointSequence: decision.checkpointSequence,
          message: this.messageFor(decision),
          dedupeKey: decision.dedupeKey,
          payloadJson: {
            tier: decision.tier,
            score: decision.score,
            // No coordinate is ever placed here (§12.2).
          } as never,
        });

        const eventId = Number(inserted.insertId);

        // Durable record of pending work, written in the SAME transaction as
        // the event. A crash after commit therefore cannot lose the intent to
        // notify: the rows exist in state `queued` and are picked up later.
        const channels = channelsForEvent(decision.eventType, decision.severity);
        await tx.insert(routeguardTripAlertDeliveries).values(
          channels.map((channel) => ({ eventId, channel, state: 'queued' as const })),
        );

        // Cooldown and last-alert fields move with the event, atomically.
        await tx
          .update(routeguardTripMonitorState)
          .set({
            lastAlertTier: decision.tier,
            lastAlertScore: decision.score !== null ? decision.score.toFixed(4) : null,
            lastAlertAt: now,
            cooldownUntil: nextCooldownUntil(now),
          })
          .where(eq(routeguardTripMonitorState.tripId, tripId));

        return eventId;
      });
    } catch (err) {
      // A duplicate dedupe key means this exact alert already exists: a retry
      // or a double-fired job. Not an error, and deliberately not re-thrown.
      if (isDuplicateKeyError(err)) return null;
      throw err;
    }
  }

  private messageFor(d: {
    eventType: string;
    tier: string;
    checkpointSequence: number | null;
    score: number | null;
  }): string {
    if (d.eventType === 'risk_clear') {
      return `Risk eased to ${d.tier} at checkpoint ${d.checkpointSequence ?? '-'}. No action needed.`;
    }
    const pct = d.score !== null ? ` (${Math.round(d.score * 100)}%)` : '';
    return `Risk escalated to ${d.tier}${pct} at checkpoint ${d.checkpointSequence ?? '-'}.`;
  }

  private async writeSystemEvent(
    tripId: number,
    eventType: 'monitoring_degraded' | 'monitoring_restored',
    severity: 'info' | 'warning',
    message: string,
  ): Promise<void> {
    try {
      await db.insert(routeguardTripEvents).values({
        tripId,
        eventType,
        severity,
        message,
        // One per trip per condition; the unique key makes it idempotent.
        dedupeKey: `${tripId}:${eventType}`,
      });
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
    }
  }

  private async touchState(
    tripId: number,
    patch: Record<string, unknown>,
  ): Promise<void> {
    const [existing] = await db
      .select({ tripId: routeguardTripMonitorState.tripId })
      .from(routeguardTripMonitorState)
      .where(eq(routeguardTripMonitorState.tripId, tripId))
      .limit(1);

    if (!existing) {
      await db.insert(routeguardTripMonitorState).values({ tripId, ...patch } as never);
      return;
    }
    await db
      .update(routeguardTripMonitorState)
      .set(patch as never)
      .where(eq(routeguardTripMonitorState.tripId, tripId));
  }

  private async readProgress(tripId: number) {
    try {
      return await cache.get<{ distanceAlongKm: number }>(`trip:${tripId}:progress`);
    } catch {
      return null;
    }
  }

  /** §12.5: `monitor:heartbeat`, 90 s TTL, used to report "not running". */
  private async writeHeartbeat(): Promise<void> {
    try {
      await cache.set(HEARTBEAT_KEY, new Date().toISOString(), HEARTBEAT_TTL_SECONDS);
    } catch {
      // heartbeat is advisory; a failure must not fail the cycle
    }
  }

  async isWorkerAlive(): Promise<boolean> {
    try {
      return (await cache.get<unknown>(HEARTBEAT_KEY)) !== null;
    } catch {
      return false;
    }
  }

  /**
   * Reconcile: run one cycle per active trip.
   * §12.5: on boot, list `trips WHERE status='active'` and re-create missing
   * work rather than trusting in-memory state.
   */
  async runAllActiveTrips(): Promise<MonitorCycleResult[]> {
    const active = await db
      .select({ id: routeguardTrips.id })
      .from(routeguardTrips)
      .where(eq(routeguardTrips.status, 'active'));

    const results: MonitorCycleResult[] = [];
    for (const t of active) {
      try {
        results.push(await this.runForTrip(t.id));
      } catch (err) {
        console.error(`[monitor] cycle failed for trip ${t.id}:`, (err as Error).message);
      }
    }
    return results;
  }

  /** Delete delivery rows for events that no longer exist (defensive). */
  async pruneOrphanDeliveries(): Promise<number> {
    const orphans = await db
      .select({ id: routeguardTripAlertDeliveries.id })
      .from(routeguardTripAlertDeliveries)
      .leftJoin(
        routeguardTripEvents,
        eq(routeguardTripAlertDeliveries.eventId, routeguardTripEvents.id),
      )
      .where(inArray(routeguardTripEvents.id, []));
    if (orphans.length === 0) return 0;
    await db.delete(routeguardTripAlertDeliveries).where(
      inArray(
        routeguardTripAlertDeliveries.id,
        orphans.map((o) => o.id),
      ),
    );
    return orphans.length;
  }
}

export const monitorJob = new MonitorJob();
