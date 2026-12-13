/**
 * Stage 4 — Phase 5 delivery semantics, channel handling, acknowledgement.
 * REQUIRES LIVE MySQL (isolated *_test database; globalSetup enforces this).
 *
 * Provider services are mocked so no external call is ever made. What is
 * asserted is the STATE MACHINE and the honesty of what each outcome claims.
 */
// Isolate this suite's dispatch lock from other suites running in parallel.
// Must be set before any module reads it.
process.env.DISPATCH_LOCK_SCOPE = 'deliveryServiceSuite';

import { describe, it, expect, beforeAll, afterAll, beforeEach, jest } from '@jest/globals';
import { sql, eq } from 'drizzle-orm';
import { db } from '../../src/config/database.js';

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
    // `dispatchLock` uses the RAW client (not `cache`), and it needs real
    // SET ... NX PX semantics. Without `set` here the lock threw, was
    // swallowed by its fail-closed catch, and every delivery silently stayed
    // `queued` — which made this whole suite fail for an unrelated reason.
    redis: {
      on: jest.fn(),
      connect: jest.fn(async () => undefined),
      status: 'ready',
      set: jest.fn(async (k: string, v: unknown, ...args: unknown[]) => {
        const nx = args.includes('NX');
        if (nx && store.has(k)) return null;
        store.set(k, v);
        return 'OK';
      }),
      get: jest.fn(async (k: string) => (store.has(k) ? store.get(k) : null)),
      exists: jest.fn(async (k: string) => (store.has(k) ? 1 : 0)),
      del: jest.fn(async (k: string) => (store.delete(k) ? 1 : 0)),
      // The release path runs a Lua script whose only contract we care about
      // is "1 when the token still matches, else 0".
      eval: jest.fn(async (_script: string, _numKeys: number, key: string, token: unknown) =>
        store.get(key) === token ? (store.delete(key), 1) : 0,
      ),
    },
  };
});

// Provider doubles, injected through the service's own seam. This avoids
// relying on module-mock interception across an ESM import chain, which does
// not reliably reach a dynamically-imported module's transitive imports.
const emailSend = jest.fn(async (_o: unknown) => ({ success: true, messageId: 'smtp-1' }));
const smsSend = jest.fn(async (_to: string, _body: string) => ({
  success: true,
  messageId: 'tb-1',
}));
const pushSend = jest.fn(async (_u: number, _p: unknown) => ({ success: true }));
const emitToUser = jest.fn((_u: number, _p: unknown) => undefined);

let DeliveryServiceCtor: typeof import('../../src/routeguard/services/deliveryService.js')['DeliveryService'];
let realDeliveryService: typeof import('../../src/routeguard/services/deliveryService.js')['deliveryService'];
let sanitizeError: typeof import('../../src/routeguard/services/deliveryService.js')['sanitizeError'];
/** The instance under test, wired to the doubles above. */
let deliveryService: typeof realDeliveryService;

const OWNER = 'deliv_owner@weatheriq.invalid';
const OTHER = 'deliv_other@weatheriq.invalid';
let ownerId: number;
let otherId: number;

async function mkUser(email: string, name: string, phone: string | null, fcm: string | null) {
  const found = await db.execute(sql`SELECT id FROM users WHERE email = ${email} LIMIT 1`);
  const rows = (found as unknown as [Array<{ id: number }>])[0];
  if (rows && rows.length > 0) return rows[0].id;
  const ins = await db.execute(
    sql`INSERT INTO users (email, password, name, role, phone_number, fcm_token)
        VALUES (${email}, 'x', ${name}, 'user', ${phone}, ${fcm})`,
  );
  return (ins as unknown as [{ insertId: number }])[0].insertId;
}

