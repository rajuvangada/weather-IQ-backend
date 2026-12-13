import { CandidateRoute, RiskLevel, RouteCheckpoint } from './types.js';
import { RISK_COLORS } from './riskScoringService.js';

export class RouteOptimizerService {
    /**
     * Aggregates checkpoint risk scores for a single route.
     */
    aggregateRouteRisk(checkpoints: any[]): {
        averageRiskScore: number | null;
        maxRiskScore: number | null;
        overallRiskLevel: RiskLevel;
        overallRiskColor: string;
        hasSevere: boolean;
        unavailableCount: number;
    } {
        const validScores = checkpoints
            .map((c) => c.riskScore)
            .filter((s): s is number => typeof s === 'number' && !isNaN(s));

        const unavailableCount = checkpoints.filter((c) => c.riskLevel === 'UNAVAILABLE').length;
        const hasSevere = checkpoints.some((c) => c.riskLevel === 'SEVERE');
        const hasHigh = checkpoints.some((c) => c.riskLevel === 'HIGH');

        if (validScores.length === 0) {
            return {
                averageRiskScore: null,
                maxRiskScore: null,
                overallRiskLevel: 'UNAVAILABLE',
                overallRiskColor: RISK_COLORS.UNAVAILABLE,
                hasSevere: false,
                unavailableCount,
            };
        }

        const avg = validScores.reduce((sum, s) => sum + s, 0) / validScores.length;
        const max = Math.max(...validScores);
        const roundedAvg = Math.round(avg * 1000) / 1000;
        const roundedMax = Math.round(max * 1000) / 1000;

        let overallRiskLevel: RiskLevel;
        if (hasSevere) {
            overallRiskLevel = 'SEVERE';
        } else if (hasHigh || roundedMax >= 0.50) {
            overallRiskLevel = 'HIGH';
        } else if (roundedAvg >= 0.25 || roundedMax >= 0.35) {
            overallRiskLevel = 'MODERATE';
        } else {
            overallRiskLevel = 'LOW';
        }

        return {
            averageRiskScore: roundedAvg,
            maxRiskScore: roundedMax,
            overallRiskLevel,
            overallRiskColor: RISK_COLORS[overallRiskLevel],
            hasSevere,
            unavailableCount,
        };
    }

    /**
     * Evaluates and ranks candidate routes using multi-objective scoring.
     */
    rankRoutes(
        routes: Array<{
            id: string;
            name: string;
            summary: string;
            totalDistanceKm: number;
            totalDurationMinutes: number;
            departureTime: string;
            estimatedArrivalTime: string;
            geometry: [number, number][];
            checkpoints: any[];
        }>,
        safetyWeight = 0.35,
        timeWeight = 0.40
    ): CandidateRoute[] {
        if (!routes || routes.length === 0) return [];

        // 1. Min/max normalization anchors
        const minDuration = Math.min(...routes.map((r) => r.totalDurationMinutes));
        const maxDuration = Math.max(...routes.map((r) => r.totalDurationMinutes));
        const minDistance = Math.min(...routes.map((r) => r.totalDistanceKm));
        const maxDistance = Math.max(...routes.map((r) => r.totalDistanceKm));

        const distWeight = Math.max(0.1, 1.0 - (safetyWeight + timeWeight));

        // 2. Compute individual composite scores
        const evaluatedRoutes: CandidateRoute[] = routes.map((r) => {
            const riskInfo = this.aggregateRouteRisk(r.checkpoints);

            // Normalized duration [0, 1]
            const normDuration = maxDuration > minDuration
                ? (r.totalDurationMinutes - minDuration) / (maxDuration - minDuration)
                : 0.0;

            // Normalized distance [0, 1]
            const normDistance = maxDistance > minDistance
                ? (r.totalDistanceKm - minDistance) / (maxDistance - minDistance)
                : 0.0;

            // Normalized weather risk [0, 1] (defaults to 0.5 if unavailable)
            const normRisk = riskInfo.averageRiskScore !== null
                ? riskInfo.averageRiskScore
                : 0.50;

            // Severe penalty: heavy bias against routes through severe storms
            const severePenalty = riskInfo.hasSevere ? 2.5 : 0.0;

            // Uncertainty penalty if weather is unavailable for some checkpoints
            const uncertaintyPenalty = (riskInfo.unavailableCount / Math.max(1, r.checkpoints.length)) * 0.2;

            const compositeScore = Math.round(
                (timeWeight * normDuration +
                    distWeight * normDistance +
                    safetyWeight * normRisk +
                    severePenalty +
                    uncertaintyPenalty) * 1000
            ) / 1000;

            return {
                ...r,
                overallRiskTier: riskInfo.overallRiskLevel,
                overallRiskScore: riskInfo.averageRiskScore,
                overallRiskColor: riskInfo.overallRiskColor,
                overallRiskLevel: riskInfo.overallRiskLevel,
                averageRiskScore: riskInfo.averageRiskScore,
                maxRiskScore: riskInfo.maxRiskScore,
                compositeScore,
                rank: 0,
                recommendationReason: '',
                isRecommended: false,
            } as any;
        });

        // 3. Sort by ascending composite score (lowest score is best)
        evaluatedRoutes.sort((a, b) => (a.compositeScore ?? Infinity) - (b.compositeScore ?? Infinity));

        // 4. Generate recommendation explanations
        const fastestRoute = [...evaluatedRoutes].sort((a, b) => a.totalDurationMinutes - b.totalDurationMinutes)[0];

        evaluatedRoutes.forEach((route, idx) => {
            route.rank = idx + 1;
            route.isRecommended = idx === 0;

            if (idx === 0) {
                if (route.id === fastestRoute.id && route.overallRiskLevel === 'LOW') {
                    route.recommendationReason = 'Optimal: Fastest travel time with clear, low-risk weather conditions.';
                } else if (route.overallRiskLevel === 'LOW' && fastestRoute.overallRiskLevel !== 'LOW') {
                    const extraMins = Math.round(route.totalDurationMinutes - fastestRoute.totalDurationMinutes);
                    route.recommendationReason = extraMins > 0
                        ? `Weather-Safe: Adds ~${extraMins} mins, but completely avoids hazardous weather on the fastest route.`
                        : 'Optimal: Safest and fastest route overall.';
                } else if (route.overallRiskLevel === 'MODERATE') {
                    route.recommendationReason = 'Recommended balance of travel time and moderate weather conditions.';
                } else {
                    route.recommendationReason = 'Best available option among current highway choices.';
                }
            } else {
                if (route.overallRiskLevel === 'SEVERE') {
                    route.recommendationReason = 'Not recommended: Route encounters severe weather hazard corridors.';
                } else if (route.totalDurationMinutes > evaluatedRoutes[0].totalDurationMinutes) {
                    const extraMins = Math.round(route.totalDurationMinutes - evaluatedRoutes[0].totalDurationMinutes);
                    route.recommendationReason = `Alternative option (+${extraMins} mins longer).`;
                } else {
                    route.recommendationReason = 'Alternative driving route.';
                }
            }
        });

        return evaluatedRoutes;
    }
}

export const routeOptimizerService = new RouteOptimizerService();
