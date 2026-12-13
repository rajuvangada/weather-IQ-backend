import {
  WRRI_V2_PARAMETERS,
  RouteOption,
  RankingDetails,
} from '@weatheriq/shared';

export interface RouteRankerInputRoute extends RouteOption {
  leadHours?: number;
  isStale?: boolean;
}

export interface RoutePlanRankingOutput {
  routes: RouteOption[];
  recommendedRouteId: string | null;
  rankingStatus: 'ok' | 'partial' | 'unavailable';
  rankingReasonCode: string;
  summary: string;
  warnings: string[];
}

/**
 * Computes lead-time uncertainty U(r) per Blueprint §11.6
 * U(r) = 0.05 * (leadHoursOfLastCheckpoint / 24)
 */
export function computeLeadTimeUncertainty(leadHours: number): number {
  if (leadHours <= 0) return 0.0;
  return WRRI_V2_PARAMETERS.uncertaintyPerDay * (leadHours / 24.0);
}

/**
 * Computes multi-objective route score per Blueprint §11.6
 * Score(r) = 0.40*(T/T_min) + 0.15*(D/D_min) + 0.35*R_route + 0.10*U(r)
 */
export function computeMultiObjectiveScore(
  durationMinutes: number,
  distanceKm: number,
  routeRiskScore: number,
  tMin: number,
  dMin: number,
  leadHours: number
): number {
  const tRatio = tMin > 0 ? durationMinutes / tMin : 1.0;
  const dRatio = dMin > 0 ? distanceKm / dMin : 1.0;
  const u = computeLeadTimeUncertainty(leadHours);

  return (
    WRRI_V2_PARAMETERS.rankingWeights.duration * tRatio +
    WRRI_V2_PARAMETERS.rankingWeights.distance * dRatio +
    WRRI_V2_PARAMETERS.rankingWeights.risk * routeRiskScore +
    WRRI_V2_PARAMETERS.rankingWeights.uncertainty * u
  );
}

/**
 * Evaluates conservative ceiling route risk when unassessed checkpoints are bounded by 1.0
 */
export function computeRouteCeilingRisk(
  route: RouteRankerInputRoute
): number {
  const dTotal = route.totalDistanceKm;
  if (dTotal <= 0 || !route.checkpoints || route.checkpoints.length === 0) {
    return 1.0;
  }

  const n = route.checkpoints.length;
  let sumScoreWeight = 0;

  for (let j = 0; j < n; j++) {
    const cp = route.checkpoints[j];
    const dPrev = j === 0 ? 0 : route.checkpoints[j - 1].distanceFromStartKm;
    const dNext = j === n - 1 ? dTotal : route.checkpoints[j + 1].distanceFromStartKm;
    const l_j = (dNext - dPrev) / 2;

    const r_j = (cp.risk && cp.risk.score !== null && cp.risk.score !== undefined)
      ? cp.risk.score
      : 1.0; // Unassessed bounded conservatively by 1.0
    sumScoreWeight += r_j * l_j;
  }

  const rBarCeiling = sumScoreWeight / dTotal;
  const rMaxCeiling = 1.0; // since unassessed is bounded by 1.0

  return WRRI_V2_PARAMETERS.routeBlend.avgWeight * rBarCeiling +
    WRRI_V2_PARAMETERS.routeBlend.maxWeight * rMaxCeiling;
}

/**
 * Authoritative Multi-Objective Ranking and Transparent Recommendation Engine (Blueprint §11.6 - §11.7)
 */
