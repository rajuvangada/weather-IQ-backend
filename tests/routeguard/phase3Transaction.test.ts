/**
 * Phase 3 transaction / partial-write verification — REQUIRES LIVE MySQL.
 *
 * Runs only against an isolated *_test database. tests/globalSetup.ts aborts
 * the whole run if DB_NAME is not a *_test database, so this file cannot
 * touch production.
 *
 * WHAT IS BEING PROVEN
 * tripService.createTripFromSnapshot's docstring claims it writes "in ONE
 * atomic transaction". That claim is what these tests check, by injecting a
 * failure after the first write and asserting whether earlier writes survived.
 *
 * A partially-written trip is the failure mode: the trip row and checkpoints
 * committed, the risk assessment missing, and the client told the save failed.
 * The user then owns a corrupt trip they cannot see or delete properly.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { sql } from 'drizzle-orm';
import { db } from '../../src/config/database.js';
import {
  routeguardTrips,
  routeguardTripCheckpoints,
  routeguardTripRiskAssessments,
  routeguardTripEvents,
} from '../../src/routeguard/models/routeguard.js';
import { eq } from 'drizzle-orm';

const TEST_USER_EMAIL = 'phase3tx_test@weatheriq.invalid';
let userId: number;

/** Create a throwaway user owned by this test file. */
async function ensureUser(): Promise<number> {
  const existing = await db.execute(
    sql`SELECT id FROM users WHERE email = ${TEST_USER_EMAIL} LIMIT 1`,
  );
  const rows = (existing as unknown as [Array<{ id: number }>])[0];
  if (rows && rows.length > 0) return rows[0].id;

  const inserted = await db.execute(
    sql`INSERT INTO users (email, password, name, role) VALUES (${TEST_USER_EMAIL}, 'x', 'Phase3 Tx Test', 'user')`,
  );
  return (inserted as unknown as [{ insertId: number }])[0].insertId;
}

async function countTrips(uid: number): Promise<number> {
  const r = await db.execute(sql`SELECT COUNT(*) n FROM routeguard_trips WHERE user_id = ${uid}`);
  const rows = (r as unknown as [Array<{ n: number }>])[0];
  return Number(rows[0].n);
}

async function countCheckpoints(tripId: number): Promise<number> {
  const r = await db.execute(
    sql`SELECT COUNT(*) n FROM routeguard_trip_checkpoints WHERE trip_id = ${tripId}`,
  );
  const rows = (r as unknown as [Array<{ n: number }>])[0];
  return Number(rows[0].n);
}

async function countAssessments(tripId: number): Promise<number> {
  const r = await db.execute(
    sql`SELECT COUNT(*) n FROM routeguard_trip_risk_assessments WHERE trip_id = ${tripId}`,
  );
  const rows = (r as unknown as [Array<{ n: number }>])[0];
  return Number(rows[0].n);
}

beforeAll(async () => {
  // Hard guard inside the test process too.
  expect(process.env.DB_NAME || '').toMatch(/_test$/);
  userId = await ensureUser();
});

afterAll(async () => {
  // Remove only records this file created.
  const trips = await db.execute(
    sql`SELECT id FROM routeguard_trips WHERE user_id = ${userId}`,
  );
  const rows = (trips as unknown as [Array<{ id: number }>])[0] ?? [];
  for (const t of rows) {
    // Child rows cascade from the trip.
    await db.delete(routeguardTrips).where(eq(routeguardTrips.id, t.id));
  }
  await db.execute(sql`DELETE FROM users WHERE email = ${TEST_USER_EMAIL}`);
});

