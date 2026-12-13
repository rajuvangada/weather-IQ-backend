import {
    haversineDistanceKm,
    sampleRouteCheckpoints,
} from '../../src/routeguard/services/checkpointSampler.js';

describe('RouteGuard Checkpoint Sampler Service', () => {
    describe('haversineDistanceKm', () => {
        test('calculates correct distance between Bangalore and Chennai (~290 km direct)', () => {
            const blrLat = 12.9716, blrLon = 77.5946;
            const maaLat = 13.0827, maaLon = 80.2707;
            const dist = haversineDistanceKm(blrLat, blrLon, maaLat, maaLon);
            expect(dist).toBeGreaterThan(280);
            expect(dist).toBeLessThan(310);
        });

        test('returns zero for identical coordinates', () => {
            expect(haversineDistanceKm(12.5, 77.5, 12.5, 77.5)).toBe(0);
        });
    });

    describe('sampleRouteCheckpoints', () => {
        test('samples a long highway route into roughly 25 km checkpoints', () => {
            // Simulated 100 km line with 20 points
            const geometry: [number, number][] = [];
            for (let i = 0; i <= 20; i++) {
                // Moving north ~1 degree latitude is ~111 km
                geometry.push([12.0 + (i / 20) * 0.9, 77.0]);
            }

            const departure = new Date('2026-10-21T08:00:00Z');
            const totalDurationSeconds = 7200; // 2 hours

            const checkpoints = sampleRouteCheckpoints(
                geometry,
                totalDurationSeconds,
                departure,
                25,
                'Start City',
                'End City'
            );

            expect(checkpoints.length).toBeGreaterThanOrEqual(4);
            expect(checkpoints.length).toBeLessThanOrEqual(7);

            // First checkpoint is origin
            expect(checkpoints[0].name).toBe('Start City');
            expect(checkpoints[0].distanceFromStartKm).toBe(0);
            expect(new Date(checkpoints[0].estimatedArrival).getTime()).toBe(departure.getTime());

            // Last checkpoint is destination
            const last = checkpoints[checkpoints.length - 1];
            expect(last.name).toBe('End City');
            expect(last.distanceFromStartKm).toBeGreaterThan(90);
            expect(new Date(last.estimatedArrival).getTime()).toBe(departure.getTime() + totalDurationSeconds * 1000);

            // Checkpoints must have strictly monotonic arrival times
            for (let i = 1; i < checkpoints.length; i++) {
                const prev = new Date(checkpoints[i - 1].estimatedArrival).getTime();
                const curr = new Date(checkpoints[i].estimatedArrival).getTime();
                expect(curr).toBeGreaterThan(prev);
                expect(checkpoints[i].distanceFromStartKm).toBeGreaterThanOrEqual(checkpoints[i - 1].distanceFromStartKm);
            }
        });

        test('handles short routes gracefully with midpoint', () => {
            const geometry: [number, number][] = [
                [12.97, 77.59],
                [12.98, 77.60],
                [13.00, 77.62],
            ];
            const departure = new Date();
            const checkpoints = sampleRouteCheckpoints(geometry, 1200, departure, 25);
            expect(checkpoints.length).toBeGreaterThanOrEqual(2);
        });

        test('handles empty geometry without throwing', () => {
            const checkpoints = sampleRouteCheckpoints([], 0, new Date());
            expect(checkpoints).toEqual([]);
        });
    });
});
