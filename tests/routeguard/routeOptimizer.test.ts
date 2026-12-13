import { RouteOptimizerService } from '../../src/routeguard/services/routeOptimizerService.js';
import { RouteCheckpoint } from '../../src/routeguard/services/types.js';

describe('RouteGuard Route Optimizer Service', () => {
    let optimizer: RouteOptimizerService;

    beforeEach(() => {
        optimizer = new RouteOptimizerService();
    });

    test('aggregateRouteRisk identifies severe checkpoint', () => {
        const checkpoints: RouteCheckpoint[] = [
            {
                index: 0,
                lat: 12.0,
                lon: 77.0,
                name: 'Origin',
                distanceFromStartKm: 0,
                segmentDistanceKm: 0,
                estimatedArrival: new Date().toISOString(),
                riskScore: 0.1,
                riskLevel: 'LOW',
                riskColor: '#10B981',
            },
            {
                index: 1,
                lat: 12.2,
                lon: 77.2,
                name: 'Mid',
                distanceFromStartKm: 30,
                segmentDistanceKm: 30,
                estimatedArrival: new Date().toISOString(),
                riskScore: 0.85,
                riskLevel: 'SEVERE',
                riskColor: '#EF4444',
            },
        ];

        const agg = optimizer.aggregateRouteRisk(checkpoints);
        expect(agg.hasSevere).toBe(true);
        expect(agg.overallRiskLevel).toBe('SEVERE');
        expect(agg.overallRiskColor).toBe('#EF4444');
    });

    test('aggregateRouteRisk marks UNAVAILABLE when all checkpoints lack data', () => {
        const checkpoints: RouteCheckpoint[] = [
            {
                index: 0,
                lat: 12.0,
                lon: 77.0,
                name: 'Origin',
                distanceFromStartKm: 0,
                segmentDistanceKm: 0,
                estimatedArrival: new Date().toISOString(),
                riskScore: null,
                riskLevel: 'UNAVAILABLE',
                riskColor: '#94A3B8',
            },
        ];

        const agg = optimizer.aggregateRouteRisk(checkpoints);
        expect(agg.overallRiskLevel).toBe('UNAVAILABLE');
        expect(agg.overallRiskColor).toBe('#94A3B8');
        expect(agg.averageRiskScore).toBeNull();
    });

    test('rankRoutes prefers route avoiding severe weather even if slightly longer', () => {
        const routeA = {
            id: 'route-1',
            name: 'Highway A (Fastest but Stormy)',
            summary: 'via Highway A',
            totalDistanceKm: 100,
            totalDurationMinutes: 80, // faster
            departureTime: new Date().toISOString(),
            estimatedArrivalTime: new Date().toISOString(),
            geometry: [[12.0, 77.0], [12.9, 77.9]] as [number, number][],
            checkpoints: [
                {
                    index: 0,
                    lat: 12.0,
                    lon: 77.0,
                    name: 'Origin',
                    distanceFromStartKm: 0,
                    segmentDistanceKm: 0,
                    estimatedArrival: new Date().toISOString(),
                    riskScore: 0.88,
                    riskLevel: 'SEVERE' as const,
                    riskColor: '#EF4444',
                },
            ],
        };

        const routeB = {
            id: 'route-2',
            name: 'Highway B (Clear & Safe)',
            summary: 'via Highway B',
            totalDistanceKm: 112, // +12 km
            totalDurationMinutes: 92, // +12 mins
            departureTime: new Date().toISOString(),
            estimatedArrivalTime: new Date().toISOString(),
            geometry: [[12.0, 77.0], [12.9, 77.9]] as [number, number][],
            checkpoints: [
                {
                    index: 0,
                    lat: 12.0,
                    lon: 77.0,
                    name: 'Origin',
                    distanceFromStartKm: 0,
                    segmentDistanceKm: 0,
                    estimatedArrival: new Date().toISOString(),
                    riskScore: 0.12,
                    riskLevel: 'LOW' as const,
                    riskColor: '#10B981',
                },
            ],
        };

        const ranked = optimizer.rankRoutes([routeA, routeB], 0.40, 0.35);
        expect(ranked[0].id).toBe('route-2'); // Route B is recommended!
        expect(ranked[0].isRecommended).toBe(true);
        expect(ranked[0].recommendationReason).toContain('Weather-Safe');
    });
});
