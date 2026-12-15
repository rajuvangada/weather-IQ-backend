import {
  WRRI_V2_PARAMETERS,
  PHYSICAL_BOUNDS,
  RiskTier,
  RISK_COLORS,
  FREEZING_ADVISORY,
} from '@weatheriq/shared';

export interface WRRIv2Input {
  precipitationRateMmH?: number | null;
  windSpeedMS?: number | null;
  windGustMS?: number | null;
  visibilityMeters?: number | null;
  airTemperature2mC?: number | null;
  pressureDelta3hHpa?: number | null;
}

export interface HazardBreakdownv2 {
  rainHazard: number;
  windHazard: number;
  visibilityHazard: number;
  tempHazard: number;
  stormHazard: number;
  worstFactor: 'rain' | 'wind' | 'visibility' | 'temp' | 'storm' | 'none';
  floorApplied: boolean;
  weightedScore: number;
  floorScore: number;
}

export interface WRRIv2Result {
  score: number | null;
  tier: RiskTier;
  color: string;
  status: 'ok' | 'partial' | 'unavailable';
  completeness: 'complete' | 'partial' | 'unavailable' | 'invalid';
  coverageRatio: number;
  primaryHazard: 'rain' | 'wind' | 'visibility' | 'temp' | 'storm' | 'none';
  hazardBreakdown?: HazardBreakdownv2;
  missingFactors: string[];
  invalidFactors: string[];
  reason?: string;
  advisories?: string[];
  model_version: 'wrri-v2';
}

function isFiniteNum(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val);
}

/**
 * Pure, zero-I/O WRRI v2 calculation matching authoritative Blueprint §11.3 & §11.9
 */