/** Create a trip + event + delivery rows and return their ids. */
async function mkAlert(
  uid: number,
  channels: Array<'in_app' | 'push' | 'email' | 'sms'>,
  eventType = 'risk_escalation',
  severity = 'severe',
) {
  const { routeguardTrips, routeguardTripEvents, routeguardTripAlertDeliveries } =
    await import('../../src/routeguard/models/routeguard.js');

  const [trip] = await db
    .insert(routeguardTrips)
    .values({
      userId: uid,
      title: 'Delivery test trip',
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
      eventType: eventType as never,
      severity: severity as never,
      message: 'Risk escalated to SEVERE at checkpoint 4.',
      dedupeKey: `${trip.id}:${eventType}:4:${severity}:${Date.now()}${Math.random()}`,
    })
    .$returningId();

  await db.insert(routeguardTripAlertDeliveries).values(
    channels.map((channel) => ({ eventId: ev.id, channel, state: 'queued' as const })),
  );

  return { tripId: trip.id, eventId: ev.id };
}

async function statesFor(eventId: number) {
  const { routeguardTripAlertDeliveries } = await import(
    '../../src/routeguard/models/routeguard.js'
  );
  const rows = await db
    .select()
    .from(routeguardTripAlertDeliveries)
    .where(eq(routeguardTripAlertDeliveries.eventId, eventId));
  return Object.fromEntries(rows.map((r) => [r.channel, r.state]));
}

beforeAll(async () => {
  expect(process.env.DB_NAME || '').toMatch(/_test$/);
  const mod = await import('../../src/routeguard/services/deliveryService.js');
  DeliveryServiceCtor = mod.DeliveryService;
  realDeliveryService = mod.deliveryService;
  sanitizeError = mod.sanitizeError;

  deliveryService = new DeliveryServiceCtor({
    sendEmail: emailSend as never,
    sendSMS: smsSend as never,
    sendFCMNotification: pushSend as never,
    emitToUser,
  }) as never;

  ownerId = await mkUser(OWNER, 'Delivery Owner', '+919999999999', 'fcm-token-1');
  otherId = await mkUser(OTHER, 'Delivery Other', null, null);
});

afterAll(async () => {
  await db.execute(sql`DELETE FROM routeguard_trips WHERE user_id IN (${ownerId}, ${otherId})`);
  await db.execute(sql`DELETE FROM users WHERE email IN (${OWNER}, ${OTHER})`);
});

beforeEach(() => {
  emailSend.mockClear();
  smsSend.mockClear();
  pushSend.mockClear();
  emailSend.mockImplementation(async (_o: unknown) => ({ success: true, messageId: 'smtp-1' }));
  smsSend.mockImplementation(async (_to: string, _body: string) => ({
    success: true,
    messageId: 'tb-1',
  }));
  pushSend.mockImplementation(async (_u: number, _p: unknown) => ({ success: true }));
});

describe('Stage 4 — successful dispatch per channel', () => {
  it('email and sms reach `accepted`, never `confirmed`', async () => {
    const { eventId } = await mkAlert(ownerId, ['email', 'sms']);
    await deliveryService.runOnce(20);

    const states = await statesFor(eventId);
    expect(states.email).toBe('accepted');
    expect(states.sms).toBe('accepted');
    // Provider acceptance is NOT recipient delivery.
    expect(Object.values(states)).not.toContain('confirmed');
  });

  it('push reaching FCM is `accepted`, not delivered', async () => {
    const { eventId } = await mkAlert(ownerId, ['push']);
    await deliveryService.runOnce(20);
    expect((await statesFor(eventId)).push).toBe('accepted');
  });

  it('in-app stays `queued` after an emit — emit is not receipt (D-3)', async () => {
    const { eventId } = await mkAlert(ownerId, ['in_app']);
    await deliveryService.runOnce(20);
    // No authenticated acknowledgement has occurred, so the row must NOT be
    // marked accepted just because a socket event was emitted.
    expect((await statesFor(eventId)).in_app).toBe('queued');
  });
});

