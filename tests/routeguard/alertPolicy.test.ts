/**
 * Stage 3 — alert policy engine. PURE unit tests, no I/O, no database.
 *
 * Every expectation here cites the rule it enforces from
 * `RouteGuard_AI_Complete_Implementation_Blueprint copy.md` §12.5.
 */
import { describe, it, expect } from '@jest/globals';
import {
  decideAlert,
  buildDedupeKey,
  runBucket,
  channelsForEvent,
  worstUpcoming,
  tierRank,
  type CheckpointRiskInput,
  type AlertPolicyInput,
} from '../../src/routeguard/services/alertPolicy.js';
import { MONITORING_PARAMETERS } from '@weatheriq/shared';

const AT = new Date('2026-10-26T12:00:00Z');

function input(over: Partial<AlertPolicyInput> = {}): AlertPolicyInput {
  return {
    tripId: 1,
    upcomingCheckpoints: [{ sequenceOrder: 1, score: 0.3, tier: 'MODERATE' }],
    lastAlertTier: null,
    lastAlertScore: null,
    cooldownUntil: null,
    now: AT,
    ...over,
  };
}

describe('Stage 3 — §12.5 rule 1: tier rise alerts', () => {
  it('MODERATE -> HIGH fires', () => {
    const d = decideAlert(
      input({
        upcomingCheckpoints: [{ sequenceOrder: 2, score: 0.6, tier: 'HIGH' }],
        lastAlertTier: 'MODERATE',
        lastAlertScore: 0.4,
      }),
    );
    expect(d.fire).toBe(true);
    expect(d.eventType).toBe('risk_escalation');
    expect(d.reason).toBe('TIER_RISE');
    expect(d.severity).toBe('warning');
  });

  it('LOW -> SEVERE fires as severe', () => {
    const d = decideAlert(
      input({
        upcomingCheckpoints: [{ sequenceOrder: 3, score: 0.9, tier: 'SEVERE' }],
        lastAlertTier: 'LOW',
      }),
    );
    expect(d.fire).toBe(true);
    expect(d.severity).toBe('severe');
  });

  it('a first-ever assessment alerts, having no prior tier', () => {
    const d = decideAlert(input({ lastAlertTier: null }));
    expect(d.fire).toBe(true);
    expect(d.reason).toBe('TIER_RISE');
  });
});

describe('Stage 3 — §12.5 rule 2: same-tier score rise >= 0.15', () => {
  it('fires when the rise reaches the threshold', () => {
    const d = decideAlert(
      input({
        upcomingCheckpoints: [{ sequenceOrder: 1, score: 0.55, tier: 'HIGH' }],
        lastAlertTier: 'HIGH',
        lastAlertScore: 0.4,
      }),
    );
    expect(d.fire).toBe(true);
    expect(d.reason).toBe('SCORE_RISE');
  });

  it('does not fire below the threshold', () => {
    const d = decideAlert(
      input({
        upcomingCheckpoints: [{ sequenceOrder: 1, score: 0.5, tier: 'HIGH' }],
        lastAlertTier: 'HIGH',
        lastAlertScore: 0.4,
      }),
    );
    expect(d.fire).toBe(false);
    expect(d.reason).toBe('NO_CHANGE');
  });

  it('uses exactly the 0.15 constant from the specification', () => {
    expect(MONITORING_PARAMETERS.meaningfulScoreRiseThreshold).toBe(0.15);
  });
});

describe('Stage 3 — §12.5: unchanged risk is suppressed', () => {
  it('identical tier and score produces no event', () => {
    const d = decideAlert(
      input({
        upcomingCheckpoints: [{ sequenceOrder: 1, score: 0.4, tier: 'HIGH' }],
        lastAlertTier: 'HIGH',
        lastAlertScore: 0.4,
      }),
    );
    expect(d.fire).toBe(false);
    expect(d.eventType).toBeNull();
    expect(d.dedupeKey).toBeNull();
    expect(d.reason).toBe('NO_CHANGE');
  });

  it('a lower score in the same tier produces no event', () => {
    const d = decideAlert(
      input({
        upcomingCheckpoints: [{ sequenceOrder: 1, score: 0.3, tier: 'HIGH' }],
        lastAlertTier: 'HIGH',
        lastAlertScore: 0.5,
      }),
    );
    expect(d.fire).toBe(false);
  });
});

