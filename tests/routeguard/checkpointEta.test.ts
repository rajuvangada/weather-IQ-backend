import { sampleRouteCheckpoints, haversineDistanceKm } from '../../src/routeguard/services/checkpointSampler.js';
import { OSRMRouteStep } from '../../src/routeguard/services/osrmService.js';

describe('Checkpoint Sampler & Step-Duration ETA Interpolation Tests', () => {
  const departure = new Date('2026-10-21T10:00:00.000Z');

  // Straight line geometry from (12.0, 77.0) to (12.4, 77.0) (~44.4 km)
  const straightGeometry: [number, number][] = [
    [12.000, 77.000],
    [12.100, 77.000],
    [12.200, 77.000],
    [12.300, 77.000],
    [12.400, 77.000],
  ];

  const totalDuration = 2400; // 40 minutes (2400 seconds)

  const realisticSteps: OSRMRouteStep[] = [
    { distance: 11100, duration: 900, name: 'City Boulevard' },   // Slow city leg
    { distance: 22200, duration: 900, name: 'Express Highway' },   // Fast highway leg
    { distance: 11100, duration: 600, name: 'Outer Ring Road' },   // Moderate leg
  ];

  it('Generates checkpoints with strictly non-decreasing distances and monotonic ETAs', () => {
    const checkpoints = sampleRouteCheckpoints(
      straightGeometry,
      totalDuration,
      departure,
      10, // 10 km default spacing
      'Start City',
      'End City',
      realisticSteps
    );

    expect(checkpoints.length).toBeGreaterThanOrEqual(3);

    // Anchor verification
    expect(checkpoints[0].distanceFromStartKm).toBe(0);
    expect(checkpoints[0].name).toBe('Start City');
    expect(new Date(checkpoints[0].estimatedArrivalTime).getTime()).toBe(departure.getTime());

    const lastCp = checkpoints[checkpoints.length - 1];
    expect(lastCp.name).toBe('End City');
    expect(new Date(lastCp.estimatedArrivalTime).getTime()).toBe(departure.getTime() + totalDuration * 1000);

    // Strictly monotonic validation
    for (let i = 1; i < checkpoints.length; i++) {
      expect(checkpoints[i].distanceFromStartKm).toBeGreaterThanOrEqual(checkpoints[i - 1].distanceFromStartKm);
      const prevEta = new Date(checkpoints[i - 1].estimatedArrivalTime).getTime();
      const currEta = new Date(checkpoints[i].estimatedArrivalTime).getTime();
      expect(currEta).toBeGreaterThanOrEqual(prevEta);
      expect(checkpoints[i].etaMethod).toBe('step_duration');
    }
  });

  it('Applies short route rule for routes <= 25 km (samples origin, midpoint, destination)', () => {
    // Short route ~11 km
    const shortGeometry: [number, number][] = [
      [12.00, 77.00],
      [12.05, 77.00],
      [12.10, 77.00],
    ];

    const checkpoints = sampleRouteCheckpoints(
      shortGeometry,
      600,
      departure,
      10,
      'Origin',
      'Destination'
    );

    expect(checkpoints).toHaveLength(3);
    expect(checkpoints[0].distanceFromStartKm).toBe(0);
    expect(checkpoints[1].name).toContain('Checkpoint 1');
    expect(checkpoints[2].name).toBe('Destination');
  });

  it('Clamps requested interval to [4, 20] km per Blueprint §10', () => {
    // Attempt spacing = 2 km (below min 4 km)
    const cpsBelow = sampleRouteCheckpoints(
      straightGeometry,
      totalDuration,
      departure,
      2 // Should clamp to 4 km
    );

    // Attempt spacing = 50 km (above max 20 km)
    const cpsAbove = sampleRouteCheckpoints(
      straightGeometry,
      totalDuration,
      departure,
      50 // Should clamp to 20 km
    );

    expect(cpsBelow.length).toBeGreaterThan(cpsAbove.length);
  });

  it('Gracefully falls back to linear ETA interpolation when step data is missing', () => {
    const checkpoints = sampleRouteCheckpoints(
      straightGeometry,
      totalDuration,
      departure,
      10,
      'Start',
      'End',
      [] // Empty steps
    );

    expect(checkpoints.length).toBeGreaterThanOrEqual(2);
    expect(checkpoints[1].etaMethod).toBe('linear');
    const midEta = new Date(checkpoints[1].estimatedArrivalTime).getTime();
    expect(midEta).toBeGreaterThan(departure.getTime());
  });
});
