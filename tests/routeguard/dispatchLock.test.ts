/**
 * Stage 4 — distributed dispatch lock and the concurrency defect it fixes.
 *
 * These tests use the REAL Redis client (no cache mock) because the lock IS
 * the exclusion mechanism under test; mocking it would test nothing. The
 * database is the isolated *_test database enforced by globalSetup.
 *
 * Evidence this file exists to lock down: before the lock, two concurrent
 * claim passes against real MySQL both took the same delivery row and
 * incremented `attempts` to 2 — a double send.
 */
// Own lock namespace so this suite never contends with another suite's lock
// when Jest runs files in parallel.
process.env.DISPATCH_LOCK_SCOPE = 'dispatchLockSuite';

import { describe, it, expect, beforeAll, afterAll, beforeEach, jest } from '@jest/globals';
import { sql, eq } from 'drizzle-orm';
import { db } from '../../src/config/database.js';
import { redis } from '../../src/config/redis.js';

let acquireDispatchLock: typeof import('../../src/routeguard/services/dispatchLock.js')['acquireDispatchLock'];
let currentLockToken: typeof import('../../src/routeguard/services/dispatchLock.js')['currentLockToken'];
let isDispatchLocked: typeof import('../../src/routeguard/services/dispatchLock.js')['isDispatchLocked'];
let DISPATCH_LOCK_KEY: string;
let DeliveryServiceCtor: typeof import('../../src/routeguard/services/deliveryService.js')['DeliveryService'];

const OWNER = 'lock_owner@weatheriq.invalid';
let ownerId: number;

const emailSend = jest.fn(async (_o: unknown) => ({ success: true, messageId: 'smtp-1' }));
const smsSend = jest.fn(async (_t: string, _b: string) => ({ success: true, messageId: 'tb-1' }));
const pushSend = jest.fn(async (_u: number, _p: unknown) => ({ success: true }));

function makeService() {
  return new DeliveryServiceCtor({
    sendEmail: emailSend as never,
    sendSMS: smsSend as never,
    sendFCMNotification: pushSend as never,
    emitToUser: null,
  });
}

async function mkUser(email: string) {
  const found = await db.execute(sql`SELECT id FROM users WHERE email = ${email} LIMIT 1`);
  const rows = (found as unknown as [Array<{ id: number }>])[0];
  if (rows && rows.length > 0) return rows[0].id;
  const ins = await db.execute(
    sql`INSERT INTO users (email, password, name, role, phone_number, fcm_token)
        VALUES (${email}, 'x', 'Lock Owner', 'user', '+919999999998', 'fcm-lock')`,
  );
  return (ins as unknown as [{ insertId: number }])[0].insertId;
}

async function mkDeliveries(channels: Array<'email' | 'sms' | 'push'>, marker: string) {
  const { routeguardTrips, routeguardTripEvents, routeguardTripAlertDeliveries } =
    await import('../../src/routeguard/models/routeguard.js');

  const [trip] = await db
    .insert(routeguardTrips)
    .values({
      userId: ownerId,
      title: `Lock test ${marker}`,
      originName: 'A',
      originLat: '12.900000',
      originLon: '77.600000',
      destinationName: 'B',
      destinationLat: '13.100000',
      destinationLon: '77.600000',
      departureTime: new Date(),
      status: 'active',
      totalDistanceKm: '22.20',
      totalDurationMin: 30,
      routeGeometryGeojson: {
        type: 'LineString',
        coordinates: [
          [77.6, 12.9],
          [77.6, 13.1],
        ],
      },
      providerRouting: 'osrm',
    })
    .$returningId();

  const [ev] = await db
    .insert(routeguardTripEvents)
    .values({
      tripId: trip.id,
      eventType: 'risk_escalation',
      severity: 'severe',
      message: 'lock test alert',
      dedupeKey: `${trip.id}:lock:${marker}:${Date.now()}${Math.random()}`,
    })
    .$returningId();

  await db.insert(routeguardTripAlertDeliveries).values(
    channels.map((channel) => ({ eventId: ev.id, channel, state: 'queued' as const })),
  );

  return { tripId: trip.id, eventId: ev.id };
}