describe('Stage 4 — risk_clear is in-app only', () => {
  it('suppresses every external channel', async () => {
    const { eventId } = await mkAlert(ownerId, ['in_app', 'push', 'email', 'sms'], 'risk_clear', 'info');
    await deliveryService.runOnce(20);

    const states = await statesFor(eventId);
    expect(states.in_app).toBe('queued'); // awaiting acknowledgement
    expect(states.push).toBe('suppressed');
    expect(states.email).toBe('suppressed');
    expect(states.sms).toBe('suppressed');

    // And no provider was contacted for a clear.
    expect(pushSend).not.toHaveBeenCalled();
    expect(emailSend).not.toHaveBeenCalled();
    expect(smsSend).not.toHaveBeenCalled();
  });
});

describe('Stage 4 — missing configuration and provider failure', () => {
  it('unconfigured email fails honestly rather than claiming success', async () => {
    emailSend.mockImplementation(async () => ({
      success: false,
      error: 'Email service not configured',
    }));
    const { eventId } = await mkAlert(ownerId, ['email']);
    await deliveryService.runOnce(20);

    const { routeguardTripAlertDeliveries } = await import(
      '../../src/routeguard/models/routeguard.js'
    );
    const [row] = await db
      .select()
      .from(routeguardTripAlertDeliveries)
      .where(eq(routeguardTripAlertDeliveries.eventId, eventId));
    expect(row.state).toBe('failed');
    expect(row.errorCode).toContain('not configured');
  });

  it('a missing phone number fails SMS without calling the provider', async () => {
    const { eventId } = await mkAlert(otherId, ['sms']);
    await deliveryService.runOnce(20);
    expect(smsSend).not.toHaveBeenCalled();
    expect((await statesFor(eventId)).sms).toBe('failed');
  });

  it('a missing FCM token fails push without calling the provider', async () => {
    const { eventId } = await mkAlert(otherId, ['push']);
    await deliveryService.runOnce(20);
    expect(pushSend).not.toHaveBeenCalled();
    expect((await statesFor(eventId)).push).toBe('failed');
  });
});

describe('Stage 4 — ambiguous timeout is `attempted`, not retried blindly', () => {
  it('a hanging email provider yields `attempted` with an ambiguous code', async () => {
    // Never resolves: forces the timeout branch.
    emailSend.mockImplementation(() => new Promise(() => {}) as never);
    const { eventId } = await mkAlert(ownerId, ['email']);

    await deliveryService.runOnce(20);

    const { routeguardTripAlertDeliveries } = await import(
      '../../src/routeguard/models/routeguard.js'
    );
    const [row] = await db
      .select()
      .from(routeguardTripAlertDeliveries)
      .where(eq(routeguardTripAlertDeliveries.eventId, eventId));

    expect(row.state).toBe('attempted');
    expect(row.errorCode).toBe('PROVIDER_TIMEOUT_AMBIGUOUS');
    // Ambiguous outcomes are terminal here: no provider in this stack supports
    // an idempotency key, so a blind retry could duplicate a real message.
    // Re-running must NOT move it out of `attempted` or resend it.
    await deliveryService.runOnce(20);
    expect(emailSend).toHaveBeenCalledTimes(1);

    const { routeguardTripAlertDeliveries: again } = await import(
      '../../src/routeguard/models/routeguard.js'
    );
    const [after] = await db
      .select()
      .from(again)
      .where(eq(again.eventId, eventId));
    expect(after.state).toBe('attempted');
  }, 30_000);
});

describe('Stage 4 — one channel failing does not block the others', () => {
  it('a hard email failure still lets push and sms proceed', async () => {
    emailSend.mockImplementation(async () => ({ success: false, error: 'Email service not configured' }));

    const { eventId } = await mkAlert(ownerId, ['push', 'email', 'sms']);
    await deliveryService.runOnce(20);

    const states = await statesFor(eventId);
    expect(states.email).toBe('failed');
    expect(states.push).toBe('accepted');
    expect(states.sms).toBe('accepted');
  });

  it('a thrown error on one channel is contained', async () => {
    emailSend.mockImplementation(async () => {
      throw new Error('SMTP socket exploded');
    });
    const { eventId } = await mkAlert(ownerId, ['email', 'sms']);
    await deliveryService.runOnce(20);

    const states = await statesFor(eventId);
    expect(states.sms).toBe('accepted');
    expect(['queued', 'failed']).toContain(states.email);
  });
});

