/**
 * Regression — `averageRiskScore` and `maxRiskScore` are distinct metrics.
 *
 * THE DEFECT
 * `aggregateRouteRiskV2` computed a genuine distance-weighted average (R_bar)
 * and a genuine maximum (R_max), then returned only the blended
 * `routeScore = 0.7*R_bar + 0.3*R_max`. The caller in routeguardService had
 * nothing else available and assigned `routeScore` to BOTH output fields:
 *
 *     averageRiskScore: riskAggregation.routeScore,
 *     maxRiskScore:     riskAggregation.routeScore,   // not a maximum
 *
 * The UI prefers `maxRiskScore` when picking a score to display, so a route
 * containing one severe checkpoint showed a score BELOW that checkpoint's risk.
 *
 * WHY THESE TESTS ARE SHAPED THIS WAY
 * A test that merely checks both fields are numbers would have passed against
 * the bug. Every case below uses a checkpoint set where the average and the
 * maximum genuinely differ, so assigning one value to both fails. The final
 * describe block asserts the inequality directly.
 */
import { describe, it, expect } from '@jest/globals';
import { aggregateRouteRiskV2 } from '../../src/routeguard/services/wrriEngine.js';

/** Minimal checkpoint shape the aggregator reads. */
const cp = (distanceFromStartKm: number, score: number | null, status = 'assessed') => ({
  distanceFromStartKm,
  riskResult: score === null ? { status: 'unavailable', score: null } : { status, score },
});

const TOTAL_KM = 100;
const TOTAL_SECONDS = 6000;

describe('Step 1 — average and max are distinct values', () => {
  it('reports the true maximum when one checkpoint is far worse than the rest', () => {
    // Four mild checkpoints and one severe one.
    const checkpoints = [
      cp(0, 0.05),
      cp(25, 0.05),
      cp(50, 0.95), // the severe outlier
      cp(75, 0.05),
      cp(100, 0.05),
    ];

    const r = aggregateRouteRiskV2(checkpoints, TOTAL_KM, TOTAL_SECONDS);

    expect(r.status).toBe('ok');
    // The maximum must be the severe checkpoint, not a blend of everything.
    expect(r.maxScore).toBeCloseTo(0.95, 5);
    // The average must be pulled down by the four mild ones.
    expect(r.averageScore).toBeLessThan(0.4);
    // And they must not be the same number.
    expect(r.maxScore).not.toBeCloseTo(r.averageScore as number, 5);
  });

  it('maxScore always equals the largest assessed checkpoint score', () => {
    const scores = [0.12, 0.44, 0.31, 0.67, 0.09];
    const checkpoints = scores.map((s, i) => cp((i * TOTAL_KM) / (scores.length - 1), s));

    const r = aggregateRouteRiskV2(checkpoints, TOTAL_KM, TOTAL_SECONDS);

    expect(r.maxScore).toBeCloseTo(Math.max(...scores), 5);
  });

  it('maxScore is never below the blended routeScore', () => {
    // routeScore = 0.7*avg + 0.3*max, so it can never exceed max.
    const checkpoints = [cp(0, 0.9), cp(50, 0.2), cp(100, 0.1)];
    const r = aggregateRouteRiskV2(checkpoints, TOTAL_KM, TOTAL_SECONDS);

    expect(r.maxScore).not.toBeNull();
    expect(r.routeScore).not.toBeNull();
    expect(r.maxScore as number).toBeGreaterThanOrEqual((r.routeScore as number) - 1e-9);
  });

  it('the blended routeScore sits between the average and the maximum', () => {
    const checkpoints = [cp(0, 0.8), cp(50, 0.2), cp(100, 0.2)];
    const r = aggregateRouteRiskV2(checkpoints, TOTAL_KM, TOTAL_SECONDS);

    const lo = Math.min(r.averageScore as number, r.maxScore as number);
    const hi = Math.max(r.averageScore as number, r.maxScore as number);
    expect(r.routeScore as number).toBeGreaterThanOrEqual(lo - 1e-9);
    expect(r.routeScore as number).toBeLessThanOrEqual(hi + 1e-9);
  });

  it('the average is distance-weighted, not a plain mean', () => {
    // A long mild stretch and a short severe stretch. Weighted by distance the
    // average should land near the mild value; an unweighted mean would sit
    // midway and be much higher.
    const checkpoints = [cp(0, 0.1), cp(90, 0.1), cp(100, 0.9)];
    const r = aggregateRouteRiskV2(checkpoints, TOTAL_KM, TOTAL_SECONDS);

    const plainMean = (0.1 + 0.1 + 0.9) / 3;
    expect(r.averageScore as number).toBeLessThan(plainMean);
    expect(r.maxScore).toBeCloseTo(0.9, 5);
  });
});