/** Clear any pre-existing dispatch deliveries so a test starts from a known set. */
async function drainAll(service: ReturnType<typeof makeService>) {
  for (let i = 0; i < 5; i++) {
    const r = await service.runOnce(100);
    if (r.claimed === 0) break;
  }
}

beforeAll(async () => {
  expect(process.env.DB_NAME || '').toMatch(/_test$/);
  const lock = await import('../../src/routeguard/services/dispatchLock.js');
  acquireDispatchLock = lock.acquireDispatchLock;
  currentLockToken = lock.currentLockToken;
  isDispatchLocked = lock.isDispatchLocked;
  DISPATCH_LOCK_KEY = lock.DISPATCH_LOCK_KEY;

  const mod = await import('../../src/routeguard/services/deliveryService.js');
  DeliveryServiceCtor = mod.DeliveryService;

  // The lock requires a live connection; lazyConnect means connecting here.
  if (redis.status !== 'ready') await redis.connect().catch(() => undefined);

  ownerId = await mkUser(OWNER);
});

afterAll(async () => {
  await db.execute(sql`DELETE FROM routeguard_trips WHERE user_id = ${ownerId}`);
  await db.execute(sql`DELETE FROM users WHERE email = ${OWNER}`);
  await redis.del(DISPATCH_LOCK_KEY).catch(() => undefined);
});

beforeEach(async () => {
  emailSend.mockClear();
  smsSend.mockClear();
  pushSend.mockClear();
  emailSend.mockImplementation(async (_o: unknown) => ({ success: true, messageId: 'smtp-1' }));
  smsSend.mockImplementation(async (_t: string, _b: string) => ({ success: true, messageId: 'tb-1' }));
  pushSend.mockImplementation(async (_u: number, _p: unknown) => ({ success: true }));
  await redis.del(DISPATCH_LOCK_KEY).catch(() => undefined);
});

describe('Stage 4 — lock primitives', () => {
  it('an owner acquires the lock', async () => {
    const a = await acquireDispatchLock('A');
    expect(a).not.toBeNull();
    await a!.release();
  });

  it('a competing worker cannot acquire while the lock is held', async () => {
    const a = await acquireDispatchLock('A');
    expect(a).not.toBeNull();

    const b = await acquireDispatchLock('B');
    expect(b).toBeNull();

    await a!.release();
  });

  it('a stale holder cannot release a newer holder lock', async () => {
    const a = await acquireDispatchLock('A');
    expect(a).not.toBeNull();
    const aToken = (await currentLockToken())!;

    // Simulate lease expiry: drop the key without releasing.
    await redis.del(DISPATCH_LOCK_KEY);

    const c = await acquireDispatchLock('C');
    expect(c).not.toBeNull();

    // A's release must not remove C's lock.
    const released = await a!.release();
    expect(released).toBe(false);
    expect(await currentLockToken()).toBe(c!.token);
    expect(await currentLockToken()).not.toBe(aToken);

    await c!.release();
  });

  it('release clears the lock for the true owner', async () => {
    const a = await acquireDispatchLock('A');
    expect(await isDispatchLocked()).toBe(true);
    expect(await a!.release()).toBe(true);
    expect(await isDispatchLocked()).toBe(false);
  });

  it('a second acquisition succeeds after the first releases', async () => {
    const a = await acquireDispatchLock('A');
    await a!.release();
    const b = await acquireDispatchLock('B');
    expect(b).not.toBeNull();
    await b!.release();
  });

  it('an expired lease frees the lock for another worker', async () => {
    // Tiny TTL so expiry is observable without a long wait.
    const short = await acquireDispatchLock('short', 150);
    expect(short).not.toBeNull();
    await new Promise((r) => setTimeout(r, 300));

    const next = await acquireDispatchLock('next');
    expect(next).not.toBeNull();
    await next!.release();
  });

  it('tokens are unique per acquisition, never shared', async () => {
    const a = await acquireDispatchLock('A');
    const t1 = a!.token;
    await a!.release();
    const b = await acquireDispatchLock('B');
    expect(b!.token).not.toBe(t1);
    await b!.release();
  });
});