describe('Stage 4 — concurrency and duplicate attempts', () => {
  it('a second pass does not resend work already dispatched', async () => {
    // Concurrency exclusion itself is covered comprehensively in
    // dispatchLock.test.ts against real Redis. This asserts the simpler
    // sequential property: once a channel is accepted, a later pass is a
    // no-op for it.
    const { eventId } = await mkAlert(ownerId, ['email', 'sms', 'push']);
    await deliveryService.runOnce(50);

    // Baseline AFTER the first pass. Earlier tests in this suite can leave
    // their own queued rows, which a shared drain legitimately picks up, so
    // absolute counts are not the property under test — the absence of a
    // resend is.
    const afterFirst = {
      email: emailSend.mock.calls.length,
      sms: smsSend.mock.calls.length,
      push: pushSend.mock.calls.length,
    };
    expect(afterFirst.email).toBeGreaterThanOrEqual(1);

    await deliveryService.runOnce(50);

    // The second pass adds nothing: accepted channels are not resent.
    expect(emailSend.mock.calls.length).toBe(afterFirst.email);
    expect(smsSend.mock.calls.length).toBe(afterFirst.sms);
    expect(pushSend.mock.calls.length).toBe(afterFirst.push);

    const { routeguardTripAlertDeliveries } = await import(
      '../../src/routeguard/models/routeguard.js'
    );
    const rows = await db
      .select()
      .from(routeguardTripAlertDeliveries)
      .where(eq(routeguardTripAlertDeliveries.eventId, eventId));
    expect(rows.map((r) => r.state).sort()).toEqual(['accepted', 'accepted', 'accepted']);
  });

  it('re-running the drain does not resend an already-accepted channel', async () => {
    const { eventId } = await mkAlert(ownerId, ['email']);
    await deliveryService.runOnce(20);
    await deliveryService.runOnce(20);
    expect(emailSend).toHaveBeenCalledTimes(1);
    expect((await statesFor(eventId)).email).toBe('accepted');
  });
});

describe('Stage 4 — restart recovery', () => {
  it('rows left queued are still claimable by a later pass', async () => {
    const { eventId } = await mkAlert(ownerId, ['email']);
    // Simulate a crash before any worker ran: nothing claimed.
    expect(await deliveryService.countPending()).toBeGreaterThan(0);

    // A "restarted" worker drains from the database, not from memory.
    const result = await deliveryService.runOnce(50);
    expect(result.claimed).toBeGreaterThan(0);
    expect((await statesFor(eventId)).email).toBe('accepted');
  });
});

