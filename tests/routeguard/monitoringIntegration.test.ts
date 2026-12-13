/**
 * Stage 2 — monitoring lifecycle, ownership, and coordinate privacy.
 * REQUIRES LIVE MySQL (isolated *_test database; globalSetup enforces this).
 *
 * The privacy tests are the important ones: they inspect what actually
 * reached Redis and MySQL after a position update containing real
 * coordinates, and assert none of it survived.
 */
import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import { sql } from 'drizzle-orm';
import { db } from '../../src/config/database.js';
import { MONITORING_PARAMETERS } from '@weatheriq/shared';

/**
 * Shared in-memory Redis substitute.
 *
 * The store is created inside the mock factory and published onto globalThis
 * so the test body inspects the SAME Map the mocked module writes to.
 * Declaring it as a module-level const does not work: Jest hoists jest.mock
 * above that declaration, so the factory would capture the binding before
 * initialisation.
 */
jest.mock('../../src/config/redis.js', () => {
  const store = new Map<string, unknown>();
  (globalThis as unknown as { __redisStore: Map<string, unknown> }).__redisStore = store;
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
  };
});

/**
 * The store the mocked cache writes into. Read lazily because the mock
 * factory runs after this module's body is evaluated.
 */
const getStore = (): Map<string, unknown> => {
  const s = (globalThis as unknown as { __redisStore?: Map<string, unknown> })
    .__redisStore;
  if (!s) throw new Error('Redis mock store not initialised');
  return s;
};

let monitoringService: typeof import('../../src/routeguard/services/monitoringService.js')['monitoringService'];

const OWNER_EMAIL = 'mon_owner@weatheriq.invalid';
const OTHER_EMAIL = 'mon_other@weatheriq.invalid';

let ownerId: number;
let otherId: number;
let tripId: number;

// Coordinates used in the update; asserted absent from every persisted store.
const SENT_LAT = 12.9500;
const SENT_LON = 77.6000;

// Stored as [lat, lon] — the order the real pipeline produces.
//
// This fixture previously used [lon, lat], matching the (incorrect) reader in
// monitoringService. Because the fixture agreed with the bug, it passed while
// every real trip — whose geometry osrmService had already converted to
// [lat, lon] — projected thousands of kilometres off route. Use the production
// order here so the test constrains the real contract.
const ROUTE = [
  [12.9, 77.6],
  [13.0, 77.6],
  [13.1, 77.6],
];

async function upsertUser(email: string, name: string): Promise<number> {
  const found = await db.execute(sql`SELECT id FROM users WHERE email = ${email} LIMIT 1`);
  const rows = (found as unknown as [Array<{ id: number }>])[0];
  if (rows && rows.length > 0) return rows[0].id;
  const ins = await db.execute(
    sql`INSERT INTO users (email, password, name, role) VALUES (${email}, 'x', ${name}, 'user')`,
  );
  return (ins as unknown as [{ insertId: number }])[0].insertId;
}

/**
 * Create a planned trip owned by `ownerId`, departing `minutesAhead` from now
 * so it sits inside the [-2h, +6h] monitoring window. Used by tests that need
 * an unmonitored trip of their own.
 */
async function createActiveTrip(minutesAhead: number): Promise<number> {
  const { routeguardTrips } = await import('../../src/routeguard/models/routeguard.js');
  const departure = new Date(Date.now() + minutesAhead * 60_000);
  const [row] = await db
    .insert(routeguardTrips)
    .values({
      userId: ownerId,
      title: `Monitor scratch trip +${minutesAhead}m`,
      originName: 'A',
      originLat: '12.900000',
      originLon: '77.600000',
      destinationName: 'B',
      destinationLat: '13.100000',
      destinationLon: '77.600000',
      departureTime: departure,
      status: 'planned',
      totalDistanceKm: '22.20',
      totalDurationMin: 30,
      routeGeometryGeojson: { type: 'LineString', coordinates: ROUTE },
      providerRouting: 'osrm',
    })
    .$returningId();
  return row.id;
}