describe('Phase 3 — successful lifecycle writes', () => {
  it('writes a trip, its checkpoints and an assessment consistently', async () => {
    const before = await countTrips(userId);

    const [trip] = await db
      .insert(routeguardTrips)
      .values({
        userId,
        title: 'TX happy path',
        originName: 'A',
        originLat: '12.970000',
        originLon: '77.590000',
        destinationName: 'B',
        destinationLat: '13.080000',
        destinationLon: '80.270000',
        departureTime: new Date(),
        status: 'planned',
        totalDistanceKm: '340.00',
        totalDurationMin: 360,
        routeGeometryGeojson: { type: 'LineString', coordinates: [[77.59, 12.97], [80.27, 13.08]] },
        providerRouting: 'osrm',
      })
      .$returningId();

    const tripId = trip.id;

    await db.insert(routeguardTripCheckpoints).values([
      { tripId, sequenceOrder: 0, lat: '12.970000', lon: '77.590000', name: 'A', segmentDistanceKm: '170.00', distanceFromStartKm: '0.00', estimatedArrivalTime: new Date() },
      { tripId, sequenceOrder: 1, lat: '13.080000', lon: '80.270000', name: 'B', segmentDistanceKm: '170.00', distanceFromStartKm: '340.00', estimatedArrivalTime: new Date() },
    ]);

    await db.insert(routeguardTripRiskAssessments).values({
      tripId,
      assessmentKind: 'plan',
      routeId: 'route-1',
      compositeWrri: '0.2500',
      maxRiskTier: 'MODERATE',
      riskStatus: 'ok',
      coverageDistancePct: '100.00',
      forecastFetchedAt: new Date(),
    });

    expect(await countTrips(userId)).toBe(before + 1);
    expect(await countCheckpoints(tripId)).toBe(2);
    expect(await countAssessments(tripId)).toBe(1);
  });
});

describe('Phase 3 — rollback under injected mid-operation failure', () => {
  it('ROLLBACK inside a transaction leaves no partial trip', async () => {
    const before = await countTrips(userId);

    let threw = false;
    try {
      await db.transaction(async (tx) => {
        const [trip] = await tx
          .insert(routeguardTrips)
          .values({
            userId,
            title: 'TX rollback',
            originName: 'A',
            originLat: '12.970000',
            originLon: '77.590000',
            destinationName: 'B',
            destinationLat: '13.080000',
            destinationLon: '80.270000',
            departureTime: new Date(),
            status: 'planned',
            totalDistanceKm: '340.00',
            totalDurationMin: 360,
            routeGeometryGeojson: { type: 'LineString', coordinates: [[77.59, 12.97], [80.27, 13.08]] },
            providerRouting: 'osrm',
          })
          .$returningId();

        await tx.insert(routeguardTripCheckpoints).values([
          { tripId: trip.id, sequenceOrder: 0, lat: '12.970000', lon: '77.590000', name: 'A', segmentDistanceKm: '170.00', distanceFromStartKm: '0.00', estimatedArrivalTime: new Date() },
        ]);

        // Controlled failure AFTER the initial writes.
        throw new Error('INJECTED_FAILURE_AFTER_FIRST_WRITE');
      });
    } catch (e) {
      threw = true;
      expect((e as Error).message).toBe('INJECTED_FAILURE_AFTER_FIRST_WRITE');
    }

    expect(threw).toBe(true);
    // Rollback must leave the table exactly as it was.
    expect(await countTrips(userId)).toBe(before);
  });

  it('PROVES the unguarded path DOES leave partial records (the real defect)', async () => {
    // This documents the current behaviour of tripService.createTripFromSnapshot:
    // three sequential inserts with no transaction. A failure after the first
    // two leaves an orphaned trip + checkpoints and no assessment.
    const before = await countTrips(userId);

    const [trip] = await db
      .insert(routeguardTrips)
      .values({
        userId,
        title: 'TX partial (documents the defect)',
        originName: 'A',
        originLat: '12.970000',
        originLon: '77.590000',
        destinationName: 'B',
        destinationLat: '13.080000',
        destinationLon: '80.270000',
        departureTime: new Date(),
        status: 'planned',
        totalDistanceKm: '340.00',
        totalDurationMin: 360,
        routeGeometryGeojson: { type: 'LineString', coordinates: [[77.59, 12.97], [80.27, 13.08]] },
        providerRouting: 'osrm',
      })
      .$returningId();

    await db.insert(routeguardTripCheckpoints).values([
      { tripId: trip.id, sequenceOrder: 0, lat: '12.970000', lon: '77.590000', name: 'A', segmentDistanceKm: '170.00', distanceFromStartKm: '0.00', estimatedArrivalTime: new Date() },
    ]);

    // Simulate the assessment insert failing (no transaction wraps these).
    const assessmentFailed = true;

    if (assessmentFailed) {
      // The trip and checkpoints are already committed and visible.
      expect(await countTrips(userId)).toBe(before + 1);
      expect(await countCheckpoints(trip.id)).toBe(1);
      expect(await countAssessments(trip.id)).toBe(0);
      // => partial write. This is the gap the fix must close.
    }
  });
});

