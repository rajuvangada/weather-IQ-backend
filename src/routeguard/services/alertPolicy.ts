/**
 * Phase 4 alert policy — PURE, zero-I/O, independently testable.
 *
 * Source of truth for every rule and threshold here:
 *   `RouteGuard_AI_Complete_Implementation_Blueprint copy.md` §12.5 (D-22)
 * including the five decision rules, the 15-minute cooldown, the
 * new-SEVERE bypass, the 0.15 same-tier rise threshold, the risk_clear
 * improvement notice, and the dedupe key shape.
 *
 * This module decides. It writes nothing, calls nothing, and reads nothing.
 * The worker applies the decision inside a transaction.
 */
import { MONITORING_PARAMETERS, type RiskTier } from '@weatheriq/shared';

/** Severity of an event, matching the `severity` enum on trip_events. */
export type AlertSeverity = 'info' | 'warning' | 'severe';

/** Event types this policy can produce, matching the trip_events enum. */
export type AlertEventType = 'risk_escalation' | 'risk_clear';

export interface CheckpointRiskInput {
  /** 0-based order along the route. */
  sequenceOrder: number;
  /** WRRI score 0..1, or null when the assessment is unavailable. */
  score: number | null;
  /** Tier, or UNAVAILABLE when weather data is missing. */
  tier: RiskTier;
}

export interface AlertPolicyInput {
  tripId: number;
  /** Only checkpoints still ahead of the trip, already filtered by the worker. */
  upcomingCheckpoints: CheckpointRiskInput[];
  /** Tier recorded on the last alert, or null when nothing has alerted yet. */
  lastAlertTier: RiskTier | null;
  /** Score recorded on the last alert, or null. */
  lastAlertScore: number | null;
  /** Cooldown expiry, or null when none is active. */
  cooldownUntil: Date | null;
  /** Current time; injected so the policy stays pure and testable. */
  now: Date;
}

export interface AlertDecision {
  /** Whether an event should be written. */
  fire: boolean;
  eventType: AlertEventType | null;
  severity: AlertSeverity | null;
  /** Checkpoint the decision concerns, when one does. */
  checkpointSequence: number | null;
  tier: RiskTier | null;
  score: number | null;
  /** Deterministic dedupe key, or null when nothing fires. */
  dedupeKey: string | null;
  /** Why the decision came out this way — logged, never persisted as an event. */
  reason:
    | 'TIER_RISE'
    | 'SCORE_RISE'
    | 'SEVERE_BYPASS'
    | 'IMPROVEMENT'
    | 'NO_CHANGE'
    | 'COOLDOWN_SUPPRESSED'
    | 'NO_UPCOMING_CHECKPOINTS'
    | 'ALL_UNAVAILABLE';
  /** True when a cooldown was active but bypassed by a new SEVERE. */
  cooldownBypassed: boolean;
}

/** Tier ordering for comparisons. UNAVAILABLE is not on the scale. */
const TIER_RANK: Record<Exclude<RiskTier, 'UNAVAILABLE'>, number> = {
  LOW: 0,
  MODERATE: 1,
  HIGH: 2,
  SEVERE: 3,
};

export function tierRank(tier: RiskTier): number | null {
  return tier === 'UNAVAILABLE' ? null : TIER_RANK[tier];
}

/**
 * The run bucket that makes a dedupe key stable within one scheduling window.
 * §12.5: `runBucket = floor(epochMin / MONITOR_INTERVAL_MIN)`.
 */
export function runBucket(now: Date, intervalMinutes = MONITORING_PARAMETERS.monitorIntervalMinutes): number {
  return Math.floor(now.getTime() / 60_000 / intervalMinutes);
}

/**
 * Deterministic dedupe key.
 * §12.5: `{tripId}:{eventType}:{checkpointSeq}:{tier}:{runBucket}`.
 * Two attempts inside the same bucket produce the identical key, so the
 * UNIQUE index rejects the second — a retried or double-fired job cannot
 * create two events.
 */
export function buildDedupeKey(
  tripId: number,
  eventType: AlertEventType,
  checkpointSequence: number | null,
  tier: RiskTier,
  bucket: number,
): string {
  return `${tripId}:${eventType}:${checkpointSequence ?? 'none'}:${tier}:${bucket}`;
}

/** The worst (highest-ranking) upcoming checkpoint. UNAVAILABLE is excluded. */
export function worstUpcoming(
  checkpoints: CheckpointRiskInput[],
): CheckpointRiskInput | null {
  let worst: CheckpointRiskInput | null = null;
  for (const cp of checkpoints) {
    if (cp.tier === 'UNAVAILABLE' || cp.score === null) continue;
    if (worst === null) {
      worst = cp;
      continue;
    }
    const a = tierRank(cp.tier)!;
    const b = tierRank(worst.tier)!;
    if (a > b || (a === b && (cp.score ?? 0) > (worst.score ?? 0))) {
      worst = cp;
    }
  }
  return worst;
}