describe('Stage 3 — §12.5 rule 5: cooldown and SEVERE bypass', () => {
  const cooldownActive = new Date(AT.getTime() + 5 * 60_000);

  it('suppresses a tier rise while the cooldown is active', () => {
    const d = decideAlert(
      input({
        upcomingCheckpoints: [{ sequenceOrder: 2, score: 0.6, tier: 'HIGH' }],
        lastAlertTier: 'MODERATE',
        cooldownUntil: cooldownActive,
      }),
    );
    expect(d.fire).toBe(false);
    expect(d.reason).toBe('COOLDOWN_SUPPRESSED');
    expect(d.dedupeKey).toBeNull();
  });

  it('a NEW SEVERE bypasses the cooldown', () => {
    const d = decideAlert(
      input({
        upcomingCheckpoints: [{ sequenceOrder: 4, score: 0.92, tier: 'SEVERE' }],
        lastAlertTier: 'MODERATE',
        cooldownUntil: cooldownActive,
      }),
    );
    expect(d.fire).toBe(true);
    expect(d.reason).toBe('SEVERE_BYPASS');
    expect(d.cooldownBypassed).toBe(true);
    expect(d.severity).toBe('severe');
  });

  it('a repeat SEVERE does NOT bypass the cooldown', () => {
    // Already at SEVERE means this is not a NEW severe checkpoint.
    const d = decideAlert(
      input({
        upcomingCheckpoints: [{ sequenceOrder: 4, score: 0.93, tier: 'SEVERE' }],
        lastAlertTier: 'SEVERE',
        lastAlertScore: 0.75,
        cooldownUntil: cooldownActive,
      }),
    );
    expect(d.fire).toBe(false);
    expect(d.reason).toBe('COOLDOWN_SUPPRESSED');
  });

  it('an expired cooldown does not suppress', () => {
    const d = decideAlert(
      input({
        upcomingCheckpoints: [{ sequenceOrder: 2, score: 0.6, tier: 'HIGH' }],
        lastAlertTier: 'MODERATE',
        cooldownUntil: new Date(AT.getTime() - 60_000),
      }),
    );
    expect(d.fire).toBe(true);
    expect(d.cooldownBypassed).toBe(false);
  });

  it('uses the 15-minute cooldown from the specification', () => {
    expect(MONITORING_PARAMETERS.alertCooldownMinutes).toBe(15);
  });
});

describe('Stage 3 — §12.5 rule 4: improvement produces an in-app clear', () => {
  it('HIGH -> MODERATE fires risk_clear as info', () => {
    const d = decideAlert(
      input({
        upcomingCheckpoints: [{ sequenceOrder: 1, score: 0.35, tier: 'MODERATE' }],
        lastAlertTier: 'HIGH',
        lastAlertScore: 0.6,
      }),
    );
    expect(d.fire).toBe(true);
    expect(d.eventType).toBe('risk_clear');
    expect(d.severity).toBe('info');
    expect(d.reason).toBe('IMPROVEMENT');
  });

  it('SEVERE -> LOW also clears', () => {
    const d = decideAlert(
      input({
        upcomingCheckpoints: [{ sequenceOrder: 1, score: 0.1, tier: 'LOW' }],
        lastAlertTier: 'SEVERE',
      }),
    );
    expect(d.eventType).toBe('risk_clear');
  });

  it('MODERATE -> LOW is not an improvement worth an event', () => {
    const d = decideAlert(
      input({
        upcomingCheckpoints: [{ sequenceOrder: 1, score: 0.1, tier: 'LOW' }],
        lastAlertTier: 'MODERATE',
      }),
    );
    expect(d.fire).toBe(false);
  });

  it('a risk_clear is delivered in-app only, never pushed or texted', () => {
    expect(channelsForEvent('risk_clear', 'info')).toEqual(['in_app']);
  });
});

