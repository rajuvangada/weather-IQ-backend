import {
  RISK_WEIGHTS,
  FLOOR_FACTOR,
  MIN_COVERAGE_RATIO,
  FACTOR_THRESHOLDS,
  PHYSICAL_BOUNDS,
  RISK_COLORS,
  RISK_TIER_BOUNDARIES,
  FREEZING_ADVISORY,
  RiskTier,
  CheckpointRisk,
  HazardBreakdown,
  DataCompleteness,
  WRRIInput,
} from '@weatheriq/shared';

export { RISK_COLORS };

export function isFiniteNumber(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && !Number.isNaN(val);
}

/**
 * Normalises precipitation rate to [0, 1]
 */
export function calculateRainHazard(
  precipitationRateMmH?: number | null,
  precipitationProb?: number,
  condition?: string
): number {
  if (typeof condition === 'string' && condition.trim()) {
    const cond = condition.toLowerCase();
    if (cond.includes('torrential') || cond.includes('heavy thunderstorm') || cond.includes('extreme rain')) {
      return 1.0;
    }
    if (cond.includes('heavy rain') || cond.includes('thunderstorm')) {
      return 0.85;
    }
    if (cond.includes('moderate rain') || cond.includes('shower')) {
      return 0.55;
    }
    if (cond.includes('light rain') || cond.includes('drizzle') || cond.includes('patchy rain')) {
      return 0.30;
    }
  }
  if (typeof precipitationRateMmH === 'number' && !isNaN(precipitationRateMmH)) {
    return Math.min(1.0, Math.max(0.0, precipitationRateMmH / FACTOR_THRESHOLDS.rainMaxMmH));
  }
  if (typeof precipitationProb === 'number' && precipitationProb > 0) {
    return Math.min(0.7, (precipitationProb / 100) * 0.6);
  }
  return 0.0;
}

/**
 * Normalises wind speed to [0, 1]
 */
export function calculateWindHazard(windSpeedMS: number): number {
  if (windSpeedMS <= FACTOR_THRESHOLDS.windMinMS) return 0.0;
  if (windSpeedMS >= FACTOR_THRESHOLDS.windMaxMS) return 1.0;
  return Math.min(
    1.0,
    Math.max(
      0.0,
      (windSpeedMS - FACTOR_THRESHOLDS.windMinMS) /
        (FACTOR_THRESHOLDS.windMaxMS - FACTOR_THRESHOLDS.windMinMS)
    )
  );
}

/**
 * Normalises visibility to [0, 1] (inverse relationship: lower visibility is higher hazard)
 */
export function calculateVisibilityHazard(visibilityMeters: number): number {
  if (visibilityMeters >= FACTOR_THRESHOLDS.visMaxMeters) return 0.0;
  if (visibilityMeters <= FACTOR_THRESHOLDS.visMinMeters) return 1.0;
  return Math.min(
    1.0,
    Math.max(
      0.0,
      (FACTOR_THRESHOLDS.visMaxMeters - visibilityMeters) /
        (FACTOR_THRESHOLDS.visMaxMeters - FACTOR_THRESHOLDS.visMinMeters)
    )
  );
}

/**
 * Normalises air temperature to [0, 1]
 * Measures 2m ambient air temperature
 */
export function calculateTempHazard(airTempC: number): number {
  if (airTempC <= FACTOR_THRESHOLDS.tempFreezeMinC) return 1.0;
  if (airTempC < FACTOR_THRESHOLDS.tempFreezeMaxC) {
    return (
      (FACTOR_THRESHOLDS.tempFreezeMaxC - airTempC) /
      (FACTOR_THRESHOLDS.tempFreezeMaxC - FACTOR_THRESHOLDS.tempFreezeMinC)
    );
  }
  if (airTempC <= FACTOR_THRESHOLDS.tempHeatMinC) return 0.0;
  if (airTempC < FACTOR_THRESHOLDS.tempHeatMaxC) {
    return (
      (airTempC - FACTOR_THRESHOLDS.tempHeatMinC) /
      (FACTOR_THRESHOLDS.tempHeatMaxC - FACTOR_THRESHOLDS.tempHeatMinC)
    );
  }
  return 1.0;
}

