/**
 * Gate 0 — atomic trip creation.
 *
 * REQUIRES LIVE MySQL, isolated *_test database only.
 * tests/globalSetup.ts aborts the run if DB_NAME is not a *_test database.
 *
 * The defect this guards against: createTripFromSnapshot used to insert the
 * trip, its checkpoints, and the risk assessment sequentially with no
 * transaction. A failure after the first insert left committed orphan rows
 * while the caller received an error. These tests inject a failure at each
 * insert point and assert that NOTHING survives.
 *
 * Redis is mocked so the test needs no running Redis instance; the plan
 * snapshot is supplied through that mock.
 */
import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import { sql } from 'drizzle-orm';
import { db } from '../../src/config/database.js';
import { cache } from '../../src/config/redis.js';

// Mock Redis before importing the service under test.
jest.mock('../../src/config/redis.js', () => {
  const store = new Map<string, unknown>();
  return {
    cache: {
      get: jest.fn(async (k: string) => (store.has(k) ? store.get(k) : null)),
      set: jest.fn(async (k: string, v: unknown) => {
        store.set(k, v);
      }),
      del: jest.fn(async (k: string) => {
        store.delete(k);
      }),
      ttl: jest.fn(async () => -1),
      flush: jest.fn(async () => store.clear()),
    },
    redis: { on: jest.fn(), connect: jest.fn(), status: 'ready' },
    __store: store,
  };
});

let tripService: typeof import('../../src/routeguard/services/tripService.js')['tripService'];

const TEST_EMAIL = 'gate0_tx@weatheriq.invalid';
let userId: number;

const PLAN_ID = 'gate0-plan-1';

function snapshot() {
  return {
    userId: 'anonymous',
    departureTime: new Date().toISOString(),
    origin: { name: 'Bengaluru', lat: 12.97, lon: 77.59 },
    destination: { name: 'Chennai', lat: 13.08, lon: 80.27 },
    routes: [
      {
        id: 'route-1',
        summary: 'Bengaluru to Chennai',
        totalDistanceKm: 340,
        totalDurationMinutes: 360,
        overallRiskScore: 0.25,
        overallRiskTier: 'MODERATE',
        weatherStatus: 'ok',
        weatherCoverage: 1.0,
        geometry: [
          [12.97, 77.59],
          [13.08, 80.27],
        ],
        checkpoints: [
          {
            name: 'Bengaluru',
            lat: 12.97,
            lon: 77.59,
            segmentDistanceKm: 0,
            distanceFromStartKm: 0,
            estimatedArrivalTime: new Date().toISOString(),
            etaMethod: 'step_duration',
            risk: { score: 0.1, tier: 'LOW', status: 'ok' },
            weather: null,
          },
          {
            name: 'Chennai',
            lat: 13.08,
            lon: 80.27,
            segmentDistanceKm: 340,
            distanceFromStartKm: 340,
            estimatedArrivalTime: new Date(Date.now() + 3600_000).toISOString(),
            etaMethod: 'step_duration',
            risk: { score: 0.4, tier: 'MODERATE', status: 'ok' },
            weather: null,
          },
        ],
      },
    ],
  };
}

async function countTrips(uid: number): Promise<number> {
  const r = await db.execute(sql`SELECT COUNT(*) n FROM routeguard_trips WHERE user_id = ${uid}`);
  return Number((r as unknown as [Array<{ n: number }>])[0][0].n);
}

async function countAllChildren(uid: number): Promise<{ cp: number; ra: number }> {
  const cp = await db.execute(
    sql`SELECT COUNT(*) n FROM routeguard_trip_checkpoints c
        JOIN routeguard_trips t ON t.id = c.trip_id WHERE t.user_id = ${uid}`,
  );
  const ra = await db.execute(
    sql`SELECT COUNT(*) n FROM routeguard_trip_risk_assessments a
        JOIN routeguard_trips t ON t.id = a.trip_id WHERE t.user_id = ${uid}`,
  );
  return {
    cp: Number((cp as unknown as [Array<{ n: number }>])[0][0].n),
    ra: Number((ra as unknown as [Array<{ n: number }>])[0][0].n),
  };
}

