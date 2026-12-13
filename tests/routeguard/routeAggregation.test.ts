import {
  aggregateRouteRiskV2,
  CheckpointAggregationItem,
  WRRIv2Result,
} from '../../src/routeguard/services/wrriEngine.js';

function mockRisk(score: number | null, status: 'ok' | 'partial' | 'unavailable' = 'ok'): WRRIv2Result {
  return {
    score,
    tier: score === null ? 'UNAVAILABLE' : score > 0.75 ? 'SEVERE' : score > 0.50 ? 'HIGH' : score > 0.25 ? 'MODERATE' : 'LOW',
    color: '#000',
    status,
    completeness: status === 'ok' ? 'complete' : status === 'partial' ? 'partial' : 'unavailable',
    coverageRatio: status === 'ok' ? 1.0 : status === 'partial' ? 0.9 : 0,
    primaryHazard: 'none',
    missingFactors: [],
    invalidFactors: [],
    model_version: 'wrri-v2',
  };
}

describe('Authoritative Route Aggregation & Exposure Tests (Blueprint §11.5)', () => {
  test('Blueprint §11.5 Worked Example: 0, 50, 100 km with R = 0.100, 0.736, 0.200 yields R_route = 0.5310 HIGH and exposure 50 km', () => {
    const checkpoints: CheckpointAggregationItem[] = [
      { distanceFromStartKm: 0, durationFromStartSeconds: 0, riskResult: mockRisk(0.100) },
      { distanceFromStartKm: 50, durationFromStartSeconds: 1800, riskResult: mockRisk(0.736) },
      { distanceFromStartKm: 100, durationFromStartSeconds: 3600, riskResult: mockRisk(0.200) },
    ];

    const res = aggregateRouteRiskV2(checkpoints, 100, 3600);

    // l_0 = (50 - 0)/2 = 25
    // l_1 = (100 - 0)/2 = 50
    // l_2 = (100 - 50)/2 = 25
    expect(res.weights).toEqual([25, 50, 25]);
    expect(res.weights.reduce((a, b) => a + b, 0)).toBe(100);

    // tau_0 = (1800 - 0)/2 = 900
    // tau_1 = (3600 - 0)/2 = 1800
    // tau_2 = (3600 - 1800)/2 = 900
    expect(res.durationWeights).toEqual([900, 1800, 900]);
    expect(res.durationWeights.reduce((a, b) => a + b, 0)).toBe(3600);

    // R_bar = (0.100*25 + 0.736*50 + 0.200*25) / 100 = (2.5 + 36.8 + 5.0) / 100 = 44.3 / 100 = 0.4430
    // R_max = 0.736
    // R_route = 0.7 * 0.443 + 0.3 * 0.736 = 0.3101 + 0.2208 = 0.5309 -> 0.531
    expect(res.routeScore).toBeCloseTo(0.5310, 3);
    expect(res.overallRiskTier).toBe('HIGH');
    expect(res.status).toBe('ok');
    expect(res.coverageRatio).toBe(1.0);
    expect(res.kmHighOrWorse).toBe(50); // checkpoint 1 has score 0.736 > 0.50
    expect(res.minutesHighOrWorse).toBe(1800 / 60); // 30 minutes
  });

  test('Telescoping weights mathematically sum to exact distance and duration across uneven spacing', () => {
    const checkpoints: CheckpointAggregationItem[] = [
      { distanceFromStartKm: 0, durationFromStartSeconds: 0, riskResult: mockRisk(0.2) },
      { distanceFromStartKm: 12, durationFromStartSeconds: 500, riskResult: mockRisk(0.3) },
      { distanceFromStartKm: 45, durationFromStartSeconds: 2100, riskResult: mockRisk(0.15) },
      { distanceFromStartKm: 110, durationFromStartSeconds: 4800, riskResult: mockRisk(0.4) },
      { distanceFromStartKm: 150, durationFromStartSeconds: 6500, riskResult: mockRisk(0.1) },
    ];

    const totalDist = 150;
    const totalDur = 6500;
    const res = aggregateRouteRiskV2(checkpoints, totalDist, totalDur);

    const sumL = res.weights.reduce((a, b) => a + b, 0);
    const sumTau = res.durationWeights.reduce((a, b) => a + b, 0);

    expect(sumL).toBeCloseTo(totalDist, 6);
    expect(sumTau).toBeCloseTo(totalDur, 6);
  });

  test('Coverage boundaries: coverage < 0.80 returns UNAVAILABLE, 0.80..1.00 returns PARTIAL, 1.00 returns OK', () => {
    // 5 equidistant segments of 20km each (total 100km, l_j = [10, 20, 20, 20, 20, 10])
    // Checkpoints at 0, 20, 40, 60, 80, 100
    // l = [10, 20, 20, 20, 20, 10]
    const makeCheckpoints = (unavailableIndices: number[]): CheckpointAggregationItem[] => [
      { distanceFromStartKm: 0, durationFromStartSeconds: 0, riskResult: unavailableIndices.includes(0) ? mockRisk(null, 'unavailable') : mockRisk(0.2) },
      { distanceFromStartKm: 20, durationFromStartSeconds: 720, riskResult: unavailableIndices.includes(1) ? mockRisk(null, 'unavailable') : mockRisk(0.2) },
      { distanceFromStartKm: 40, durationFromStartSeconds: 1440, riskResult: unavailableIndices.includes(2) ? mockRisk(null, 'unavailable') : mockRisk(0.2) },
      { distanceFromStartKm: 60, durationFromStartSeconds: 2160, riskResult: unavailableIndices.includes(3) ? mockRisk(null, 'unavailable') : mockRisk(0.2) },
      { distanceFromStartKm: 80, durationFromStartSeconds: 2880, riskResult: unavailableIndices.includes(4) ? mockRisk(null, 'unavailable') : mockRisk(0.2) },
      { distanceFromStartKm: 100, durationFromStartSeconds: 3600, riskResult: unavailableIndices.includes(5) ? mockRisk(null, 'unavailable') : mockRisk(0.2) },
    ];

    // Case 1: 100% coverage
    const res100 = aggregateRouteRiskV2(makeCheckpoints([]), 100, 3600);
    expect(res100.status).toBe('ok');
    expect(res100.coverageRatio).toBe(1.0);
    expect(res100.routeScore).not.toBeNull();

    // Case 2: Drop checkpoint 1 (l_1 = 20km). Assessed = 80km -> coverage = 0.8000 -> PARTIAL
    const res80 = aggregateRouteRiskV2(makeCheckpoints([1]), 100, 3600);
    expect(res80.status).toBe('partial');
    expect(res80.coverageRatio).toBeCloseTo(0.8000, 3);
    expect(res80.routeScore).not.toBeNull();

    // Case 3: Drop checkpoint 1 and checkpoint 0 (l_1 + l_0 = 30km). Assessed = 70km -> coverage = 0.7000 < 0.80 -> UNAVAILABLE
    const res70 = aggregateRouteRiskV2(makeCheckpoints([0, 1]), 100, 3600);
    expect(res70.status).toBe('unavailable');
    expect(res70.coverageRatio).toBeCloseTo(0.7000, 3);
    expect(res70.routeScore).toBeNull();
    expect(res70.overallRiskTier).toBe('UNAVAILABLE');
  });
});