/**
 * Normalises 3h pressure drop to [0, 1] or evaluates storm keywords
 */
export function calculateStormHazard(
  pressureDeltaOrCondition?: number | string | null,
  description?: string
): number {
  if (typeof pressureDeltaOrCondition === 'string') {
    const text = `${pressureDeltaOrCondition} ${description || ''}`.toLowerCase();
    if (text.includes('tornado') || text.includes('hurricane') || text.includes('squall') || text.includes('hail')) {
      return 1.0;
    }
    if (text.includes('thunderstorm') || text.includes('gale') || text.includes('sandstorm') || text.includes('dust')) {
      return 0.85;
    }
    if (text.includes('fog') || text.includes('smoke') || text.includes('mist')) {
      return 0.60;
    }
    return 0.0;
  }
  if (typeof pressureDeltaOrCondition === 'number' && !isNaN(pressureDeltaOrCondition)) {
    if (pressureDeltaOrCondition >= FACTOR_THRESHOLDS.stormPressureDeltaMaxHpa) return 0.0;
    if (pressureDeltaOrCondition <= FACTOR_THRESHOLDS.stormPressureDeltaMinHpa) return 1.0;
    const drop = -pressureDeltaOrCondition;
    const minDrop = -FACTOR_THRESHOLDS.stormPressureDeltaMaxHpa; // 2.0
    const maxDrop = -FACTOR_THRESHOLDS.stormPressureDeltaMinHpa; // 8.0
    return Math.min(1.0, Math.max(0.0, (drop - minDrop) / (maxDrop - minDrop)));
  }
  return 0.0;
}

/**
 * Computes composite Weather Risk Rating Index (WRRI) with strict validation,
 * missing-input weight renormalisation, and worst-factor floor.
 */