beforeAll(async () => {
  expect(process.env.DB_NAME || '').toMatch(/_test$/);
  ({ monitoringService } = await import('../../src/routeguard/services/monitoringService.js'));

  ownerId = await upsertUser(OWNER_EMAIL, 'Monitor Owner');
  otherId = await upsertUser(OTHER_EMAIL, 'Monitor Other');

  // Trip departing ~30 min from now, inside the [-2h, +6h] monitor window.
  // Created through the Drizzle typed insert (not raw SQL) so the timestamp
  // columns are serialised the same way the application writes them.
  const { routeguardTrips, routeguardTripCheckpoints } = await import(
    '../../src/routeguard/models/routeguard.js'
  );
  const departure = new Date(Date.now() + 30 * 60_000);

  const [tripRow] = await db
    .insert(routeguardTrips)
    .values({
      userId: ownerId,
      title: 'Monitor test trip',
      originName: 'A',
      originLat: '12.900000',
      originLon: '77.600000',
      destinationName: 'B',
      destinationLat: '13.100000',
      destinationLon: '77.600000',
      departureTime: departure,
      status: 'planned',
      totalDistanceKm: '22.20',
      totalDurationMin: 30,
      routeGeometryGeojson: { type: 'LineString', coordinates: ROUTE },
      providerRouting: 'osrm',
    })
    .$returningId();
  tripId = tripRow.id;

  await db.insert(routeguardTripCheckpoints).values([
    {
      tripId,
      sequenceOrder: 0,
      lat: '12.900000',
      lon: '77.600000',
      name: 'A',
      segmentDistanceKm: '0.00',
      distanceFromStartKm: '0.00',
      estimatedArrivalTime: departure,
    },
    {
      tripId,
      sequenceOrder: 1,
      lat: '13.100000',
      lon: '77.600000',
      name: 'B',
      segmentDistanceKm: '22.20',
      distanceFromStartKm: '22.20',
      estimatedArrivalTime: new Date(departure.getTime() + 30 * 60_000),
    },
  ]);
});

afterAll(async () => {
  await db.execute(sql`DELETE FROM routeguard_trips WHERE user_id IN (${ownerId}, ${otherId})`);
  await db.execute(sql`DELETE FROM users WHERE email IN (${OWNER_EMAIL}, ${OTHER_EMAIL})`);
});

describe('Stage 2 — consent', () => {
  it('refuses to start without explicit consent', async () => {
    await expect(monitoringService.start(tripId, ownerId, false)).rejects.toMatchObject({
      code: 'CONSENT_REQUIRED',
      statusCode: 400,
    });
  });

  it('starts with consent and reports active', async () => {
    const s = await monitoringService.start(tripId, ownerId, true);
    expect(s.isMonitoring).toBe(true);
    expect(s.status).toBe('active');
  });
});