export function computeWRRIv2(inputs: WRRIv2Input): WRRIv2Result {
  const missingFactors: string[] = [];
  const invalidFactors: string[] = [];

  const rawRain = inputs.precipitationRateMmH;
  const rawWind = inputs.windSpeedMS;
  const rawVis = inputs.visibilityMeters;
  const rawTemp = inputs.airTemperature2mC;
  const rawStorm = inputs.pressureDelta3hHpa;
  const rawGust = inputs.windGustMS;

  // 1. Mandatory Factor Validation
  if (rawRain === null || rawRain === undefined) {
    missingFactors.push('precipitationRateMmH');
  } else if (!isFiniteNum(rawRain) || rawRain < PHYSICAL_BOUNDS.rainMmH.min || rawRain > PHYSICAL_BOUNDS.rainMmH.max) {
    invalidFactors.push('precipitationRateMmH');
  }

  if (rawWind === null || rawWind === undefined) {
    missingFactors.push('windSpeedMS');
  } else if (!isFiniteNum(rawWind) || rawWind < PHYSICAL_BOUNDS.windMS.min || rawWind > PHYSICAL_BOUNDS.windMS.max) {
    invalidFactors.push('windSpeedMS');
  }

  if (rawVis === null || rawVis === undefined) {
    missingFactors.push('visibilityMeters');
  } else if (!isFiniteNum(rawVis) || rawVis < PHYSICAL_BOUNDS.visMeters.min || rawVis > PHYSICAL_BOUNDS.visMeters.max) {
    invalidFactors.push('visibilityMeters');
  }

  if (rawTemp === null || rawTemp === undefined) {
    missingFactors.push('airTemperature2mC');
  } else if (!isFiniteNum(rawTemp) || rawTemp < PHYSICAL_BOUNDS.airTempC.min || rawTemp > PHYSICAL_BOUNDS.airTempC.max) {
    invalidFactors.push('airTemperature2mC');
  }

  // If any mandatory factor is missing or invalid, halt immediately
  if (missingFactors.length > 0 || invalidFactors.length > 0) {
    return {
      score: null,
      tier: 'UNAVAILABLE',
      color: RISK_COLORS.UNAVAILABLE,
      status: 'unavailable',
      completeness: 'unavailable',
      coverageRatio: 0,
      primaryHazard: 'none',
      missingFactors,
      invalidFactors,
      reason: invalidFactors.length > 0 ? 'INVALID_MANDATORY_FACTOR' : 'MISSING_FIELDS',
      model_version: 'wrri-v2',
    };
  }

  const rain = rawRain!;
  const wind = rawWind!;
  const vis = rawVis!;
  const temp = rawTemp!;

  // 2. Sub-indices calculation (Blueprint §11.3.1)
  // H_rain = min(1, rain / 50)
  const H_rain = Math.min(1.0, Math.max(0.0, rain / WRRI_V2_PARAMETERS.rainSaturationMmH));

  // H_wind = min(1, max(0, wind - 5) / 25); with gust boost if gust > 1.5 * wind
  let H_wind = Math.min(1.0, Math.max(0.0, (wind - WRRI_V2_PARAMETERS.windBaseMS) / WRRI_V2_PARAMETERS.windSpanMS));
  if (isFiniteNum(rawGust) && rawGust > WRRI_V2_PARAMETERS.gustRatio * wind) {
    H_wind = Math.min(1.0, H_wind * WRRI_V2_PARAMETERS.gustBoost);
  }

  // H_vis = 1 if vis < 200; else max(0, 1 - vis / 10000)
  const H_vis = vis < WRRI_V2_PARAMETERS.visFloorMeters
    ? 1.0
    : Math.min(1.0, Math.max(0.0, 1.0 - vis / WRRI_V2_PARAMETERS.visScaleMeters));

  // H_temp = max(H_cold, H_heat)
  // H_cold = min(1, max(0, 2 - T) / 10)
  // H_heat = min(1, max(0, T - 38) / 10)
  const H_cold = Math.min(1.0, Math.max(0.0, (WRRI_V2_PARAMETERS.tempColdLimitC - temp) / WRRI_V2_PARAMETERS.tempColdSpanC));
  const H_heat = Math.min(1.0, Math.max(0.0, (temp - WRRI_V2_PARAMETERS.tempHeatLimitC) / WRRI_V2_PARAMETERS.tempHeatSpanC));
  const H_temp = Math.max(H_cold, H_heat);

  // Optional H_storm: min(1, max(0, -deltaP - 2) / 8)
  let H_storm: number | null = null;
  if (isFiniteNum(rawStorm) && rawStorm >= PHYSICAL_BOUNDS.pressureDeltaHpa.min && rawStorm <= PHYSICAL_BOUNDS.pressureDeltaHpa.max) {
    H_storm = Math.min(1.0, Math.max(0.0, (-rawStorm - WRRI_V2_PARAMETERS.stormOffsetHpa) / WRRI_V2_PARAMETERS.stormSpanHpa));
  }

  // 3. Weighted Sum and Worst-Factor Floor (Blueprint §11.3.2 - §11.3.4)
  let S = 0;
  let floor = 0;
  let status: 'ok' | 'partial' = 'ok';
  const coverageRatio = H_storm !== null ? 1.0 : 0.90;

  if (H_storm === null) {
    // Missing optional pressure factor: re-normalize over 0.90
    status = 'partial';
    const sumWeights = WRRI_V2_PARAMETERS.weights.rain +
      WRRI_V2_PARAMETERS.weights.wind +
      WRRI_V2_PARAMETERS.weights.vis +
      WRRI_V2_PARAMETERS.weights.temp; // 0.90
    const w_rain = WRRI_V2_PARAMETERS.weights.rain / sumWeights; // ~0.3888888889
    const w_wind = WRRI_V2_PARAMETERS.weights.wind / sumWeights; // ~0.2777777778
    const w_vis = WRRI_V2_PARAMETERS.weights.vis / sumWeights;   // ~0.2222222222
    const w_temp = WRRI_V2_PARAMETERS.weights.temp / sumWeights; // ~0.1111111111

    S = w_rain * H_rain + w_wind * H_wind + w_vis * H_vis + w_temp * H_temp;
    const maxH = Math.max(H_rain, H_wind, H_vis, H_temp);
    floor = WRRI_V2_PARAMETERS.floorCoefficient * maxH;
  } else {
    S = WRRI_V2_PARAMETERS.weights.rain * H_rain +
      WRRI_V2_PARAMETERS.weights.wind * H_wind +
      WRRI_V2_PARAMETERS.weights.vis * H_vis +
      WRRI_V2_PARAMETERS.weights.temp * H_temp +
      WRRI_V2_PARAMETERS.weights.storm * H_storm;
    const maxH = Math.max(H_rain, H_wind, H_vis, H_temp, H_storm);
    floor = WRRI_V2_PARAMETERS.floorCoefficient * maxH;
  }

  const R = Math.min(1.0, Math.max(S, floor));
  const floorApplied = floor > S;

  // Primary hazard determination (Blueprint §11.3.3)
  let primaryHazard: 'rain' | 'wind' | 'visibility' | 'temp' | 'storm' | 'none' = 'none';
  if (R > 0) {
    if (floorApplied) {
      const candidates: Array<{ name: 'rain' | 'wind' | 'visibility' | 'temp' | 'storm'; h: number }> = [
        { name: 'rain', h: H_rain },
        { name: 'wind', h: H_wind },
        { name: 'visibility', h: H_vis },
        { name: 'storm', h: H_storm ?? 0 },
        { name: 'temp', h: H_temp },
      ];
      candidates.sort((a, b) => b.h - a.h);
      primaryHazard = candidates[0].name;
    } else {
      const contributions: Array<{ name: 'rain' | 'wind' | 'visibility' | 'temp' | 'storm'; c: number }> = [
        { name: 'rain', c: WRRI_V2_PARAMETERS.weights.rain * H_rain },
        { name: 'wind', c: WRRI_V2_PARAMETERS.weights.wind * H_wind },
        { name: 'visibility', c: WRRI_V2_PARAMETERS.weights.vis * H_vis },
        { name: 'storm', c: H_storm !== null ? WRRI_V2_PARAMETERS.weights.storm * H_storm : 0 },
        { name: 'temp', c: WRRI_V2_PARAMETERS.weights.temp * H_temp },
      ];
      contributions.sort((a, b) => b.c - a.c);
      primaryHazard = contributions[0].name;
    }
  }

  // Tier mapping on unrounded R (Blueprint §11.3.5)
  let tier: RiskTier = 'LOW';
  let color = RISK_COLORS.LOW;

  if (R > WRRI_V2_PARAMETERS.tierCuts.high) {
    tier = 'SEVERE';
    color = RISK_COLORS.SEVERE;
  } else if (R > WRRI_V2_PARAMETERS.tierCuts.moderate) {
    tier = 'HIGH';
    color = RISK_COLORS.HIGH;
  } else if (R > WRRI_V2_PARAMETERS.tierCuts.low) {
    tier = 'MODERATE';
    color = RISK_COLORS.MODERATE;
  }

  // Advisories
  const advisories: string[] = [];
  if (temp >= -2.0 && temp <= 3.0) {
    advisories.push(FREEZING_ADVISORY);
  }

  return {
    score: R,
    tier,
    color,
    status,
    completeness: status === 'ok' ? 'complete' : 'partial',
    coverageRatio,
    primaryHazard,
    hazardBreakdown: {
      rainHazard: H_rain,
      windHazard: H_wind,
      visibilityHazard: H_vis,
      tempHazard: H_temp,
      stormHazard: H_storm ?? 0,
      worstFactor: primaryHazard,
      floorApplied,
      weightedScore: S,
      floorScore: floor,
    },
    missingFactors: H_storm === null ? ['pressureDelta3hHpa'] : [],
    invalidFactors: [],
    advisories,
    model_version: 'wrri-v2',
  };
}