describe('Stage 4 — the concurrency defect is fixed', () => {
  it('two concurrent passes cannot both dispatch the same delivery', async () => {
    const service = makeService();
    await drainAll(service);
    emailSend.mockClear();
    smsSend.mockClear();
    pushSend.mockClear();

    const { eventId } = await mkDeliveries(['email', 'sms', 'push'], 'race');

    // Two independent service instances stand in for two processes.
    const s1 = makeService();
    const s2 = makeService();
    await Promise.all([s1.runOnce(50), s2.runOnce(50)]);

    // Exactly one pass did the work; the other exited at the lock.
    expect(emailSend).toHaveBeenCalledTimes(1);
    expect(smsSend).toHaveBeenCalledTimes(1);
    expect(pushSend).toHaveBeenCalledTimes(1);

    const { routeguardTripAlertDeliveries } = await import(
      '../../src/routeguard/models/routeguard.js'
    );
    const rows = await db
      .select()
      .from(routeguardTripAlertDeliveries)
      .where(eq(routeguardTripAlertDeliveries.eventId, eventId));
    expect(rows).toHaveLength(3);
    // THE assertion: no row was claimed twice.
    expect(rows.every((r) => r.attempts === 0)).toBe(true);
  });

  it('the losing worker reports it was skipped, not that it claimed zero work', async () => {
    const service = makeService();
    await drainAll(service);
    await mkDeliveries(['email'], 'skip');

    const held = await acquireDispatchLock('holder');
    expect(held).not.toBeNull();

    const blocked = await service.runOnce(20);
    expect(blocked.claimed).toBe(0);
    expect(blocked.skipped).toBe('LOCK_NOT_ACQUIRED');

    await held!.release();
  });

  it('five concurrent passes still send each delivery exactly once', async () => {
    const service = makeService();
    await drainAll(service);
    emailSend.mockClear();
    smsSend.mockClear();
    pushSend.mockClear();

    await mkDeliveries(['email', 'sms', 'push'], 'five');

    const workers = Array.from({ length: 5 }, () => makeService());
    await Promise.all(workers.map((w) => w.runOnce(50)));

    expect(emailSend).toHaveBeenCalledTimes(1);
    expect(smsSend).toHaveBeenCalledTimes(1);
    expect(pushSend).toHaveBeenCalledTimes(1);
  });

  it('work left by a crashed worker is recovered by the next pass', async () => {
    const service = makeService();
    await drainAll(service);
    emailSend.mockClear();

    const { eventId } = await mkDeliveries(['email'], 'crash');

    // A worker that takes the lock and dies without dispatching.
    const dead = await acquireDispatchLock('dead');
    expect(dead).not.toBeNull();
    await redis.del(DISPATCH_LOCK_KEY); // lease expires

    // The next pass finds the row still queued and sends it.
    const result = await service.runOnce(50);
    expect(result.claimed).toBeGreaterThan(0);
    expect(emailSend).toHaveBeenCalledTimes(1);

    const { routeguardTripAlertDeliveries } = await import(
      '../../src/routeguard/models/routeguard.js'
    );
    const [row] = await db
      .select()
      .from(routeguardTripAlertDeliveries)
      .where(eq(routeguardTripAlertDeliveries.eventId, eventId));
    expect(row.state).toBe('accepted');
  });
});

describe('Stage 4 — lock fails closed', () => {
  it('an unreachable Redis means no dispatch, not an unguarded one', async () => {
    const service = makeService();
    await drainAll(service);
    emailSend.mockClear();
    await mkDeliveries(['email'], 'failclosed');

    // Force the connection down and confirm the pass does nothing.
    const originalStatus = redis.status;
    try {
      redis.disconnect();
      // Give the disconnect a moment to take effect.
      await new Promise((r) => setTimeout(r, 100));

      const result = await service.runOnce(20);
      if (redis.status !== 'ready') {
        expect(result.claimed).toBe(0);
        expect(result.skipped).toBe('LOCK_NOT_ACQUIRED');
        expect(emailSend).not.toHaveBeenCalled();
      }
    } finally {
      if (redis.status !== 'ready') {
        await redis.connect().catch(() => undefined);
      }
      void originalStatus;
    }
  });
});