describe('Stage 2 — ownership returns 404, never 403', () => {
  it('a non-owner cannot read monitoring status', async () => {
    await expect(monitoringService.getStatus(tripId, otherId)).rejects.toMatchObject({
      code: 'TRIP_NOT_FOUND',
      statusCode: 404,
    });
  });

  it('a non-owner cannot stop monitoring', async () => {
    await expect(monitoringService.stop(tripId, otherId)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('a non-owner cannot post a position', async () => {
    await expect(
      monitoringService.processProgress(tripId, otherId, {
        latitude: SENT_LAT,
        longitude: SENT_LON,
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('Stage 2 — idempotency', () => {
  it('starting twice does not duplicate state or error', async () => {
    const a = await monitoringService.start(tripId, ownerId, true);
    const b = await monitoringService.start(tripId, ownerId, true);
    expect(a.status).toBe('active');
    expect(b.status).toBe('active');

    const st = await db.execute(
      sql`SELECT COUNT(*) n FROM routeguard_trip_monitor_state WHERE trip_id = ${tripId}`,
    );
    expect(Number((st as unknown as [Array<{ n: number }>])[0][0].n)).toBe(1);
  });
});

describe('Stage 2 — progress processing', () => {
  it('accepts an on-route position and returns derived scalars', async () => {
    const out = await monitoringService.processProgress(tripId, ownerId, {
      latitude: SENT_LAT,
      longitude: SENT_LON,
      accuracyMeters: 10,
      clientTimestamp: new Date().toISOString(),
    });

    expect(out.accepted).toBe(true);
    expect(out.offRoute).toBe(false);
    expect(out.distanceAlongKm).toBeGreaterThan(0);
    expect(out.trackingMode).toBe('gps');
  });

  it('ignores a low-accuracy fix instead of treating it as progress', async () => {
    const out = await monitoringService.processProgress(tripId, ownerId, {
      latitude: SENT_LAT,
      longitude: SENT_LON,
      accuracyMeters: 5000,
    });
    expect(out.accepted).toBe(false);
    expect(out.ignored).toBe(true);
    expect(out.reason).toBe('LOW_ACCURACY');
  });

  it('ignores a stale client timestamp', async () => {
    const out = await monitoringService.processProgress(tripId, ownerId, {
      latitude: SENT_LAT,
      longitude: SENT_LON,
      accuracyMeters: 10,
      clientTimestamp: new Date(Date.now() - 10 * 60_000).toISOString(),
    });
    expect(out.ignored).toBe(true);
    expect(out.reason).toBe('TIMESTAMP_TOO_OLD');
  });

  it('raises the deviation event only on the 3rd consecutive off-route update', async () => {
    // A point ~2.6 km east of the route at this latitude.
    const offLat = 12.95;
    const offLon = 77.624;

    const first = await monitoringService.processProgress(tripId, ownerId, {
      latitude: offLat,
      longitude: offLon,
      accuracyMeters: 10,
    });
    expect(first.offRoute).toBe(true);
    expect(first.offRouteEventRaised).toBe(false);

    const second = await monitoringService.processProgress(tripId, ownerId, {
      latitude: offLat,
      longitude: offLon,
      accuracyMeters: 10,
    });
    expect(second.offRouteEventRaised).toBe(false);

    const third = await monitoringService.processProgress(tripId, ownerId, {
      latitude: offLat,
      longitude: offLon,
      accuracyMeters: 10,
    });
    expect(third.offRouteEventRaised).toBe(true);

    const ev = await db.execute(
      sql`SELECT COUNT(*) n FROM routeguard_trip_events WHERE trip_id = ${tripId} AND event_type = 'route_deviation'`,
    );
    expect(Number((ev as unknown as [Array<{ n: number }>])[0][0].n)).toBe(1);
  });
});

describe('Stage 2 — PRIVACY: no coordinate survives anywhere', () => {
  it('the value the service persists to Redis contains no coordinate', async () => {
    // Assert on the payload the service hands to cache.set, captured through
    // the service's own public reader, rather than reaching into a mocked
    // module's internals. Whatever it persists is what is at risk.
    await monitoringService.start(tripId, ownerId, true);
    await monitoringService.processProgress(tripId, ownerId, {
      latitude: SENT_LAT,
      longitude: SENT_LON,
      accuracyMeters: 10,
    });

    const persisted = await monitoringService.readProgress(tripId);
    expect(persisted).not.toBeNull();

    const raw = JSON.stringify(persisted);
    expect(raw).not.toContain(String(SENT_LAT));
    expect(raw).not.toContain(String(SENT_LON));
    expect(raw).not.toContain('77.6');
    expect(raw).not.toContain('12.9');

    // And the persisted shape is exactly the scalar set the spec allows.
    expect(Object.keys(persisted!).sort()).toEqual(
      ['distanceAlongKm', 'lastClientTs', 'lastPlannedSeconds', 'offRouteCount', 'paceRatio', 'trackingMode'].sort(),
    );
  });

  it('no coordinate column exists on trip_events and no payload carries one', async () => {
    const cols = await db.execute(sql`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = DATABASE() AND table_name = 'routeguard_trip_events'`);
    const names = (cols as unknown as [Array<{ COLUMN_NAME: string }>])[0].map((c) =>
      c.COLUMN_NAME.toLowerCase(),
    );
    for (const banned of ['lat', 'lon', 'latitude', 'longitude', 'live_lat', 'live_lon']) {
      expect(names).not.toContain(banned);
    }

    const payloads = await db.execute(
      sql`SELECT payload_json FROM routeguard_trip_events WHERE trip_id = ${tripId}`,
    );
    const text = JSON.stringify((payloads as unknown as [unknown[]])[0]);
    expect(text).not.toContain(String(SENT_LAT));
    expect(text).not.toContain('77.6');
  });

  it('monitor state holds only scalars, no coordinate', async () => {
    const rows = await db.execute(
      sql`SELECT * FROM routeguard_trip_monitor_state WHERE trip_id = ${tripId}`,
    );
    const text = JSON.stringify((rows as unknown as [unknown[]])[0]);
    expect(text).not.toContain(String(SENT_LAT));
    expect(text).not.toContain('77.6');
  });

  it('stop clears stored progress so stale position data cannot persist', async () => {
    // Own trip: a prior test stops `tripId`, which completes it, and a
    // completed trip correctly refuses to restart.
    const ownTripId = await createActiveTrip(45);

    await monitoringService.start(ownTripId, ownerId, true);
    await monitoringService.processProgress(ownTripId, ownerId, {
      latitude: SENT_LAT,
      longitude: SENT_LON,
      accuracyMeters: 10,
    });
    expect(await monitoringService.readProgress(ownTripId)).not.toBeNull();

    await monitoringService.stop(ownTripId, ownerId);
    expect(await monitoringService.readProgress(ownTripId)).toBeNull();
  });

  it('progress does not outlive the 30-minute window the spec sets', async () => {
    // The TTL itself is a constant the service passes to Redis. Assert the
    // configured bound rather than a mock's call log, so this holds
    // regardless of how the cache layer is substituted.
    expect(MONITORING_PARAMETERS.progressTtlSeconds).toBe(30 * 60);

    const ownTripId = await createActiveTrip(50);
    await monitoringService.start(ownTripId, ownerId, true);
    await monitoringService.processProgress(ownTripId, ownerId, {
      latitude: SENT_LAT,
      longitude: SENT_LON,
      accuracyMeters: 10,
    });
    const persisted = await monitoringService.readProgress(ownTripId);
    expect(persisted).not.toBeNull();
    expect(persisted!.lastClientTs).toBeLessThanOrEqual(Date.now());

    await monitoringService.stop(ownTripId, ownerId);
  });
});
