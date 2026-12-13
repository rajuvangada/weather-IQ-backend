import {
  rankCandidateRoutes,
  computeMultiObjectiveScore,
  RouteRankerInputRoute,
} from '../../src/routeguard/services/routeRanker.js';

function makeRoute(
  id: string,
  durationMinutes: number,
  distanceKm: number,
  riskScore: number,
  coverage: number = 1.0,
  leadHours?: number
): RouteRankerInputRoute {
  return {
    id,
    name: `Route ${id}`,
    summary: `Via Highway ${id}`,
    isRecommended: false,
    totalDurationMinutes: durationMinutes,
    totalDistanceKm: distanceKm,
    departureTime: new Date().toISOString(),
    estimatedArrivalTime: new Date(Date.now() + durationMinutes * 60000).toISOString(),
    overallRiskTier: riskScore > 0.75 ? 'SEVERE' : riskScore > 0.50 ? 'HIGH' : riskScore > 0.25 ? 'MODERATE' : 'LOW',
    overallRiskScore: riskScore,
    overallRiskColor: '#000',
    weatherCoverage: coverage,
    weatherStatus: coverage >= 1.0 ? 'ok' : coverage >= 0.80 ? 'partial' : 'unavailable',
    leadHours: leadHours ?? durationMinutes / 60,
    geometry: [[12.0, 77.0], [13.0, 78.0]],
    checkpoints: [
      {
        id: `${id}-0`,
        index: 0,
        coordinate: { lat: 12.0, lon: 77.0 },
        distanceFromStartKm: 0,
        segmentDistanceKm: 0,
        estimatedArrivalTime: new Date().toISOString(),
        etaMethod: 'step_duration',
        weather: {
          status: 'available',
          source: 'openweathermap',
          kind: 'forecast',
          isStale: false,
          cacheStatus: 'live',
          cacheAgeSeconds: 0,
          precipitationRateMmH: 0,
          windSpeedMS: 5,
          visibilityMeters: 10000,
          airTemperature2mC: 25,
          pressureDelta3hHpa: 0,
          condition: 'Clear',
          description: 'clear sky',
        },
        risk: {
          score: riskScore,
          tier: 'LOW',
          color: '#22C55E',
          completeness: 'complete',
          coverageRatio: 1.0,
          missingFactors: [],
          invalidFactors: [],
          model_version: 'wrri-v2',
        },
      },
    ],
  };
}