/**
 * Route-level risk aggregation with length-weights (Blueprint §11.5)
 */
export interface CheckpointAggregationItem {
  distanceFromStartKm: number;
  durationFromStartSeconds: number;
  riskResult: WRRIv2Result;
}

export interface RouteAggregationResult {
  routeScore: number | null;
  /**
   * Distance-weighted mean over the assessed subset (R_bar, Blueprint §11.5).
   *
   * Distinct from `routeScore`, which blends this with the maximum:
   * `routeScore = 0.7 * averageScore + 0.3 * maxScore`.
   */
  averageScore: number | null;
  /**
   * Highest assessed checkpoint score (R_max).
   *
   * This is the worst point on the route, so it is what a user comparing
   * routes needs to see — the blended `routeScore` can sit below it and hide a
   * severe segment.
   */
  maxScore: number | null;
  overallRiskTier: RiskTier;
  overallRiskColor: string;
  status: 'ok' | 'partial' | 'unavailable';
  coverageRatio: number;
  kmHighOrWorse: number;
  minutesHighOrWorse: number;
  weights: number[];
  durationWeights: number[];
}

export function aggregateRouteRiskV2(
  checkpoints: any[],
  totalDistanceKm: number,
  totalDurationSeconds: number
): RouteAggregationResult {
  const n = checkpoints.length;
  if (n === 0 || totalDistanceKm <= 0) {
    // No checkpoints, or no measurable route length. Nothing was assessed, so
    // every aggregate is null rather than 0 — a 0 here would read as "no risk"
    // when the truth is "not assessed".
    return {
      routeScore: null,
      averageScore: null,
      maxScore: null,
      overallRiskTier: 'UNAVAILABLE',
      overallRiskColor: RISK_COLORS.UNAVAILABLE,
      status: 'unavailable',
      coverageRatio: 0,
      kmHighOrWorse: 0,
      minutesHighOrWorse: 0,
      weights: [],
      durationWeights: [],
    };
  }

  // Compute length weights l_j and duration weights tau_j (Blueprint §11.5)
  // l_j = (d_{j+1} - d_{j-1}) / 2 with d_{-1} = d_0 = 0, d_{n+1} = d_n = D
  const l: number[] = new Array(n);
  const tau: number[] = new Array(n);

  if (n === 1) {
    l[0] = totalDistanceKm;
    tau[0] = totalDurationSeconds;
  } else {
    for (let j = 0; j < n; j++) {
      const dPrev = j === 0 ? 0 : checkpoints[j - 1].distanceFromStartKm;
      const dNext = j === n - 1 ? totalDistanceKm : checkpoints[j + 1].distanceFromStartKm;
      l[j] = (dNext - dPrev) / 2;

      const tPrev = j === 0 ? 0 : ((checkpoints[j - 1] as any).durationFromStartSeconds ?? (totalDurationSeconds * ((checkpoints[j - 1].distanceFromStartKm || 0) / (totalDistanceKm || 1))));
      const tNext = j === n - 1 ? totalDurationSeconds : ((checkpoints[j + 1] as any).durationFromStartSeconds ?? (totalDurationSeconds * ((checkpoints[j + 1].distanceFromStartKm || 0) / (totalDistanceKm || 1))));
      tau[j] = (tNext - tPrev) / 2;
    }
  }

  // Valid assessed subset A
  let assessedDistanceKm = 0;
  let sumScoreWeight = 0;
  let maxScore = 0;
  let kmHighOrWorse = 0;
  let secondsHighOrWorse = 0;

  for (let j = 0; j < n; j++) {
    const cp = checkpoints[j] as any;
    const risk = cp.riskResult || cp.risk;
    if (risk && risk.status !== 'unavailable' && risk.score !== null) {
      assessedDistanceKm += l[j];
      const score = risk.score;
      sumScoreWeight += score * l[j];
      if (score > maxScore) {
        maxScore = score;
      }
      if (score > WRRI_V2_PARAMETERS.tierCuts.moderate) { // > 0.50
        kmHighOrWorse += l[j];
        secondsHighOrWorse += tau[j];
      }
    }
  }

  const coverageRatio =
    totalDistanceKm > 0 ? Math.min(1, Math.max(0, assessedDistanceKm / totalDistanceKm)) : 0;

  // Coverage threshold: ok if 1.0, partial if 0.80..1.0, unavailable if < 0.80
  let status: 'ok' | 'partial' | 'unavailable' = 'ok';
  if (coverageRatio < WRRI_V2_PARAMETERS.routeCoverageThreshold) {
    status = 'unavailable';
    return {
      // Too little of the route was assessed for a route-level score to mean
      // anything. Null, not zero: the route is not "low risk", it is unrated.
      routeScore: null,
      averageScore: null,
      maxScore: null,
      overallRiskTier: 'UNAVAILABLE',
      overallRiskColor: RISK_COLORS.UNAVAILABLE,
      status: 'unavailable',
      coverageRatio,
      kmHighOrWorse,
      minutesHighOrWorse: secondsHighOrWorse / 60,
      weights: l,
      durationWeights: tau,
    };
  } else if (coverageRatio < 1.0) {
    status = 'partial';
  }

  // R_bar = sum(R_j * l_j) / sum(l_j) over assessed subset A
  const rBar = assessedDistanceKm > 0 ? sumScoreWeight / assessedDistanceKm : 0;
  // R_route = 0.7 * R_bar + 0.3 * R_max (Blueprint §11.5)
  const routeScore = WRRI_V2_PARAMETERS.routeBlend.avgWeight * rBar +
    WRRI_V2_PARAMETERS.routeBlend.maxWeight * maxScore;

  // Map route tier
  let overallRiskTier: RiskTier = 'LOW';
  let overallRiskColor = RISK_COLORS.LOW;

  if (routeScore > WRRI_V2_PARAMETERS.tierCuts.high) {
    overallRiskTier = 'SEVERE';
    overallRiskColor = RISK_COLORS.SEVERE;
  } else if (routeScore > WRRI_V2_PARAMETERS.tierCuts.moderate) {
    overallRiskTier = 'HIGH';
    overallRiskColor = RISK_COLORS.HIGH;
  } else if (routeScore > WRRI_V2_PARAMETERS.tierCuts.low) {
    overallRiskTier = 'MODERATE';
    overallRiskColor = RISK_COLORS.MODERATE;
  }

  return {
    routeScore,
    // Exposed separately so callers do not have to reconstruct them. Both were
    // previously computed and discarded, which left routeguardService assigning
    // the blended routeScore to BOTH its average and max output fields.
    //
    // Guarded on `assessedDistanceKm`: if nothing was actually assessed, rBar
    // falls back to 0 above and a 0 would masquerade as a genuine low score.
    // Reporting null keeps "not assessed" distinguishable from "no risk".
    averageScore: assessedDistanceKm > 0 ? rBar : null,
    maxScore: assessedDistanceKm > 0 ? maxScore : null,
    overallRiskTier,
    overallRiskColor,
    status,
    coverageRatio,
    kmHighOrWorse,
    minutesHighOrWorse: secondsHighOrWorse / 60,
    weights: l,
    durationWeights: tau,
  };
}