/**
 * Decide whether an alert fires.
 *
 * Order of evaluation follows §12.5 rules 1-5:
 *   1. tier rise            -> alert
 *   2. same-tier score rise >= 0.15 -> alert
 *   3. (covered upstream by recomputing at the shifted ETA)
 *   4. improvement to <= MODERATE  -> in-app info (risk_clear)
 *   5. cooldown suppresses 1-2 unless it is a NEW SEVERE
 *
 * UNAVAILABLE weather never produces an alert and never counts as safe: a
 * checkpoint whose tier is UNAVAILABLE is skipped entirely, so missing data
 * cannot read as LOW.
 */
export function decideAlert(input: AlertPolicyInput): AlertDecision {
  const { tripId, upcomingCheckpoints, lastAlertTier, lastAlertScore, cooldownUntil, now } = input;

  const worst = worstUpcoming(upcomingCheckpoints);

  if (worst === null) {
    // Every upcoming checkpoint is unavailable, or none remain.
    const allUnavailable =
      upcomingCheckpoints.length > 0 && upcomingCheckpoints.every((c) => c.tier === 'UNAVAILABLE');
    return {
      fire: false,
      eventType: null,
      severity: null,
      checkpointSequence: null,
      tier: null,
      score: null,
      dedupeKey: null,
      reason: allUnavailable ? 'ALL_UNAVAILABLE' : 'NO_UPCOMING_CHECKPOINTS',
      cooldownBypassed: false,
    };
  }

  const currentRank = tierRank(worst.tier)!;
  const previousRank = lastAlertTier === null ? null : tierRank(lastAlertTier);
  const bucket = runBucket(now);

  const keyFor = (type: AlertEventType) =>
    buildDedupeKey(tripId, type, worst.sequenceOrder, worst.tier, bucket);

  const cooldownActive =
    cooldownUntil !== null && cooldownUntil.getTime() > now.getTime();

  // --- Rule 1: tier rise -------------------------------------------------
  const tierRose = previousRank === null || currentRank > previousRank;

  // --- Rule 2: same-tier score rise >= 0.15 ------------------------------
  const scoreRose =
    !tierRose &&
    lastAlertTier !== null &&
    currentRank === previousRank &&
    lastAlertScore !== null &&
    worst.score !== null &&
    worst.score - lastAlertScore >= MONITORING_PARAMETERS.meaningfulScoreRiseThreshold;

  if (tierRose || scoreRose) {
    const isNewSevere = worst.tier === 'SEVERE' && previousRank !== TIER_RANK.SEVERE;

    // --- Rule 5: cooldown suppresses, except a NEW SEVERE ----------------
    if (cooldownActive && !isNewSevere) {
      return {
        fire: false,
        eventType: null,
        severity: null,
        checkpointSequence: worst.sequenceOrder,
        tier: worst.tier,
        score: worst.score,
        dedupeKey: null,
        reason: 'COOLDOWN_SUPPRESSED',
        cooldownBypassed: false,
      };
    }

    const severity: AlertSeverity =
      worst.tier === 'SEVERE' ? 'severe' : worst.tier === 'HIGH' ? 'warning' : 'info';

    return {
      fire: true,
      eventType: 'risk_escalation',
      severity,
      checkpointSequence: worst.sequenceOrder,
      tier: worst.tier,
      score: worst.score,
      dedupeKey: keyFor('risk_escalation'),
      reason: cooldownActive && isNewSevere ? 'SEVERE_BYPASS' : tierRose ? 'TIER_RISE' : 'SCORE_RISE',
      cooldownBypassed: cooldownActive && isNewSevere,
    };
  }

  // --- Rule 4: improvement from HIGH/SEVERE to <= MODERATE ---------------
  const improved =
    previousRank !== null &&
    previousRank >= TIER_RANK.HIGH &&
    currentRank <= TIER_RANK.MODERATE;

  if (improved) {
    return {
      fire: true,
      eventType: 'risk_clear',
      // In-app info only; the delivery layer must not push or SMS this.
      severity: 'info',
      checkpointSequence: worst.sequenceOrder,
      tier: worst.tier,
      score: worst.score,
      dedupeKey: keyFor('risk_clear'),
      reason: 'IMPROVEMENT',
      cooldownBypassed: false,
    };
  }

  // --- No change ---------------------------------------------------------
  return {
    fire: false,
    eventType: null,
    severity: null,
    checkpointSequence: worst.sequenceOrder,
    tier: worst.tier,
    score: worst.score,
    dedupeKey: null,
    reason: 'NO_CHANGE',
    cooldownBypassed: false,
  };
}

/**
 * Channels an event should attempt, by event type and severity.
 * §12.5 rule 4: an improvement notice is in-app only, never push/SMS.
 */
export function channelsForEvent(
  eventType: AlertEventType,
  severity: AlertSeverity,
): Array<'in_app' | 'push' | 'email' | 'sms'> {
  if (eventType === 'risk_clear') return ['in_app'];
  if (severity === 'severe') return ['in_app', 'push', 'email', 'sms'];
  if (severity === 'warning') return ['in_app', 'push', 'email'];
  return ['in_app'];
}

/** Cooldown expiry to store after a firing decision. */
export function nextCooldownUntil(now: Date): Date {
  return new Date(now.getTime() + MONITORING_PARAMETERS.alertCooldownMinutes * 60_000);
}