export function rankCandidateRoutes(
  routes: RouteRankerInputRoute[]
): RoutePlanRankingOutput {
  const warnings: string[] = [];

  if (routes.length === 0) {
    return {
      routes: [],
      recommendedRouteId: null,
      rankingStatus: 'unavailable',
      rankingReasonCode: 'NO_ROUTES',
      summary: 'No routes provided for evaluation.',
      warnings,
    };
  }

  // 1. Blueprint §11.7: Invalidation on Unavailable Candidate
  // If ANY candidate route has weather coverage < 0.80 or unavailable risk:
  const anyUnavailable = routes.some(
    (r) => r.weatherStatus === 'unavailable' || (r.weatherCoverage !== undefined && r.weatherCoverage < WRRI_V2_PARAMETERS.routeCoverageThreshold)
  );

  if (anyUnavailable) {
    // Sort strictly by travel duration (fastest first)
    const sortedByDuration = [...routes].sort((a, b) => a.totalDurationMinutes - b.totalDurationMinutes);
    const rankedRoutes: RouteOption[] = sortedByDuration.map((r, idx) => ({
      ...r,
      isRecommended: false,
      ranking: {
        rank: idx + 1,
        compositeScore: null,
        isRecommended: false,
        recommendationReason: 'Ranking unavailable: One or more alternative routes lack required weather coverage (<80%).',
        reasonCode: 'WEATHER_UNAVAILABLE',
        isStale: r.isStale ?? false,
        uncertaintyScore: 0,
      },
    }));

    return {
      routes: rankedRoutes,
      recommendedRouteId: null,
      rankingStatus: 'unavailable',
      rankingReasonCode: 'WEATHER_UNAVAILABLE',
      summary: 'Weather-based ranking unavailable: Weather could not be verified for one or more alternative routes (coverage < 80%). All routes are displayed by travel duration.',
      warnings: ['Weather coverage incomplete on alternative corridors. Showing duration-based order.'],
    };
  }

  // 2. Minimum metrics across candidates
  const tMin = Math.min(...routes.map((r) => r.totalDurationMinutes));
  const dMin = Math.min(...routes.map((r) => r.totalDistanceKm));
  const fastestRoute = routes.reduce((prev, curr) =>
    curr.totalDurationMinutes < prev.totalDurationMinutes ? curr : prev
  );

  // Check for stale data across routes
  const hasStale = routes.some((r) => r.isStale);
  if (hasStale) {
    warnings.push('Route ranking includes cached forecast data (>15m old) due to upstream provider outage.');
  }

  // 3. Compute Composite Multi-Objective Scores
  const evaluatedRoutes = routes.map((r) => {
    let leadHours = r.leadHours;
    if (leadHours === undefined) {
      if (r.checkpoints && r.checkpoints.length > 0) {
        const lastCp = r.checkpoints[r.checkpoints.length - 1];
        const depTime = new Date(r.departureTime).getTime();
        const arrTime = new Date(lastCp.estimatedArrivalTime || r.estimatedArrivalTime).getTime();
        leadHours = Math.max(0, (arrTime - depTime) / (1000 * 60 * 60));
      } else {
        leadHours = r.totalDurationMinutes / 60;
      }
    }

    const routeRisk = r.overallRiskScore ?? 0.0;
    const score = computeMultiObjectiveScore(
      r.totalDurationMinutes,
      r.totalDistanceKm,
      routeRisk,
      tMin,
      dMin,
      leadHours
    );

    return {
      route: r,
      score,
      leadHours,
      uncertainty: computeLeadTimeUncertainty(leadHours),
    };
  });

  // Sort ascending by composite score (lowest is best)
  evaluatedRoutes.sort((a, b) => a.score - b.score);

  // 4. Recommendation Guard (Blueprint §11.6)
  const best = evaluatedRoutes[0];
  const runnerUp = evaluatedRoutes.length > 1 ? evaluatedRoutes[1] : null;

  let isBestRecommended = false;
  let recommendationReason = '';
  let reasonCode = 'OPTIMAL_FASTEST';

  if (best.route.id === fastestRoute.id) {
    // Fastest route is also best overall score
    if (best.route.overallRiskTier === 'LOW') {
      isBestRecommended = true;
      recommendationReason = 'Optimal: Fastest travel time with low weather risk.';
      reasonCode = 'OPTIMAL_FASTEST';
    } else if (!runnerUp || (runnerUp.score - best.score) >= WRRI_V2_PARAMETERS.rankMargin) {
      isBestRecommended = true;
      recommendationReason = 'Optimal: Best balanced choice of travel time and current weather conditions.';
      reasonCode = 'OPTIMAL_OVERALL';
    } else {
      isBestRecommended = false;
      recommendationReason = 'Multiple routes have closely matching overall scores (within 0.03 margin). Fastest route displayed.';
      reasonCode = 'TOO_CLOSE_TO_CALL';
    }
  } else {
    // An alternative (longer) route has a lower score due to better weather
    const scoreAdvantage = runnerUp ? Math.round((runnerUp.score - best.score) * 10000) / 10000 : 0;
    const extraTimeRatio = (best.route.totalDurationMinutes - fastestRoute.totalDurationMinutes) / fastestRoute.totalDurationMinutes;
    const extraMinutes = Math.round(best.route.totalDurationMinutes - fastestRoute.totalDurationMinutes);

    // Rule A: Separation margin >= 0.03
    const hasMargin = scoreAdvantage >= WRRI_V2_PARAMETERS.rankMargin;

    // Rule B: Duration budget <= 25%, unless fastest route has SEVERE risk
    const fastestIsSevere = fastestRoute.overallRiskTier === 'SEVERE' || (fastestRoute.overallRiskScore !== null && fastestRoute.overallRiskScore > 0.75);
    const withinBudget = extraTimeRatio <= WRRI_V2_PARAMETERS.maxExtraTimeRatio || fastestIsSevere;

    // Rule C: Conservative partial ceiling test if best route has partial coverage
    let ceilingPasses = true;
    const isPartialCoverage = best.route.weatherCoverage !== undefined && best.route.weatherCoverage < 1.0;

    if (isPartialCoverage) {
      const ceilingRisk = computeRouteCeilingRisk(best.route);
      const ceilingScore = computeMultiObjectiveScore(
        best.route.totalDurationMinutes,
        best.route.totalDistanceKm,
        ceilingRisk,
        tMin,
        dMin,
        best.leadHours
      );

      // Must still preserve minimum required score advantage of 0.03 over the fastest comparison route
      const fastestScore = evaluatedRoutes.find((e) => e.route.id === fastestRoute.id)?.score ?? best.score;
      const ceilingAdvantage = fastestScore - ceilingScore;

      if (ceilingAdvantage < WRRI_V2_PARAMETERS.rankMargin) {
        ceilingPasses = false;
      }
    }

    if (!hasMargin) {
      isBestRecommended = false;
      reasonCode = 'TOO_CLOSE_TO_CALL';
      recommendationReason = 'Alternative route score advantage is within the 0.03 margin. Fastest route displayed.';
    } else if (!withinBudget) {
      isBestRecommended = false;
      reasonCode = 'EXCEEDS_DURATION_BUDGET';
      recommendationReason = `Alternative avoids weather hazards but adds ${extraMinutes} min (+${Math.round(extraTimeRatio * 100)}%), exceeding the 25% duration threshold.`;
    } else if (!ceilingPasses) {
      isBestRecommended = false;
      reasonCode = 'UNASSESSED_CORRIDOR_UNCERTAINTY';
      recommendationReason = `Alternative assessed sections show lower risk, but unassessed corridor sections (${Math.round((1 - (best.route.weatherCoverage ?? 1)) * 100)}% unassessed) reduce verified score advantage below 0.03 margin.`;
    } else {
      isBestRecommended = true;
      reasonCode = 'WEATHER_SAFE_ALTERNATIVE';
      recommendationReason = `Weather-Safe: Adds ~${extraMinutes} min (+${Math.round(extraTimeRatio * 100)}%), but avoids severe weather hazards on the fastest route.`;
    }
  }

  // Build final ranked route options
  const finalRoutes: RouteOption[] = evaluatedRoutes.map((item, idx) => {
    const isThisBest = idx === 0;
    const thisRecommended = isThisBest && isBestRecommended;

    const rankingDetails: RankingDetails = {
      rank: idx + 1,
      compositeScore: Math.round(item.score * 10000) / 10000,
      isRecommended: thisRecommended,
      recommendationReason: isThisBest ? recommendationReason : `Alternative option (Rank #${idx + 1}).`,
      reasonCode: isThisBest ? reasonCode : 'ALTERNATIVE_OPTION',
      isStale: item.route.isStale ?? false,
      uncertaintyScore: Math.round(item.uncertainty * 10000) / 10000,
    };

    return {
      ...item.route,
      isRecommended: thisRecommended,
      compositeScore: rankingDetails.compositeScore ?? undefined,
      ranking: rankingDetails,
    };
  });

  const recommendedId = isBestRecommended ? finalRoutes[0].id : null;
  const planStatus = routes.some((r) => r.weatherStatus === 'partial') ? 'partial' : 'ok';

  return {
    routes: finalRoutes,
    recommendedRouteId: recommendedId,
    rankingStatus: planStatus,
    rankingReasonCode: reasonCode,
    summary: isBestRecommended ? recommendationReason : 'Alternative routes available. Evaluated by multi-objective safety and duration criteria.',
    warnings,
  };
}