beforeAll(async () => {
  expect(process.env.DB_NAME || '').toMatch(/_test$/);
  // Imported here (not at module scope) so the jest.mock above is in place.
  ({ tripService } = await import('../../src/routeguard/services/tripService.js'));

  const existing = await db.execute(sql`SELECT id FROM users WHERE email = ${TEST_EMAIL} LIMIT 1`);
  const rows = (existing as unknown as [Array<{ id: number }>])[0];
  if (rows && rows.length > 0) {
    userId = rows[0].id;
  } else {
    const ins = await db.execute(
      sql`INSERT INTO users (email, password, name, role) VALUES (${TEST_EMAIL}, 'x', 'Gate0 Tx', 'user')`,
    );
    userId = (ins as unknown as [{ insertId: number }])[0].insertId;
  }
});

afterAll(async () => {
  await db.execute(sql`DELETE FROM routeguard_trips WHERE user_id = ${userId}`);
  await db.execute(sql`DELETE FROM users WHERE email = ${TEST_EMAIL}`);
});

describe('Gate 0 — successful creation persists every record', () => {
  it('writes trip, checkpoints and assessment together', async () => {
    await cache.set(`plan:${PLAN_ID}`, snapshot(), 900);

    const { tripId } = await tripService.createTripFromSnapshot(userId, {
      planId: PLAN_ID,
      routeId: 'route-1',
      title: 'Gate0 happy path',
    } as never);

    expect(tripId).toBeGreaterThan(0);
    const kids = await countAllChildren(userId);
    expect(kids.cp).toBe(2);
    expect(kids.ra).toBe(1);
  });
});

describe('Gate 0 — rollback when a later insert fails', () => {
  it('checkpoint insert failure leaves NO trip, checkpoints or assessment', async () => {
    const planId = 'gate0-plan-cp-fail';
    await cache.set(`plan:${planId}`, snapshot(), 900);
    const tripsBefore = await countTrips(userId);
    const kidsBefore = await countAllChildren(userId);

    // Force the checkpoint insert to fail by making one row violate the
    // NOT NULL constraint on estimated_arrival_time.
    const bad = snapshot();
    bad.routes[0].checkpoints[0].estimatedArrivalTime = null as never;
    await cache.set(`plan:${planId}`, bad, 900);

    await expect(
      tripService.createTripFromSnapshot(userId, {
        planId,
        routeId: 'route-1',
        title: 'Gate0 cp-fail',
      } as never),
    ).rejects.toThrow();

    // Rollback proof: no new trip, and child counts unchanged from before.
    expect(await countTrips(userId)).toBe(tripsBefore);
    const kids = await countAllChildren(userId);
    expect(kids.cp).toBe(kidsBefore.cp);
    expect(kids.ra).toBe(kidsBefore.ra);
  });

  it('assessment insert failure leaves NO trip and NO checkpoints', async () => {
    const planId = 'gate0-plan-ra-fail';
    const snap = snapshot();
    // Force the assessment insert to fail: overallRiskTier must be a valid enum.
    snap.routes[0].overallRiskTier = 'NOT_A_TIER' as never;
    await cache.set(`plan:${planId}`, snap, 900);

    const tripsBefore = await countTrips(userId);
    const kidsBefore = await countAllChildren(userId);

    await expect(
      tripService.createTripFromSnapshot(userId, {
        planId,
        routeId: 'route-1',
        title: 'Gate0 ra-fail',
      } as never),
    ).rejects.toThrow();

    // The trip AND its already-inserted checkpoints must both be rolled back.
    expect(await countTrips(userId)).toBe(tripsBefore);
    const kids = await countAllChildren(userId);
    expect(kids.cp).toBe(kidsBefore.cp);
    expect(kids.ra).toBe(kidsBefore.ra);
  });
});

describe('Gate 0 — existing validation preserved', () => {
  it('expired plan snapshot still returns PLAN_EXPIRED 404', async () => {
    await expect(
      tripService.createTripFromSnapshot(userId, {
        planId: 'does-not-exist',
        routeId: 'route-1',
        title: 'x',
      } as never),
    ).rejects.toMatchObject({ code: 'PLAN_EXPIRED', statusCode: 404 });
  });

  it('unknown route id still returns ROUTE_NOT_FOUND 404', async () => {
    const planId = 'gate0-plan-badroute';
    await cache.set(`plan:${planId}`, { ...snapshot(), routes: [] }, 900);
    await expect(
      tripService.createTripFromSnapshot(userId, {
        planId,
        routeId: 'nope',
        title: 'x',
      } as never),
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});