describe('Authoritative Route Ranker Tests (Blueprint §11.6 - §11.7)', () => {
  test('Vector V9: Full formula with U(r) yields Route A = 0.8129 and Route B = 0.6680; Route B wins', () => {
    // Route A: 120 min, 100 km, R = 0.75, lead = 2.0 h
    // Route B: 135 min, 110 km, R = 0.15, lead = 2.25 h
    const routeA = makeRoute('A', 120, 100, 0.75, 1.0, 2.0);
    const routeB = makeRoute('B', 135, 110, 0.15, 1.0, 2.25);

    const scoreA = computeMultiObjectiveScore(120, 100, 0.75, 120, 100, 2.0);
    const scoreB = computeMultiObjectiveScore(135, 110, 0.15, 120, 100, 2.25);

    // Score(A) = 0.40(1) + 0.15(1) + 0.35(0.75) + 0.10*(0.05 * 2/24) = 0.40 + 0.15 + 0.2625 + 0.0004167 = 0.812917
    expect(scoreA).toBeCloseTo(0.8129, 3);
    // Score(B) = 0.40(135/120) + 0.15(110/100) + 0.35(0.15) + 0.10*(0.05 * 2.25/24) = 0.45 + 0.165 + 0.0525 + 0.0004688 = 0.667969
    expect(scoreB).toBeCloseTo(0.6680, 3);

    const plan = rankCandidateRoutes([routeA, routeB]);
    expect(plan.rankingStatus).toBe('ok');
    expect(plan.routes[0].id).toBe('B');
    expect(plan.routes[1].id).toBe('A');
    expect(plan.recommendedRouteId).toBe('B');
    expect(plan.routes[0].isRecommended).toBe(true);
    expect(plan.rankingReasonCode).toBe('WEATHER_SAFE_ALTERNATIVE');
  });

  test('Vector V9 Baseline (U = 0) yields Score(A) = 0.8125 and Score(B) = 0.6675', () => {
    const scoreA0 = computeMultiObjectiveScore(120, 100, 0.75, 120, 100, 0);
    const scoreB0 = computeMultiObjectiveScore(135, 110, 0.15, 120, 100, 0);

    expect(scoreA0).toBeCloseTo(0.8125, 4);
    expect(scoreB0).toBeCloseTo(0.6675, 4);
  });

  test('Suppresses recommendation when score advantage is within 0.03 margin (TOO_CLOSE_TO_CALL)', () => {
    // Route 1 (fastest): 100 min, 100 km, R = 0.30 -> Score = 0.40(1) + 0.15(1) + 0.35(0.30) = 0.655
    // Route 2: 102 min, 101 km, R = 0.25 -> Score = 0.40(1.02) + 0.15(1.01) + 0.35(0.25) = 0.408 + 0.1515 + 0.0875 = 0.647
    // Difference is 0.655 - 0.647 = 0.008 < 0.030 margin
    const r1 = makeRoute('1', 100, 100, 0.30, 1.0, 0);
    const r2 = makeRoute('2', 102, 101, 0.25, 1.0, 0);

    const plan = rankCandidateRoutes([r1, r2]);
    expect(plan.recommendedRouteId).toBeNull();
    expect(plan.rankingReasonCode).toBe('TOO_CLOSE_TO_CALL');
    expect(plan.routes[0].isRecommended).toBe(false);
  });

  test('Suppresses recommendation when alternative extra duration exceeds 25% (unless fastest is SEVERE)', () => {
    // Fastest has HIGH risk (not SEVERE)
    // Alternative adds 30% duration (+30 mins over 100 mins)
    const rFast = makeRoute('fast', 100, 100, 0.70, 1.0, 0); // HIGH
    const rLong = makeRoute('long', 130, 140, 0.10, 1.0, 0); // adds 30% time

    const plan = rankCandidateRoutes([rFast, rLong]);
    expect(plan.recommendedRouteId).toBeNull();
    expect(plan.rankingReasonCode).toBe('EXCEEDS_DURATION_BUDGET');
    expect(plan.routes[0].isRecommended).toBe(false);
  });

  test('Permits recommendation beyond 25% duration budget if fastest route has SEVERE risk', () => {
    const rSevere = makeRoute('severe', 100, 100, 0.85, 1.0, 0); // SEVERE
    const rLongSafe = makeRoute('safe', 130, 120, 0.10, 1.0, 0); // adds 30% time but avoids severe hazard

    const plan = rankCandidateRoutes([rSevere, rLongSafe]);
    expect(plan.recommendedRouteId).toBe('safe');
    expect(plan.routes[0].isRecommended).toBe(true);
    expect(plan.rankingReasonCode).toBe('WEATHER_SAFE_ALTERNATIVE');
  });

  test('Blueprint §11.7: Invalidation on Unavailable Candidate retains all routes, sorts by duration, and sets ranking unavailable', () => {
    const r1 = makeRoute('1', 60, 50, 0.2, 1.0);
    const r2 = makeRoute('2', 75, 55, 0.1, 0.85); // partial
    const r3 = makeRoute('3', 90, 65, 0.5, 0.60); // < 0.80 coverage -> unavailable

    const plan = rankCandidateRoutes([r2, r3, r1]);

    expect(plan.rankingStatus).toBe('unavailable');
    expect(plan.rankingReasonCode).toBe('WEATHER_UNAVAILABLE');
    expect(plan.recommendedRouteId).toBeNull();

    // All 3 routes retained
    expect(plan.routes).toHaveLength(3);
    // Sorted strictly by duration
    expect(plan.routes[0].id).toBe('1');
    expect(plan.routes[1].id).toBe('2');
    expect(plan.routes[2].id).toBe('3');
    // None recommended
    expect(plan.routes.every((r) => !r.isRecommended)).toBe(true);
  });

  test('Partial route ceiling test: suppresses recommendation when ceiling advantage drops below 0.03', () => {
    // Route 1 (Fastest, full): 100 min, 100 km, R = 0.50
    // Score(1) = 0.40(1) + 0.15(1) + 0.35(0.50) = 0.40 + 0.15 + 0.175 = 0.725
    const r1 = makeRoute('1', 100, 100, 0.50, 1.0, 0);

    // Route 2 (Partial, 82% coverage): 105 min, 105 km, assessed R = 0.20
    // Assessed Score(2) = 0.40(1.05) + 0.15(1.05) + 0.35(0.20) = 0.420 + 0.1575 + 0.070 = 0.6475
    // Assessed advantage = 0.725 - 0.6475 = 0.0775 >= 0.03
    // But under ceiling (unassessed 18% bounded by 1.0):
    // R_ceiling = 0.7*(0.82*0.2 + 0.18*1.0) + 0.3*(1.0) = 0.7*(0.164 + 0.18) + 0.3 = 0.7*(0.344) + 0.3 = 0.2408 + 0.3 = 0.5408
    // Score_ceiling(2) = 0.40(1.05) + 0.15(1.05) + 0.35(0.5408) = 0.420 + 0.1575 + 0.18928 = 0.76678
    // Ceiling advantage = 0.725 - 0.76678 = -0.04178 < 0.03 -> SUPPRESSED
    const r2 = makeRoute('2', 105, 105, 0.20, 0.82, 0);

    const plan = rankCandidateRoutes([r1, r2]);
    expect(plan.recommendedRouteId).toBeNull();
    expect(plan.rankingReasonCode).toBe('UNASSESSED_CORRIDOR_UNCERTAINTY');
    expect(plan.routes[0].isRecommended).toBe(false);
  });

  describe('Interaction & Boundary Safety Rule Tests', () => {
    test('Boundary: Rank margin advantage of exactly >= 0.0300 recommends; < 0.0300 suppresses', () => {
      // Fastest: 100 min, 100 km, R = 0.50 -> Score = 0.40(1) + 0.15(1) + 0.35(0.50) = 0.725
      const r1 = makeRoute('1', 100, 100, 0.50, 1.0, 0);

      // Case A: Score = 0.6950 -> Advantage = 0.725 - 0.6950 = 0.0300 (exactly at margin)
      // To get Score = 0.6950 with 100 min, 100 km: 0.40(1) + 0.15(1) + 0.35(R) = 0.55 + 0.35*R = 0.6950 => 0.35*R = 0.1450 => R = 0.1450 / 0.35 = 0.4142857
      const rAtMargin = makeRoute('atMargin', 100, 100, 0.145 / 0.35, 1.0, 0);
      const planAtMargin = rankCandidateRoutes([r1, rAtMargin]);
      expect(planAtMargin.recommendedRouteId).toBe('atMargin');
      expect(planAtMargin.rankingReasonCode).toBe('WEATHER_SAFE_ALTERNATIVE');

      // Case B: Score = 0.6951 -> Advantage = 0.725 - 0.6951 = 0.0299 (< 0.0300 margin)
      const rBelowMargin = makeRoute('belowMargin', 100, 100, 0.1451 / 0.35, 1.0, 0);
      const planBelowMargin = rankCandidateRoutes([r1, rBelowMargin]);
      expect(planBelowMargin.recommendedRouteId).toBeNull();
      expect(planBelowMargin.rankingReasonCode).toBe('TOO_CLOSE_TO_CALL');
    });

    test('Boundary: Extra duration of exactly +25.0% is permitted; +25.1% is rejected', () => {
      // Fastest: 100 min, 100 km, R = 0.70 (HIGH)
      const rFast = makeRoute('fast', 100, 100, 0.70, 1.0, 0);

      // Case A: exactly 125 min (+25.0%), safe (R = 0.10)
      const rAtCap = makeRoute('atCap', 125, 100, 0.10, 1.0, 0);
      const planAtCap = rankCandidateRoutes([rFast, rAtCap]);
      expect(planAtCap.recommendedRouteId).toBe('atCap');
      expect(planAtCap.rankingReasonCode).toBe('WEATHER_SAFE_ALTERNATIVE');

      // Case B: 125.1 min (+25.1%), safe (R = 0.10)
      const rExceedCap = makeRoute('exceedCap', 125.1, 100, 0.10, 1.0, 0);
      const planExceedCap = rankCandidateRoutes([rFast, rExceedCap]);
      expect(planExceedCap.recommendedRouteId).toBeNull();
      expect(planExceedCap.rankingReasonCode).toBe('EXCEEDS_DURATION_BUDGET');
    });

    test('Partial route ceiling test: allows recommendation when ceiling score retains >= 0.03 advantage', () => {
      // Route 1 (Fastest): 100 min, 100 km, R = 0.70 -> Score = 0.40(1) + 0.15(1) + 0.35(0.70) = 0.795
      const r1 = makeRoute('1', 100, 100, 0.70, 1.0, 0);

      // Route 2 (Partial with 96% coverage, very low assessed risk R = 0.05, 102 min, 102 km):
      // Assessed Score(2) = 0.40(1.02) + 0.15(1.02) + 0.35(0.05) = 0.408 + 0.153 + 0.0175 = 0.5785
      // Under ceiling: R_ceiling = 0.7*(0.96*0.05 + 0.04*1.0) + 0.3*(1.0) = 0.7*(0.048 + 0.04) + 0.3 = 0.7*0.088 + 0.3 = 0.0616 + 0.3 = 0.3616
      // Score_ceiling(2) = 0.40(1.02) + 0.15(1.02) + 0.35(0.3616) = 0.561 + 0.12656 = 0.68756
      // Ceiling advantage = 0.795 - 0.68756 = 0.1074 >= 0.0300 -> PERMITTED
      const r2 = makeRoute('2', 102, 102, 0.05, 0.96, 0);

      const plan = rankCandidateRoutes([r1, r2]);
      expect(plan.recommendedRouteId).toBe('2');
      expect(plan.rankingReasonCode).toBe('WEATHER_SAFE_ALTERNATIVE');
    });
  });
});