export function assessCheckpointRisk(
  input?: any
): CheckpointRisk & { riskLevel: RiskTier; riskScore: number | null; riskColor: string } {
  if (!input) {
    return {
      score: null,
      tier: 'UNAVAILABLE',
      riskLevel: 'UNAVAILABLE',
      riskScore: null,
      riskColor: RISK_COLORS.UNAVAILABLE,
      color: RISK_COLORS.UNAVAILABLE,
      completeness: 'unavailable',
      coverageRatio: 0,
      missingFactors: ['precipitationRateMmH', 'windSpeedMS'],
      invalidFactors: [],
      reason: 'NO_WEATHER_DATA',
      advisories: [],
    };
  }

  // Handle explicit unavailable status
  if (input.status === 'unavailable' || input.isUnavailable || input.source === 'unavailable') {
    return {
      score: null,
      tier: 'UNAVAILABLE',
      riskLevel: 'UNAVAILABLE',
      riskScore: null,
      riskColor: RISK_COLORS.UNAVAILABLE,
      color: RISK_COLORS.UNAVAILABLE,
      completeness: 'unavailable',
      coverageRatio: 0,
      missingFactors: input.missingFactors || [],
      invalidFactors: input.invalidFactors || [],
      reason: input.reason || input.code || 'WEATHER_UNAVAILABLE',
      advisories: [],
    };
  }

  // Extract raw fields (support both CheckpointWeather and WRRIInput schemas)
  const rawRain = input.precipitationRateMmH !== undefined ? input.precipitationRateMmH : input.precipitationRate;
  const rawWind = input.windSpeedMS !== undefined ? input.windSpeedMS : input.windSpeed;
  const rawVis = input.visibilityMeters !== undefined ? input.visibilityMeters : input.visibility;
  const rawTemp = input.airTemperature2mC !== undefined ? input.airTemperature2mC : input.temperature;
  const rawStorm = input.pressureDelta3hHpa !== undefined ? input.pressureDelta3hHpa : input.pressureDelta3h;

  const missingFactors: string[] = [];
  const invalidFactors: string[] = [];

  // 1. Mandatory Factor Validation
  let rainValid = false;
  let windValid = false;

  if (rawRain === null || rawRain === undefined) {
    missingFactors.push('precipitationRateMmH');
  } else if (!isFiniteNumber(rawRain) || rawRain < PHYSICAL_BOUNDS.rainMmH.min || rawRain > PHYSICAL_BOUNDS.rainMmH.max) {
    invalidFactors.push('precipitationRateMmH');
  } else {
    rainValid = true;
  }

  if (rawWind === null || rawWind === undefined) {
    missingFactors.push('windSpeedMS');
  } else if (!isFiniteNumber(rawWind) || rawWind < PHYSICAL_BOUNDS.windMS.min || rawWind > PHYSICAL_BOUNDS.windMS.max) {
    invalidFactors.push('windSpeedMS');
  } else {
    windValid = true;
  }

  // If either mandatory factor is missing or invalid, halt immediately
  if (!rainValid || !windValid) {
    const isInvalid = invalidFactors.includes('precipitationRateMmH') || invalidFactors.includes('windSpeedMS');
    return {
      score: null,
      tier: 'UNAVAILABLE',
      riskLevel: 'UNAVAILABLE',
      riskScore: null,
      riskColor: RISK_COLORS.UNAVAILABLE,
      color: RISK_COLORS.UNAVAILABLE,
      completeness: isInvalid ? 'invalid' : 'unavailable',
      coverageRatio: 0,
      missingFactors,
      invalidFactors,
      reason: isInvalid ? 'INVALID_MANDATORY_FACTOR' : 'MANDATORY_WEATHER_FACTOR_MISSING',
      advisories: [],
    };
  }

  // 2. Optional Factor Validation
  let visValid = false;
  let tempValid = false;
  let stormValid = false;

  if (rawVis === null || rawVis === undefined) {
    missingFactors.push('visibilityMeters');
  } else if (!isFiniteNumber(rawVis) || rawVis < PHYSICAL_BOUNDS.visMeters.min || rawVis > PHYSICAL_BOUNDS.visMeters.max) {
    invalidFactors.push('visibilityMeters');
  } else {
    visValid = true;
  }

  if (rawTemp === null || rawTemp === undefined) {
    missingFactors.push('airTemperature2mC');
  } else if (!isFiniteNumber(rawTemp) || rawTemp < PHYSICAL_BOUNDS.airTempC.min || rawTemp > PHYSICAL_BOUNDS.airTempC.max) {
    invalidFactors.push('airTemperature2mC');
  } else {
    tempValid = true;
  }

  if (rawStorm === null || rawStorm === undefined) {
    missingFactors.push('pressureDelta3hHpa');
  } else if (!isFiniteNumber(rawStorm) || rawStorm < PHYSICAL_BOUNDS.pressureDeltaHpa.min || rawStorm > PHYSICAL_BOUNDS.pressureDeltaHpa.max) {
    invalidFactors.push('pressureDelta3hHpa');
  } else {
    stormValid = true;
  }

  // 3. Compute available coverage ratio
  let availableWeightMass = RISK_WEIGHTS.rain + RISK_WEIGHTS.wind; // 0.35 + 0.20 = 0.55
  if (visValid) availableWeightMass += RISK_WEIGHTS.vis;
  if (tempValid) availableWeightMass += RISK_WEIGHTS.temp;
  if (stormValid) availableWeightMass += RISK_WEIGHTS.storm;

  const coverageRatio = Math.round(availableWeightMass * 1000) / 1000;
  if (coverageRatio < MIN_COVERAGE_RATIO) {
    return {
      score: null,
      tier: 'UNAVAILABLE',
      riskLevel: 'UNAVAILABLE',
      riskScore: null,
      riskColor: RISK_COLORS.UNAVAILABLE,
      color: RISK_COLORS.UNAVAILABLE,
      completeness: 'unavailable',
      coverageRatio,
      missingFactors,
      invalidFactors,
      reason: 'INSUFFICIENT_FACTOR_COVERAGE',
      advisories: [],
    };
  }

  // 4. Compute sub-factor hazard scores
  const hRain = calculateRainHazard(rawRain);
  const hWind = calculateWindHazard(rawWind);
  const hVis = visValid ? calculateVisibilityHazard(rawVis) : 0;
  const hTemp = tempValid ? calculateTempHazard(rawTemp) : 0;
  const hStorm = stormValid ? calculateStormHazard(rawStorm) : 0;

  // 5. Weight renormalisation over available factors
  const wRainPrime = RISK_WEIGHTS.rain / availableWeightMass;
  const wWindPrime = RISK_WEIGHTS.wind / availableWeightMass;
  const wVisPrime = visValid ? RISK_WEIGHTS.vis / availableWeightMass : 0;
  const wTempPrime = tempValid ? RISK_WEIGHTS.temp / availableWeightMass : 0;
  const wStormPrime = stormValid ? RISK_WEIGHTS.storm / availableWeightMass : 0;

  const weightedScore =
    wRainPrime * hRain +
    wWindPrime * hWind +
    wVisPrime * hVis +
    wTempPrime * hTemp +
    wStormPrime * hStorm;

  // 6. Worst-factor floor calculation
  const activeHazards: { factor: string; score: number }[] = [
    { factor: 'rain', score: hRain },
    { factor: 'wind', score: hWind },
  ];
  if (visValid) activeHazards.push({ factor: 'visibility', score: hVis });
  if (tempValid) activeHazards.push({ factor: 'temperature', score: hTemp });
  if (stormValid) activeHazards.push({ factor: 'stormPressure', score: hStorm });

  let worstFactor = activeHazards[0].factor;
  let maxHazard = activeHazards[0].score;
  for (const h of activeHazards) {
    if (h.score > maxHazard) {
      maxHazard = h.score;
      worstFactor = h.factor;
    }
  }

  const floorScore = FLOOR_FACTOR * maxHazard;
  const floorApplied = floorScore > weightedScore;
  const finalRawScore = Math.max(weightedScore, floorScore);
  const riskScore = Math.min(1.0, Math.max(0.0, Math.round(finalRawScore * 10000) / 10000));

  // 7. Map to Risk Tier (continuous upper-bound inclusivity)
  let tier: RiskTier;
  if (riskScore <= RISK_TIER_BOUNDARIES.LOW) {
    tier = 'LOW';
  } else if (riskScore <= RISK_TIER_BOUNDARIES.MODERATE) {
    tier = 'MODERATE';
  } else if (riskScore <= RISK_TIER_BOUNDARIES.HIGH) {
    tier = 'HIGH';
  } else {
    tier = 'SEVERE';
  }

  // 8. Advisories & Completeness
  const advisories: string[] = [];
  if (tempValid && rawTemp >= FACTOR_THRESHOLDS.tempFreezeMinC && rawTemp <= FACTOR_THRESHOLDS.tempFreezeMaxC) {
    advisories.push(FREEZING_ADVISORY);
  }

  let completeness: DataCompleteness = 'complete';
  if (invalidFactors.length > 0) {
    completeness = 'partial'; // has invalid optional inputs that were dropped
  } else if (missingFactors.length > 0) {
    completeness = 'partial';
  }

  const hazardBreakdown: HazardBreakdown = {
    rainHazard: Math.round(hRain * 1000) / 1000,
    windHazard: Math.round(hWind * 1000) / 1000,
    visibilityHazard: Math.round(hVis * 1000) / 1000,
    tempHazard: Math.round(hTemp * 1000) / 1000,
    stormHazard: Math.round(hStorm * 1000) / 1000,
    worstFactor,
    floorApplied,
  };

  return {
    score: riskScore,
    tier,
    riskLevel: tier,
    riskScore,
    riskColor: RISK_COLORS[tier],
    color: RISK_COLORS[tier],
    completeness,
    coverageRatio,
    missingFactors,
    invalidFactors,
    hazardBreakdown,
    advisories,
  } as any;
}

export const computeWRRI = assessCheckpointRisk;