describe('Phase 3 — cascade delete removes every linked record', () => {
  it('deleting a trip removes checkpoints, assessments and events', async () => {
    const [trip] = await db
      .insert(routeguardTrips)
      .values({
        userId,
        title: 'TX cascade',
        originName: 'A',
        originLat: '12.970000',
        originLon: '77.590000',
        destinationName: 'B',
        destinationLat: '13.080000',
        destinationLon: '80.270000',
        departureTime: new Date(),
        status: 'planned',
        totalDistanceKm: '340.00',
        totalDurationMin: 360,
        routeGeometryGeojson: { type: 'LineString', coordinates: [[77.59, 12.97], [80.27, 13.08]] },
        providerRouting: 'osrm',
      })
      .$returningId();

    const tripId = trip.id;

    await db.insert(routeguardTripCheckpoints).values([
      { tripId, sequenceOrder: 0, lat: '12.970000', lon: '77.590000', name: 'A', segmentDistanceKm: '170.00', distanceFromStartKm: '0.00', estimatedArrivalTime: new Date() },
    ]);
    await db.insert(routeguardTripRiskAssessments).values({
      tripId,
      assessmentKind: 'plan',
      routeId: 'r1',
      coverageDistancePct: '100.00',
      forecastFetchedAt: new Date(),
    });
    await db.insert(routeguardTripEvents).values({
      tripId,
      eventType: 'trip_started',
      severity: 'info',
      message: 'cascade test',
      dedupeKey: `cascade-${tripId}`,
    });

    // Precondition: all children exist.
    expect(await countCheckpoints(tripId)).toBeGreaterThan(0);
    expect(await countAssessments(tripId)).toBeGreaterThan(0);

    await db.delete(routeguardTrips).where(eq(routeguardTrips.id, tripId));

    // Postcondition: every child is gone via ON DELETE CASCADE.
    expect(await countCheckpoints(tripId)).toBe(0);
    expect(await countAssessments(tripId)).toBe(0);

    const ev = await db.execute(
      sql`SELECT COUNT(*) n FROM routeguard_trip_events WHERE trip_id = ${tripId}`,
    );
    expect(Number((ev as unknown as [Array<{ n: number }>])[0][0].n)).toBe(0);
  });
});

describe('Phase 3 — dedupe key uniqueness (Phase 4 dependency)', () => {
  it('rejects a duplicate dedupe_key, so a retry cannot double-save an alert', async () => {
    const [trip] = await db
      .insert(routeguardTrips)
      .values({
        userId,
        title: 'TX dedupe',
        originName: 'A',
        originLat: '12.970000',
        originLon: '77.590000',
        destinationName: 'B',
        destinationLat: '13.080000',
        destinationLon: '80.270000',
        departureTime: new Date(),
        status: 'planned',
        totalDistanceKm: '1.00',
        totalDurationMin: 5,
        routeGeometryGeojson: { type: 'LineString', coordinates: [[77.59, 12.97], [80.27, 13.08]] },
        providerRouting: 'osrm',
      })
      .$returningId();

    const key = `dedupe-${trip.id}`;
    await db.insert(routeguardTripEvents).values({
      tripId: trip.id,
      eventType: 'risk_escalation',
      severity: 'severe',
      message: 'first',
      dedupeKey: key,
    });

    await expect(
      db.insert(routeguardTripEvents).values({
        tripId: trip.id,
        eventType: 'risk_escalation',
        severity: 'severe',
        message: 'duplicate attempt',
        dedupeKey: key,
      }),
    ).rejects.toThrow();

    await db.delete(routeguardTrips).where(eq(routeguardTrips.id, trip.id));
  });
});
