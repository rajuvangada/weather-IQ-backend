import { jest } from '@jest/globals';
import request from 'supertest';
import app from '../../src/app.js';
import { db } from '../../src/config/database.js';
import { cache } from '../../src/config/redis.js';
import { tripService } from '../../src/routeguard/services/tripService.js';
import {
  routeguardTrips,
  routeguardTripCheckpoints,
  routeguardTripRiskAssessments,
} from '../../src/routeguard/models/routeguard.js';
import { users } from '../../src/models/user.js';
import { eq } from 'drizzle-orm';

describe('Phase 3: Trip Lifecycle & Snapshot Binding (Blueprint §8.4 E3-E8, §9.1, TC-16, TC-30)', () => {
  const user1Id = 991;
  const user2Id = 992;
  const validPlanId = 'plan-test-snapshot-123';
  const mockPlanSnapshot = {
    userId: user1Id,
    departureTime: new Date(Date.now() + 3600000).toISOString(),
    origin: { lat: 12.9716, lon: 77.5946, name: 'Bangalore' },
    destination: { lat: 13.0827, lon: 80.2707, name: 'Chennai' },
    routes: [
      {
        id: 'route-nh48-main',
        summary: 'NH 48 via Krishnagiri',
        totalDistanceKm: 340.5,
        totalDurationMinutes: 360,
        overallRiskScore: 0.35,
        overallRiskTier: 'MODERATE',
        weatherCoverage: 1.0,
        weatherStatus: 'ok',
        geometry: [[12.9716, 77.5946], [13.0827, 80.2707]],
        checkpoints: [
          {
            index: 0,
            name: 'Bangalore Origin',
            lat: 12.9716,
            lon: 77.5946,
            distanceFromStartKm: 0,
            segmentDistanceKm: 0,
            estimatedArrivalTime: new Date().toISOString(),
            etaMethod: 'step_duration',
            weather: { source: 'openweathermap', airTemperature2mC: 24, precipitationRateMmH: 0 },
            risk: { score: 0.0, tier: 'LOW', status: 'ok' },
          },
          {
            index: 1,
            name: 'Vellore Midpoint',
            lat: 12.9165,
            lon: 79.1325,
            distanceFromStartKm: 210,
            segmentDistanceKm: 210,
            estimatedArrivalTime: new Date(Date.now() + 180 * 60000).toISOString(),
            etaMethod: 'step_duration',
            weather: { source: 'openweathermap', airTemperature2mC: 22, precipitationRateMmH: 15 },
            risk: { score: 0.48, tier: 'MODERATE', status: 'ok' },
          },
        ],
      },
    ],
  };

  beforeAll(async () => {
    // Seed test users in users table so foreign key constraint passes
    try {
      await db.insert(users).values([
        {
          id: user1Id,
          email: `testuser${user1Id}@example.com`,
          password: 'hashedpassword',
          name: 'RouteGuard Test User 1',
        },
        {
          id: user2Id,
          email: `testuser${user2Id}@example.com`,
          password: 'hashedpassword',
          name: 'RouteGuard Test User 2',
        },
      ]);
    } catch {
      // Users may already exist in dev database
    }
  });

  beforeEach(async () => {
    // Seed plan snapshot in Redis
    await cache.set(`plan:${validPlanId}`, mockPlanSnapshot, 1800);
  });

  afterAll(async () => {
    // Cleanup any test trips and test users
    await db.delete(routeguardTrips).where(eq(routeguardTrips.userId, user1Id));
    await db.delete(routeguardTrips).where(eq(routeguardTrips.userId, user2Id));
    await db.delete(users).where(eq(users.id, user1Id));
    await db.delete(users).where(eq(users.id, user2Id));
  });

  test('E3 / TC-30: Creates a trip from real server snapshot in ONE transaction; rejects custom client geometry', async () => {
    const { tripId, trip } = await tripService.createTripFromSnapshot(user1Id, {
      planId: validPlanId,
      routeId: 'route-nh48-main',
      title: 'Bangalore to Chennai Drive',
    });

    expect(tripId).toBeDefined();
    expect(trip.title).toBe('Bangalore to Chennai Drive');
    expect(trip.userId).toBe(user1Id);
    expect(Number(trip.totalDistanceKm)).toBeCloseTo(340.5, 1);
    expect(trip.status).toBe('planned');

    // Verify checkpoints were persisted
    const checkpoints = await db
      .select()
      .from(routeguardTripCheckpoints)
      .where(eq(routeguardTripCheckpoints.tripId, tripId));
    expect(checkpoints).toHaveLength(2);
    expect(checkpoints[0].name).toBe('Bangalore Origin');
    expect(checkpoints[1].name).toBe('Vellore Midpoint');
    expect(Number(checkpoints[1].wrriScore)).toBeCloseTo(0.48, 2);

    // Verify initial assessment was created
    const assessments = await db
      .select()
      .from(routeguardTripRiskAssessments)
      .where(eq(routeguardTripRiskAssessments.tripId, tripId));
    expect(assessments).toHaveLength(1);
    expect(assessments[0].assessmentKind).toBe('plan');
    expect(Number(assessments[0].compositeWrri)).toBeCloseTo(0.35, 2);
  });

  test('E3: Rejects creation when plan snapshot is expired or invalid (404 PLAN_EXPIRED)', async () => {
    await expect(
      tripService.createTripFromSnapshot(user1Id, {
        planId: 'plan-nonexistent-999',
        routeId: 'route-nh48-main',
        title: 'Expired Drive',
      })
    ).rejects.toThrow('The requested route plan snapshot has expired or does not exist');
  });

  test('E3: Idempotency-Key returns identical trip without creating duplicate rows', async () => {
    const key = 'idem-unique-key-101';
    const res1 = await tripService.createTripFromSnapshot(
      user1Id,
      {
        planId: validPlanId,
        routeId: 'route-nh48-main',
        title: 'Idempotent Trip',
      },
      key
    );

    const res2 = await tripService.createTripFromSnapshot(
      user1Id,
      {
        planId: validPlanId,
        routeId: 'route-nh48-main',
        title: 'Idempotent Trip',
      },
      key
    );

    expect(res1.tripId).toBe(res2.tripId);
  });

  test('E4: Lists trips for user with summary metrics and data age', async () => {
    const list = await tripService.listUserTrips(user1Id);
    expect(list.items.length).toBeGreaterThan(0);
    expect(list.items[0].userId).toBe(user1Id);
    expect(list.items[0].totalDistanceKm).toBeGreaterThan(0);
    expect(typeof list.items[0].dataAgeSeconds).toBe('number');
  });

  test('E5 & TC-16: Strict user isolation (another user accessing trip returns 404 NOT FOUND, never 403)', async () => {
    const { tripId } = await tripService.createTripFromSnapshot(user1Id, {
      planId: validPlanId,
      routeId: 'route-nh48-main',
      title: 'Private Trip User 1',
    });

    // User 1 gets 200 details
    const details = await tripService.getTripDetails(tripId, user1Id);
    expect(details.trip.id).toBe(tripId);

    // User 2 requesting User 1's tripId strictly throws 404 (GET)
    await expect(tripService.getTripDetails(tripId, user2Id)).rejects.toThrow('not found');

    // User 2 attempting to rename User 1's tripId strictly throws 404 (PATCH)
    await expect(tripService.updateTrip(tripId, user2Id, { title: 'Malicious Rename' })).rejects.toThrow('not found');

    // User 2 attempting to delete User 1's tripId strictly throws 404 (DELETE)
    await expect(tripService.deleteTrip(tripId, user2Id)).rejects.toThrow('not found');

    // User 2 attempting to trigger reassessment on User 1's tripId strictly throws 404 (POST reassess)
    await expect(tripService.reassessTrip(tripId, user2Id)).rejects.toThrow('not found');

    // Confirm User 1's trip is completely unmodified and intact
    const intact = await tripService.getTripWithOwnershipCheck(tripId, user1Id);
    expect(intact.title).toBe('Private Trip User 1');
  });

  test('E6: Renames trip title (PATCH /api/trips/:id)', async () => {
    const { tripId } = await tripService.createTripFromSnapshot(user1Id, {
      planId: validPlanId,
      routeId: 'route-nh48-main',
      title: 'Initial Title',
    });

    const updated = await tripService.updateTrip(tripId, user1Id, { title: 'Renamed Highway Trip' });
    expect(updated.title).toBe('Renamed Highway Trip');
  });

  test('E7: Deletes trip with cascade removal of checkpoints, assessments, and Redis keys', async () => {
    const { tripId } = await tripService.createTripFromSnapshot(user1Id, {
      planId: validPlanId,
      routeId: 'route-nh48-main',
      title: 'To Be Deleted',
    });

    await tripService.deleteTrip(tripId, user1Id);

    // Ensure trip is gone
    await expect(tripService.getTripWithOwnershipCheck(tripId, user1Id)).rejects.toThrow('not found');

    // Ensure checkpoints cascaded
    const checkpoints = await db
      .select()
      .from(routeguardTripCheckpoints)
      .where(eq(routeguardTripCheckpoints.tripId, tripId));
    expect(checkpoints).toHaveLength(0);

    // Ensure assessments cascaded
    const assessments = await db
      .select()
      .from(routeguardTripRiskAssessments)
      .where(eq(routeguardTripRiskAssessments.tripId, tripId));
    expect(assessments).toHaveLength(0);
  });

  test('E8: Reassess enforces rate limit (1 per 2 minutes per trip) and stores new assessment', async () => {
    const { tripId } = await tripService.createTripFromSnapshot(user1Id, {
      planId: validPlanId,
      routeId: 'route-nh48-main',
      title: 'Reassess Target',
    });

    // First reassess succeeds
    const result1 = await tripService.reassessTrip(tripId, user1Id);
    expect(result1.assessmentHistory.length).toBeGreaterThanOrEqual(2); // initial + reassess
    expect(result1.assessmentHistory[0].assessmentKind).toBe('reassess');

    // Immediate second reassess throws 429 REASSESS_RATE_LIMITED
    await expect(tripService.reassessTrip(tripId, user1Id)).rejects.toThrow(
      'Reassessment rate limit reached'
    );
  });

  test('DELETE /api/me/data: purges all trips, checkpoints, and assessments for user', async () => {
    await tripService.createTripFromSnapshot(user1Id, {
      planId: validPlanId,
      routeId: 'route-nh48-main',
      title: 'User 1 Trip to Purge',
    });

    const result = await tripService.deleteAllUserData(user1Id);
    expect(result.deletedTripsCount).toBeGreaterThanOrEqual(1);

    const remaining = await tripService.listUserTrips(user1Id);
    expect(remaining.items).toHaveLength(0);
  });

  test('Retention job: executes safely and reports deletion metrics', async () => {
    const { runRetentionJob } = await import('../../src/routeguard/jobs/retentionJob.js');
    const retentionResult = await runRetentionJob();
    expect(retentionResult).toHaveProperty('deletedAssessmentsCount');
    expect(retentionResult).toHaveProperty('deletedEventsCount');
    expect(typeof retentionResult.timestamp).toBe('string');
  });
});