describe('Stage 3 — UNAVAILABLE weather is never treated as safe', () => {
  it('an all-unavailable set fires nothing and reports why', () => {
    const d = decideAlert(
      input({
        upcomingCheckpoints: [
          { sequenceOrder: 1, score: null, tier: 'UNAVAILABLE' },
          { sequenceOrder: 2, score: null, tier: 'UNAVAILABLE' },
        ],
        lastAlertTier: 'HIGH',
      }),
    );
    expect(d.fire).toBe(false);
    expect(d.reason).toBe('ALL_UNAVAILABLE');
  });

  it('unavailable checkpoints are skipped, not ranked as lowest risk', () => {
    const worst = worstUpcoming([
      { sequenceOrder: 1, score: null, tier: 'UNAVAILABLE' },
      { sequenceOrder: 2, score: 0.6, tier: 'HIGH' },
    ]);
    expect(worst?.sequenceOrder).toBe(2);
  });

  it('a null score is never ranked as LOW', () => {
    expect(tierRank('UNAVAILABLE')).toBeNull();
    const worst = worstUpcoming([
      { sequenceOrder: 1, score: null, tier: 'LOW' },
      { sequenceOrder: 2, score: 0.2, tier: 'MODERATE' },
    ]);
    // Only the scored MODERATE counts.
    expect(worst?.sequenceOrder).toBe(2);
  });

  it('no upcoming checkpoints fires nothing', () => {
    const d = decideAlert(input({ upcomingCheckpoints: [] }));
    expect(d.fire).toBe(false);
    expect(d.reason).toBe('NO_UPCOMING_CHECKPOINTS');
  });
});

describe('Stage 3 — §12.5: deterministic dedupe keys', () => {
  it('matches the documented shape {tripId}:{eventType}:{seq}:{tier}:{bucket}', () => {
    const key = buildDedupeKey(7, 'risk_escalation', 3, 'HIGH', 12345);
    expect(key).toBe('7:risk_escalation:3:HIGH:12345');
  });

  it('is identical for two calls in the same run bucket', () => {
    const a = buildDedupeKey(7, 'risk_escalation', 3, 'HIGH', runBucket(AT));
    const b = buildDedupeKey(
      7,
      'risk_escalation',
      3,
      'HIGH',
      runBucket(new Date(AT.getTime() + 60_000)),
    );
    // Same 10-minute window => same key => the UNIQUE index rejects the retry.
    expect(a).toBe(b);
  });

  it('differs once the run bucket advances', () => {
    const a = buildDedupeKey(7, 'risk_escalation', 3, 'HIGH', runBucket(AT));
    const b = buildDedupeKey(
      7,
      'risk_escalation',
      3,
      'HIGH',
      runBucket(new Date(AT.getTime() + 11 * 60_000)),
    );
    expect(a).not.toBe(b);
  });

  it('differs per checkpoint and per tier', () => {
    expect(buildDedupeKey(1, 'risk_escalation', 1, 'HIGH', 5)).not.toBe(
      buildDedupeKey(1, 'risk_escalation', 2, 'HIGH', 5),
    );
    expect(buildDedupeKey(1, 'risk_escalation', 1, 'HIGH', 5)).not.toBe(
      buildDedupeKey(1, 'risk_escalation', 1, 'SEVERE', 5),
    );
  });

  it('the emitted key uses the 10-minute bucket from the specification', () => {
    const d = decideAlert(
      input({
        upcomingCheckpoints: [{ sequenceOrder: 3, score: 0.9, tier: 'SEVERE' }],
        lastAlertTier: 'LOW',
      }),
    );
    const expected = buildDedupeKey(1, 'risk_escalation', 3, 'SEVERE', runBucket(AT));
    expect(d.dedupeKey).toBe(expected);
    expect(MONITORING_PARAMETERS.monitorIntervalMinutes).toBe(10);
  });
});

describe('Stage 3 — channel routing by severity', () => {
  it('severe reaches every channel', () => {
    expect(channelsForEvent('risk_escalation', 'severe')).toEqual([
      'in_app',
      'push',
      'email',
      'sms',
    ]);
  });

  it('info escalations stay in-app', () => {
    expect(channelsForEvent('risk_escalation', 'info')).toEqual(['in_app']);
  });

  it('warning reaches in-app, push and email but not sms', () => {
    expect(channelsForEvent('risk_escalation', 'warning')).toEqual([
      'in_app',
      'push',
      'email',
    ]);
  });
});
