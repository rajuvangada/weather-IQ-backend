import { CHECKPOINT_SAMPLING } from '@weatheriq/shared';
import { Checkpoint, Coordinate } from '@weatheriq/shared';
import { OSRMRouteStep } from './osrmService.js';

/**
 * Haversine formula to compute great-circle distance between two coordinates in kilometers.
 */
export function haversineDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371; // Earth radius in kilometers
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export type SampledRouteCheckpoint = Checkpoint & {
  estimatedArrival: string;
  lat: number;
  lon: number;
  riskLevel: 'UNAVAILABLE';
  riskScore: null;
  riskColor: string;
};

/**
 * Samples a route geometry into discrete checkpoints spaced intervalKm apart,
 * deriving checkpoint arrival times from actual OSRM step durations.
 */
export function sampleRouteCheckpoints(
  geometry: [number, number][], // [lat, lon]
  totalDurationSeconds: number,
  departureTime: Date,
  intervalKm: number = CHECKPOINT_SAMPLING.DEFAULT_SPACING_KM,
  originName = 'Origin',
  destinationName = 'Destination',
  steps: OSRMRouteStep[] = []
): SampledRouteCheckpoint[] {
  if (!geometry || geometry.length === 0) {
    return [];
  }

  // Clamp interval between [4, 20] km per Blueprint §10
  const baseIntervalKm = Math.min(
    CHECKPOINT_SAMPLING.MAX_SPACING_KM,
    Math.max(CHECKPOINT_SAMPLING.MIN_SPACING_KM, intervalKm)
  );

  const unavailableWeather = {
    status: 'unavailable' as const,
    reason: 'Weather risk evaluation not requested for route preview',
    code: 'NOT_REQUESTED' as const,
    retryable: false,
  };

  const unavailableRisk = {
    score: null,
    tier: 'UNAVAILABLE' as const,
    color: '#94A3B8',
    completeness: 'unavailable' as const,
    coverageRatio: 0,
    missingFactors: [],
    invalidFactors: [],
    reason: 'WEATHER_NOT_REQUESTED',
  };

  if (geometry.length === 1) {
    return [
      {
        id: 'cp_0',
        index: 0,
        coordinate: {
          lat: geometry[0][0],
          lon: geometry[0][1],
          name: originName,
        },
        name: originName,
        distanceFromStartKm: 0,
        segmentDistanceKm: 0,
        estimatedArrivalTime: departureTime.toISOString(),
        estimatedArrival: departureTime.toISOString(),
        lat: geometry[0][0],
        lon: geometry[0][1],
        riskLevel: unavailableRisk.tier,
        riskScore: unavailableRisk.score,
        riskColor: unavailableRisk.color,
        etaMethod: 'step_duration',
        weather: unavailableWeather,
        risk: unavailableRisk,
      },
    ];
  }

  // 1. Calculate cumulative distances along coordinates (geometry vertices)
  const cumulativeDistances: number[] = [0];
  let totalKm = 0;

  for (let i = 1; i < geometry.length; i++) {
    const seg = haversineDistanceKm(
      geometry[i - 1][0],
      geometry[i - 1][1],
      geometry[i][0],
      geometry[i][1]
    );
    totalKm += seg;
    cumulativeDistances.push(totalKm);
  }

  // 2. Prepare step cumulative distances and elapsed times for step-duration interpolation
  const hasValidSteps =
    steps &&
    steps.length > 0 &&
    steps.some((s) => s.duration > 0 || s.distance > 0);

  const stepEndDistancesKm: number[] = [];
  const stepEndElapsedSeconds: number[] = [];
  let cumStepKm = 0;
  let cumStepSec = 0;

  if (hasValidSteps) {
    for (const step of steps) {
      cumStepKm += (step.distance || 0) / 1000;
      cumStepSec += step.duration || 0;
      stepEndDistancesKm.push(cumStepKm);
      stepEndElapsedSeconds.push(cumStepSec);
    }
  }

  /**
   * Helper to compute elapsed seconds at a given distance along route
   */
  const computeElapsedSecondsAtDistance = (targetDistanceKm: number): { seconds: number; method: 'step_duration' | 'linear' } => {
    if (targetDistanceKm <= 0) return { seconds: 0, method: 'step_duration' };
    if (targetDistanceKm >= totalKm) return { seconds: totalDurationSeconds, method: 'step_duration' };

    if (hasValidSteps && cumStepKm > 0) {
      // Find step encompassing targetDistanceKm
      // Normalise targetDistanceKm to step cumulative scale
      const scaledTargetKm = (targetDistanceKm / totalKm) * cumStepKm;

      let stepIdx = 0;
      while (stepIdx < stepEndDistancesKm.length && stepEndDistancesKm[stepIdx] < scaledTargetKm) {
        stepIdx++;
      }

      if (stepIdx >= stepEndDistancesKm.length) {
        return { seconds: totalDurationSeconds, method: 'step_duration' };
      }

      const prevDistKm = stepIdx === 0 ? 0 : stepEndDistancesKm[stepIdx - 1];
      const prevSec = stepIdx === 0 ? 0 : stepEndElapsedSeconds[stepIdx - 1];
      const currentStepDistKm = Math.max(0.0001, stepEndDistancesKm[stepIdx] - prevDistKm);
      const currentStepDurationSec = Math.max(0, stepEndElapsedSeconds[stepIdx] - prevSec);

      const fraction = Math.min(1.0, Math.max(0.0, (scaledTargetKm - prevDistKm) / currentStepDistKm));
      const elapsedSec = prevSec + fraction * currentStepDurationSec;
      return { seconds: Math.min(totalDurationSeconds, Math.max(0, elapsedSec)), method: 'step_duration' };
    }

    // Fallback: linear progress flagged accordingly
    const fraction = totalKm > 0 ? targetDistanceKm / totalKm : 0;
    return { seconds: fraction * totalDurationSeconds, method: 'linear' };
  };

  // 3. Determine target sampling distances (cap total checkpoints to 35 to prevent provider exhaustion)
  const MAX_TOTAL_CHECKPOINTS = 35;
  const maxIntermediateCount = MAX_TOTAL_CHECKPOINTS - 2; // reserve origin & destination
  const effectiveIntervalKm =
    totalKm > 0 && totalKm / baseIntervalKm > maxIntermediateCount
      ? totalKm / (maxIntermediateCount + 0.5)
      : baseIntervalKm;

  const targetDistances: number[] = [0]; // Origin anchor

  if (totalKm <= CHECKPOINT_SAMPLING.SHORT_ROUTE_THRESHOLD_KM) {
    // Short route: origin, midpoint, destination
    targetDistances.push(totalKm / 2);
  } else {
    // Multi-checkpoint route
    let currentDist = effectiveIntervalKm;
    while (currentDist < totalKm - effectiveIntervalKm * 0.4 && targetDistances.length <= maxIntermediateCount) {
      targetDistances.push(currentDist);
      currentDist += effectiveIntervalKm;
    }
  }
  targetDistances.push(totalKm); // Destination anchor

  // 4. Build checkpoints with strictly increasing distance and monotonic ETAs
  const checkpoints: SampledRouteCheckpoint[] = [];
  let lastActualDistance = 0;
  let lastElapsedSec = 0;

  targetDistances.forEach((targetDist, idx) => {
    // Find index in cumulativeDistances closest to targetDist
    let bestIdx = 0;
    let minDiff = Infinity;

    for (let i = 0; i < cumulativeDistances.length; i++) {
      const diff = Math.abs(cumulativeDistances[i] - targetDist);
      if (diff < minDiff) {
        minDiff = diff;
        bestIdx = i;
      }
    }

    // Origin and destination must use exact endpoints
    if (idx === 0) bestIdx = 0;
    if (idx === targetDistances.length - 1) bestIdx = geometry.length - 1;

    const point = geometry[bestIdx];
    let actualDistFromStart = cumulativeDistances[bestIdx];

    // Ensure strictly non-decreasing distance
    if (actualDistFromStart < lastActualDistance) {
      actualDistFromStart = lastActualDistance;
    }

    const segDist = Math.max(0, actualDistFromStart - lastActualDistance);
    lastActualDistance = actualDistFromStart;

    // Derive arrival time from step durations
    const etaCalc = computeElapsedSecondsAtDistance(actualDistFromStart);
    // Ensure monotonic ETA
    let elapsedSec = etaCalc.seconds;
    if (elapsedSec < lastElapsedSec) {
      elapsedSec = lastElapsedSec;
    }
    lastElapsedSec = elapsedSec;

    const etaMs = departureTime.getTime() + elapsedSec * 1000;
    const estimatedArrivalTime = new Date(etaMs).toISOString();

    let name: string;
    if (idx === 0) {
      name = originName;
    } else if (idx === targetDistances.length - 1) {
      name = destinationName;
    } else {
      name = `Checkpoint ${idx} (~${Math.round(actualDistFromStart)} km)`;
    }

    checkpoints.push({
      id: `cp_${idx}`,
      index: idx,
      coordinate: {
        lat: Math.round(point[0] * 1000000) / 1000000,
        lon: Math.round(point[1] * 1000000) / 1000000,
        name,
      },
      name,
      distanceFromStartKm: Math.round(actualDistFromStart * 10) / 10,
      segmentDistanceKm: Math.round(segDist * 10) / 10,
      estimatedArrivalTime,
      estimatedArrival: estimatedArrivalTime,
      lat: Math.round(point[0] * 1000000) / 1000000,
      lon: Math.round(point[1] * 1000000) / 1000000,
      riskLevel: unavailableRisk.tier,
      riskScore: unavailableRisk.score,
      riskColor: unavailableRisk.color,
      etaMethod: etaCalc.method,
      weather: unavailableWeather,
      risk: unavailableRisk,
    } as any);
  });

  return checkpoints;
}
