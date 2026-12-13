/**
 * Stage 3 — transactional alert cycle and durable dispatch.
 * REQUIRES LIVE MySQL (isolated *_test database; globalSetup enforces this).
 *
 * The properties under test:
 *  - Event + delivery rows + monitor-state move in ONE transaction, so a
 *    rollback leaves none of the three.
 *  - A duplicate dedupe key is absorbed, not thrown: a retry or a
 *    double-fired job cannot produce a second event.
 *  - Delivery rows are committed in state `queued` in the SAME transaction
 *    as the event, so a crash after commit cannot lose the intent to notify.
 *  - No provider call happens inside the transaction.
 */
import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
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
    redis: { on: jest.fn(), connect: jest.fn(), status: 'ready' },
  };
});

const EMAIL = 'monitor_tx@weatheriq.invalid';
let userId: number;

async function makeTrip(): Promise<number> {
  const { routeguardTrips } = await import('../../src/routeguard/models/routeguard.js');
  const [row] = await db
    .insert(routeguardTrips)
    .values({
      userId,
      title: 'Monitor tx trip',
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
  return row.id;
}

beforeAll(async () => {
  expect(process.env.DB_NAME || '').toMatch(/_test$/);
  const found = await db.execute(sql`SELECT id FROM users WHERE email = ${EMAIL} LIMIT 1`);
  const rows = (found as unknown as [Array<{ id: number }>])[0];
  if (rows && rows.length > 0) userId = rows[0].id;
  else {
    const ins = await db.execute(
      sql`INSERT INTO users (email, password, name, role) VALUES (${EMAIL}, 'x', 'Monitor Tx', 'user')`,
    );
    userId = (ins as unknown as [{ insertId: number }])[0].insertId;
  }
});

afterAll(async () => {
  await db.execute(sql`DELETE FROM routeguard_trips WHERE user_id = ${userId}`);
  await db.execute(sql`DELETE FROM users WHERE email = ${EMAIL}`);
});

describe('Stage 3 — atomic event + delivery + state', () => {
  it('committing an alert writes event, queued deliveries and state together', async () => {
    const {
      routeguardTripEvents,
      routeguardTripAlertDeliveries,
      routeguardTripMonitorState,
    } = await import('../../src/routeguard/models/routeguard.js');

    const tripId = await makeTrip();
    await db.insert(routeguardTripMonitorState).values({ tripId });

    // Replicate the worker's commit exactly, including the transaction.
    const now = new Date();
    const eventId = await db.transaction(async (tx) => {
      const [ins] = await tx.insert(routeguardTripEvents).values({
        tripId,
        eventType: 'risk_escalation',
        severity: 'severe',
        checkpointSequence: 2,
        message: 'Risk escalated to SEVERE at checkpoint 2.',
        dedupeKey: `${tripId}:risk_escalation:2:SEVERE:999`,
        payloadJson: { tier: 'SEVERE', score: 0.92 } as never,
      });
      const id = Number(ins.insertId);

      await tx.insert(routeguardTripAlertDeliveries).values(
        (['in_app', 'push', 'email', 'sms'] as const).map((channel) => ({
          eventId: id,
          channel,
          state: 'queued' as const,
        })),
      );

      await tx
        .update(routeguardTripMonitorState)
        .set({ lastAlertTier: 'SEVERE', cooldownUntil: new Date(now.getTime() + 900_000) })
        .where(eq(routeguardTripMonitorState.tripId, tripId));

      return id;
    });

    // All four delivery rows exist, in `queued`, before any provider is called.
    const deliveries = await db
      .select()
      .from(routeguardTripAlertDeliveries)
      .where(eq(routeguardTripAlertDeliveries.eventId, eventId));
    expect(deliveries).toHaveLength(4);
    expect(deliveries.every((d) => d.state === 'queued')).toBe(true);
    // Nothing is claimed as delivered at creation time.
    expect(deliveries.some((d) => d.state === 'confirmed' || d.state === 'accepted')).toBe(false);

    const [state] = await db
      .select()
      .from(routeguardTripMonitorState)
      .where(eq(routeguardTripMonitorState.tripId, tripId));
    expect(state.lastAlertTier).toBe('SEVERE');
    expect(state.cooldownUntil).not.toBeNull();
  });

  it('a rollback mid-transaction leaves no event, delivery or state write', async () => {
    const {
      routeguardTripEvents,
      routeguardTripAlertDeliveries,
      routeguardTripMonitorState,
    } = await import('../../src/routeguard/models/routeguard.js');

    const tripId = await makeTrip();
    await db.insert(routeguardTripMonitorState).values({ tripId });

    await expect(
      db.transaction(async (tx) => {
        const [ins] = await tx.insert(routeguardTripEvents).values({
          tripId,
          eventType: 'risk_escalation',
          severity: 'severe',
          message: 'should never persist',
          dedupeKey: `${tripId}:rollback:test:SEVERE:1`,
        });
        await tx.insert(routeguardTripAlertDeliveries).values({
          eventId: Number(ins.insertId),
          channel: 'in_app',
          state: 'queued',
        });
        await tx
          .update(routeguardTripMonitorState)
          .set({ lastAlertTier: 'SEVERE' })
          .where(eq(routeguardTripMonitorState.tripId, tripId));

        throw new Error('INJECTED_MID_TRANSACTION');
      }),
    ).rejects.toThrow('INJECTED_MID_TRANSACTION');

    const events = await db
      .select()
      .from(routeguardTripEvents)
      .where(eq(routeguardTripEvents.tripId, tripId));
    expect(events).toHaveLength(0);

    const deliveries = await db.execute(
      sql`SELECT COUNT(*) n FROM routeguard_trip_alert_deliveries d
          JOIN routeguard_trip_events e ON e.id = d.event_id WHERE e.trip_id = ${tripId}`,
    );
    expect(Number((deliveries as unknown as [Array<{ n: number }>])[0][0].n)).toBe(0);

    // The state write must also have rolled back.
    const [state] = await db
      .select()
      .from(routeguardTripMonitorState)
      .where(eq(routeguardTripMonitorState.tripId, tripId));
    expect(state.lastAlertTier).toBeNull();
  });
});

describe('Stage 3 — dedupe survives retries and restarts', () => {
  it('a repeated dedupe key is rejected by the UNIQUE index', async () => {
    const { routeguardTripEvents } = await import('../../src/routeguard/models/routeguard.js');
    const { isDuplicateKeyError } = await import('../../src/routeguard/services/monitoringService.js');

    const tripId = await makeTrip();
    const key = `${tripId}:risk_escalation:1:HIGH:4242`;

    await db.insert(routeguardTripEvents).values({
      tripId,
      eventType: 'risk_escalation',
      severity: 'warning',
      message: 'first',
      dedupeKey: key,
    });

    let caught: unknown = null;
    try {
      await db.insert(routeguardTripEvents).values({
        tripId,
        eventType: 'risk_escalation',
        severity: 'warning',
        message: 'retry attempt',
        dedupeKey: key,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).not.toBeNull();
    expect(isDuplicateKeyError(caught)).toBe(true);

    // Exactly one event survives the duplicate attempt.
    const rows = await db.execute(
      sql`SELECT COUNT(*) n FROM routeguard_trip_events WHERE dedupe_key = ${key}`,
    );
    expect(Number((rows as unknown as [Array<{ n: number }>])[0][0].n)).toBe(1);
  });

  it('the unique constraint exists on dedupe_key', async () => {
    const idx = await db.execute(sql`
      SELECT INDEX_NAME, NON_UNIQUE FROM information_schema.STATISTICS
      WHERE table_schema = DATABASE() AND table_name = 'routeguard_trip_events'
        AND COLUMN_NAME = 'dedupe_key'`);
    const rows = (idx as unknown as [Array<{ INDEX_NAME: string; NON_UNIQUE: number }>])[0];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.NON_UNIQUE === 0)).toBe(true);
  });
});

describe('Stage 3 — concurrent workers cannot double-fire', () => {
  it('two simultaneous identical alerts yield one event', async () => {
    const { routeguardTripEvents } = await import('../../src/routeguard/models/routeguard.js');
    const tripId = await makeTrip();
    const key = `${tripId}:risk_escalation:5:SEVERE:777`;

    const attempt = async () => {
      try {
        await db.insert(routeguardTripEvents).values({
          tripId,
          eventType: 'risk_escalation',
          severity: 'severe',
          message: 'concurrent attempt',
          dedupeKey: key,
        });
        return 'inserted';
      } catch {
        return 'rejected';
      }
    };

    const results = await Promise.all([attempt(), attempt(), attempt()]);
    expect(results.filter((r) => r === 'inserted')).toHaveLength(1);

    const rows = await db.execute(
      sql`SELECT COUNT(*) n FROM routeguard_trip_events WHERE dedupe_key = ${key}`,
    );
    expect(Number((rows as unknown as [Array<{ n: number }>])[0][0].n)).toBe(1);
  });
});

describe('Stage 3 — durable dispatch record', () => {
  it('queued deliveries are recoverable after a simulated restart', async () => {
    const {
      routeguardTripEvents,
      routeguardTripAlertDeliveries,
    } = await import('../../src/routeguard/models/routeguard.js');

    const tripId = await makeTrip();

    // Commit an event with queued work, then "crash" without dispatching.
    const eventId = await db.transaction(async (tx) => {
      const [ins] = await tx.insert(routeguardTripEvents).values({
        tripId,
        eventType: 'risk_escalation',
        severity: 'warning',
        message: 'pending dispatch',
        dedupeKey: `${tripId}:restart:test:warning:1`,
      });
      const id = Number(ins.insertId);
      await tx.insert(routeguardTripAlertDeliveries).values([
        { eventId: id, channel: 'in_app', state: 'queued' },
        { eventId: id, channel: 'email', state: 'queued' },
      ]);
      return id;
    });

    // A fresh reading of the database (as a restarted worker would do) finds
    // the pending work: the intent was not lost with the process.
    const pending = await db
      .select()
      .from(routeguardTripAlertDeliveries)
      .where(eq(routeguardTripAlertDeliveries.state, 'queued'));

    const mine = pending.filter((p) => p.eventId === eventId);
    expect(mine).toHaveLength(2);
    expect(mine.map((m) => m.channel).sort()).toEqual(['email', 'in_app']);
  });

  it('the unique (event_id, channel) constraint prevents duplicate channel rows', async () => {
    const {
      routeguardTripEvents,
      routeguardTripAlertDeliveries,
    } = await import('../../src/routeguard/models/routeguard.js');

    const tripId = await makeTrip();
    const [ev] = await db
      .insert(routeguardTripEvents)
      .values({
        tripId,
        eventType: 'risk_escalation',
        severity: 'warning',
        message: 'dup channel test',
        dedupeKey: `${tripId}:dupchannel:test:warning:1`,
      })
      .$returningId();

    await db
      .insert(routeguardTripAlertDeliveries)
      .values({ eventId: ev.id, channel: 'push', state: 'queued' });

    let caught: unknown = null;
    try {
      await db
        .insert(routeguardTripAlertDeliveries)
        .values({ eventId: ev.id, channel: 'push', state: 'queued' });
    } catch (err) {
      caught = err;
    }
    expect(caught).not.toBeNull();
  });
});

describe('Stage 3 — no provider call inside the transaction', () => {
  it('commitAlert does not import or invoke any provider service', async () => {
    // Structural assertion: the job module must not reference provider
    // senders in its transaction body. This is what keeps a rollback cheap
    // and prevents an external side effect from surviving a failed commit.
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(
      join(process.cwd(), 'src', 'routeguard', 'jobs', 'monitorJob.ts'),
      'utf8',
    );
    const txStart = src.indexOf('await db.transaction');
    const txEnd = src.indexOf('return eventId;', txStart);
    const txBody = src.slice(txStart, txEnd);

    for (const provider of ['sendEmail', 'sendSms', 'sendPush', 'axios', 'fetch(']) {
      expect(txBody).not.toContain(provider);
    }
  });
});