describe('Stage 4 — acknowledgement', () => {
  it('a non-owner cannot acknowledge (404, ownership enforced)', async () => {
    const { eventId } = await mkAlert(ownerId, ['in_app']);
    const res = await deliveryService.acknowledge(eventId, otherId);
    expect(res).toBeNull();
    expect((await statesFor(eventId)).in_app).toBe('queued');
  });

  it('the owner acknowledgement reaches `confirmed`', async () => {
    const { eventId } = await mkAlert(ownerId, ['in_app']);
    const res = await deliveryService.acknowledge(eventId, ownerId);
    expect(res).toEqual({ acknowledged: true, alreadyAcknowledged: false });
    expect((await statesFor(eventId)).in_app).toBe('confirmed');
  });

  it('acknowledgement is idempotent and stamps updatedAt', async () => {
    const { eventId } = await mkAlert(ownerId, ['in_app']);

    const first = await deliveryService.acknowledge(eventId, ownerId);
    expect(first?.alreadyAcknowledged).toBe(false);

    const { routeguardTripAlertDeliveries } = await import(
      '../../src/routeguard/models/routeguard.js'
    );
    const [after1] = await db
      .select()
      .from(routeguardTripAlertDeliveries)
      .where(eq(routeguardTripAlertDeliveries.eventId, eventId));
    expect(after1.updatedAt).not.toBeNull();

    const second = await deliveryService.acknowledge(eventId, ownerId);
    expect(second?.alreadyAcknowledged).toBe(true);
    expect((await statesFor(eventId)).in_app).toBe('confirmed');
  });

  it('an unknown event returns null rather than leaking existence', async () => {
    expect(await deliveryService.acknowledge(999_999_999, ownerId)).toBeNull();
  });

  it('a later dispatch failure cannot downgrade a confirmed acknowledgement', async () => {
    const { eventId } = await mkAlert(ownerId, ['in_app']);
    await deliveryService.acknowledge(eventId, ownerId);
    // A drain must leave the confirmed row untouched.
    await deliveryService.runOnce(20);
    expect((await statesFor(eventId)).in_app).toBe('confirmed');
  });
});

describe('Stage 4 — offline retrieval', () => {
  it('pending in-app alerts are listed for the owner and not for others', async () => {
    await mkAlert(ownerId, ['in_app']);

    const mine = await deliveryService.pendingInAppForUser(ownerId);
    expect(mine.length).toBeGreaterThan(0);

    const theirs = await deliveryService.pendingInAppForUser(otherId);
    expect(theirs).toHaveLength(0);
  });

  it('acknowledged alerts drop out of the pending list', async () => {
    const { eventId } = await mkAlert(ownerId, ['in_app']);
    const before = await deliveryService.pendingInAppForUser(ownerId);
    expect(before.some((b) => b.eventId === eventId)).toBe(true);

    await deliveryService.acknowledge(eventId, ownerId);

    const after = await deliveryService.pendingInAppForUser(ownerId);
    expect(after.some((b) => b.eventId === eventId)).toBe(false);
  });
});

describe('Stage 4 — error sanitisation', () => {
  it('redacts keys, tokens and coordinate-shaped numbers', () => {
    const raw = 'request failed apiKey=abc123secret token: xyz789 at lat 12.9715987 lon 77.5945627';
    const clean = sanitizeError(raw);
    expect(clean).not.toContain('abc123secret');
    expect(clean).not.toContain('xyz789');
    expect(clean).not.toContain('12.9715987');
    expect(clean).not.toContain('77.5945627');
    expect(clean).toContain('[REDACTED]');
  });

  it('a stored errorCode never contains a coordinate', async () => {
    emailSend.mockImplementation(async () => ({
      success: false,
      error: 'smtp rejected at 12.9715987,77.5945627',
    }));
    const { eventId } = await mkAlert(ownerId, ['email']);
    await deliveryService.runOnce(20);

    const { routeguardTripAlertDeliveries } = await import(
      '../../src/routeguard/models/routeguard.js'
    );
    const [row] = await db
      .select()
      .from(routeguardTripAlertDeliveries)
      .where(eq(routeguardTripAlertDeliveries.eventId, eventId));
    expect(String(row.errorCode ?? '')).not.toContain('12.9715987');
  });
});

describe('Stage 4 — enum semantics preserved', () => {
  it('the six states are exactly the documented set', async () => {
    const rows = await db.execute(sql`
      SELECT COLUMN_TYPE t FROM information_schema.columns
      WHERE table_schema = DATABASE() AND table_name = 'routeguard_trip_alert_deliveries'
        AND COLUMN_NAME = 'state'`);
    const type = String((rows as unknown as [Array<{ t: string }>])[0][0].t);
    for (const s of ['queued', 'attempted', 'accepted', 'confirmed', 'failed', 'suppressed']) {
      expect(type).toContain(s);
    }
  });
});