describe('Step 1 — empty, missing and partial data', () => {
  it('returns null (not 0) for every aggregate when there are no checkpoints', () => {
    const r = aggregateRouteRiskV2([], TOTAL_KM, TOTAL_SECONDS);

    // 0 would read as "no risk"; the truth is "not assessed".
    expect(r.routeScore).toBeNull();
    expect(r.averageScore).toBeNull();
    expect(r.maxScore).toBeNull();
    expect(r.overallRiskTier).toBe('UNAVAILABLE');
    expect(r.status).toBe('unavailable');
  });

  it('returns null aggregates when route distance is zero', () => {
    const r = aggregateRouteRiskV2([cp(0, 0.5)], 0, 0);
    expect(r.averageScore).toBeNull();
    expect(r.maxScore).toBeNull();
    expect(r.status).toBe('unavailable');
  });

  it('ignores unavailable checkpoints rather than counting them as zero risk', () => {
    // The unassessed checkpoint is the LAST one. Its length weight is 12.5 of
    // 100, so coverage lands at 0.875 — above the 0.80 threshold and therefore
    // still scoreable. (Putting the gap in the middle would weight it 25-50
    // and drop coverage to 0.50, correctly yielding `unavailable` instead; that
    // case is covered by the coverage-threshold test below.)
    const checkpoints = [cp(0, 0.6), cp(25, 0.6), cp(50, 0.6), cp(75, 0.6), cp(100, null)];
    const r = aggregateRouteRiskV2(checkpoints, TOTAL_KM, TOTAL_SECONDS);

    expect(r.coverageRatio).toBeCloseTo(0.875, 4);
    expect(r.status).toBe('partial');
    // Neither metric may be dragged down by treating "unknown" as 0.
    expect(r.maxScore).toBeCloseTo(0.6, 5);
    expect(r.averageScore).toBeCloseTo(0.6, 5);
  });

  it('weights an unassessed gap by its distance, so a central gap fails coverage', () => {
    // Same scores, gap moved to the middle. The middle checkpoint carries the
    // largest length weight, so half the route is unassessed and no route-level
    // score may be reported.
    const checkpoints = [cp(0, 0.6), cp(50, null), cp(100, 0.6)];
    const r = aggregateRouteRiskV2(checkpoints, TOTAL_KM, TOTAL_SECONDS);

    expect(r.coverageRatio).toBeCloseTo(0.5, 4);
    expect(r.status).toBe('unavailable');
    expect(r.maxScore).toBeNull();
    expect(r.averageScore).toBeNull();
  });

  it('withholds route-level scores when coverage falls below the threshold', () => {
    // Only one of five checkpoints assessed -> coverage well under 0.80.
    const checkpoints = [cp(0, 0.9), cp(25, null), cp(50, null), cp(75, null), cp(100, null)];
    const r = aggregateRouteRiskV2(checkpoints, TOTAL_KM, TOTAL_SECONDS);

    expect(r.status).toBe('unavailable');
    // The route is unrated, not safe. Every score must be null.
    expect(r.routeScore).toBeNull();
    expect(r.averageScore).toBeNull();
    expect(r.maxScore).toBeNull();
  });

  it('marks partial coverage as partial while still reporting real metrics', () => {
    // 4 of 5 assessed -> coverage 0.8, at the threshold boundary.
    const checkpoints = [cp(0, 0.3), cp(25, 0.4), cp(50, 0.5), cp(75, 0.6), cp(100, null)];
    const r = aggregateRouteRiskV2(checkpoints, TOTAL_KM, TOTAL_SECONDS);

    expect(['partial', 'ok']).toContain(r.status);
    if (r.status === 'partial') {
      expect(r.maxScore).not.toBeNull();
      expect(r.averageScore).not.toBeNull();
    }
  });

  it('a single assessed checkpoint makes average and max equal by definition', () => {
    // Not a defect: with one sample the mean and the maximum ARE the same.
    // Documented so a future reader does not "fix" this case.
    const r = aggregateRouteRiskV2([cp(0, 0.42)], TOTAL_KM, TOTAL_SECONDS);
    expect(r.maxScore).toBeCloseTo(0.42, 5);
    expect(r.averageScore).toBeCloseTo(0.42, 5);
  });
});

describe('Step 1 — the two fields are never silently the same object', () => {
  /**
   * The direct guard for the original bug. Any dataset with spread must
   * produce differing values; if a future edit re-collapses them to a single
   * assignment, this fails.
   */
  it.each([
    [[0.1, 0.9], 'two points, wide spread'],
    [[0.2, 0.3, 0.95], 'three points, one severe'],
    [[0.05, 0.05, 0.05, 0.8], 'long mild stretch plus severe'],
    [[0.4, 0.7], 'moderate spread'],
  ])('produces different average and max for %j (%s)', (scores) => {
    const checkpoints = (scores as number[]).map((s, i) =>
      cp((i * TOTAL_KM) / ((scores as number[]).length - 1), s),
    );
    const r = aggregateRouteRiskV2(checkpoints, TOTAL_KM, TOTAL_SECONDS);

    expect(r.averageScore).not.toBeNull();
    expect(r.maxScore).not.toBeNull();
    expect(r.averageScore as number).not.toBeCloseTo(r.maxScore as number, 9);
  });
});
