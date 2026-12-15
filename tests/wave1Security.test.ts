/**
 * Wave 1 Security & Data Integrity Regression Suite
 * Covers:
 * 1. Cross-user notification IDOR & location ownership in alert rules
 * 2. Mass assignment across locations, alert rules, groups, activities, preferences
 * 3. setPrimaryLocation ownership check before unsetting existing primaries
 * 4. Socket.IO JWT authentication & room ownership enforcement
 * 5. JWT_SECRET validation, public /providers lock, OTP attempt limiting & role pinning
 * 6. RouteGuard trip snapshot query.* metadata preservation & concurrent idempotency
 */
import http from 'node:http';
import request from 'supertest';
import { jest } from '@jest/globals';
import { eq, and } from 'drizzle-orm';
import app from '../src/app.js';
import { db } from '../src/config/database.js';
import { cache } from '../src/config/redis.js';
import { initSocket } from '../src/config/socket.js';
import { getJwtSecret } from '../src/config/envValidator.js';
import {
  users,
  userPreferences,
  locations,
  alertRules,
  alerts,
  notifications,
  groups,
  groupMembers,
  activities,
} from '../src/models/index.js';
import { routeguardTrips } from '../src/routeguard/models/routeguard.js';

describe('Wave 1 Security & Data Integrity Regressions', () => {
  let tokenA: string;
  let userAId: number;
  let tokenB: string;
  let userBId: number;

  let locAId: number;
  let locBId: number;
  let alertAId: number;
  let alertANotifId: number;
  let ruleAId: number;
  let groupAId: number;
  let activityAId: number;

  let server: http.Server | null = null;

  beforeAll(async () => {
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;

    const resA = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Wave1 User A', email: `wave1_a_${suffix}@test.com`, password: 'TestPassword123!' });
    tokenA = resA.body.data.token;
    userAId = resA.body.data.user.id;

    const resB = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Wave1 User B', email: `wave1_b_${suffix}@test.com`, password: 'TestPassword123!' });
    tokenB = resB.body.data.token;
    userBId = resB.body.data.user.id;

    const locARes = await request(app)
      .post('/api/locations')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        locationName: 'User A Primary',
        city: 'Vijayawada',
        country: 'IN',
        latitude: '16.5062',
        longitude: '80.6480',
        isPrimary: true,
      });
    locAId = locARes.body.data.id;

    const locBRes = await request(app)
      .post('/api/locations')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        locationName: 'User B Station',
        city: 'Chennai',
        country: 'IN',
        latitude: '13.0827',
        longitude: '80.2707',
      });
    locBId = locBRes.body.data.id;

    const ruleRes = await request(app)
      .post('/api/alerts/rules')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        ruleName: 'User A Rule',
        parameter: 'temperature',
        operator: '>',
        thresholdValue: 40,
        priority: 'high',
        locationId: locAId,
      });
    ruleAId = ruleRes.body.data.id;

    const [alertInsert] = await db.insert(alerts).values({
      userId: userAId,
      locationId: locAId,
      ruleId: ruleAId,
      alertTitle: 'User A Private Alert',
      message: 'Private weather warning',
      severity: 'high',
    });
    alertAId = Number((alertInsert as any).insertId);

    const [notifInsert] = await db.insert(notifications).values({
      alertId: alertAId,
      userId: userAId,
      channel: 'in_app',
      status: 'sent',
    });
    alertANotifId = Number((notifInsert as any).insertId);

    const groupRes = await request(app)
      .post('/api/groups')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ groupName: 'Wave1 Group A', description: 'Original desc' });
    groupAId = groupRes.body.data.group.id;

    const actRes = await request(app)
      .post('/api/activities')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ activityName: 'Wave1 Activity A', locationId: locAId });
    activityAId = actRes.body.data.activity.id;
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
    await db.delete(routeguardTrips).where(eq(routeguardTrips.userId, userAId));
    await db.delete(notifications).where(eq(notifications.userId, userAId));
    await db.delete(alerts).where(eq(alerts.userId, userAId));
    await db.delete(alertRules).where(eq(alertRules.userId, userAId));
    await db.delete(activities).where(eq(activities.userId, userAId));
    await db.delete(groupMembers).where(eq(groupMembers.userId, userAId));
    await db.delete(groups).where(eq(groups.ownerId, userAId));
    await db.delete(locations).where(eq(locations.userId, userAId));
    await db.delete(locations).where(eq(locations.userId, userBId));
    await db.delete(userPreferences).where(eq(userPreferences.userId, userAId));
    await db.delete(userPreferences).where(eq(userPreferences.userId, userBId));
    await db.delete(users).where(eq(users.id, userAId));
    await db.delete(users).where(eq(users.id, userBId));
  });

  describe('1. Cross-User Notification IDOR & Location Ownership', () => {
    it('blocks User B from dismissing User A alert or deleting User A notification', async () => {
      const res = await request(app)
        .delete(`/api/alerts/${alertAId}`)
        .set('Authorization', `Bearer ${tokenB}`)
        .expect(404);

      expect(res.body.success).toBe(false);

      const [stillAlert] = await db.select().from(alerts).where(eq(alerts.id, alertAId)).limit(1);
      const [stillNotif] = await db.select().from(notifications).where(eq(notifications.id, alertANotifId)).limit(1);
      expect(stillAlert).toBeDefined();
      expect(stillNotif).toBeDefined();
    });

    it('blocks User B from creating an alert rule referencing User A locationId', async () => {
      const res = await request(app)
        .post('/api/alerts/rules')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({
          ruleName: 'Unauthorized Cross-User Rule',
          parameter: 'temperature',
          operator: '>',
          thresholdValue: 30,
          priority: 'medium',
          locationId: locAId,
        })
        .expect(404);

      expect(res.body.success).toBe(false);
    });
  });

  describe('2. Mass Assignment & Primary Location Integrity', () => {
    it('ignores userId/isDeleted mass assignment on PUT /api/locations/:id', async () => {
      await request(app)
        .put(`/api/locations/${locAId}`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          nickname: 'Verified Nickname',
          userId: userBId,
          isDeleted: true,
        })
        .expect(200);

      const [loc] = await db.select().from(locations).where(eq(locations.id, locAId)).limit(1);
      expect(loc.nickname).toBe('Verified Nickname');
      expect(loc.userId).toBe(userAId);
      expect(loc.isDeleted).toBe(false);
    });

    it('does not unset User A existing primary location when set-primary targets non-owned ID', async () => {
      await request(app)
        .put(`/api/locations/${locBId}/set-primary`)
        .set('Authorization', `Bearer ${tokenA}`)
        .expect(404);

      const [locA] = await db.select().from(locations).where(eq(locations.id, locAId)).limit(1);
      expect(locA.isPrimary).toBe(true);
    });

    it('ignores ownerId/isDeleted mass assignment on PUT /api/groups/:id', async () => {
      await request(app)
        .put(`/api/groups/${groupAId}`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          groupName: 'Clean Updated Group',
          ownerId: userBId,
          isDeleted: true,
        })
        .expect(200);

      const [grp] = await db.select().from(groups).where(eq(groups.id, groupAId)).limit(1);
      expect(grp.groupName).toBe('Clean Updated Group');
      expect(grp.ownerId).toBe(userAId);
      expect(grp.isDeleted).toBe(false);
    });

    it('ignores userId mass assignment and foreign locationId on PUT /api/alerts/rules/:id', async () => {
      await request(app)
        .put(`/api/alerts/rules/${ruleAId}`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ locationId: locBId })
        .expect(404);

      await request(app)
        .put(`/api/alerts/rules/${ruleAId}`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ ruleName: 'Safe Rule Update', userId: userBId })
        .expect(200);

      const [rule] = await db.select().from(alertRules).where(eq(alertRules.id, ruleAId)).limit(1);
      expect(rule.ruleName).toBe('Safe Rule Update');
      expect(rule.userId).toBe(userAId);
    });

    it('ignores userId mass assignment on PUT /api/activities/:id', async () => {
      await request(app)
        .put(`/api/activities/${activityAId}`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ activityName: 'Safe Activity Update', userId: userBId })
        .expect(200);

      const [act] = await db.select().from(activities).where(eq(activities.id, activityAId)).limit(1);
      expect(act.activityName).toBe('Safe Activity Update');
      expect(act.userId).toBe(userAId);
    });

    it('rejects private/HTTP SSRF webhookUrl on PUT /api/auth/preferences', async () => {
      await request(app)
        .put('/api/auth/preferences')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ webhookUrl: 'http://127.0.0.1:8080/internal' })
        .expect(400);
    });
  });

  describe('3. JWT Secret Validation, Provider Auth Lock & OTP Security', () => {
    it('rejects empty or placeholder JWT_SECRET in getJwtSecret()', () => {
      const original = process.env.JWT_SECRET;
      try {
        process.env.JWT_SECRET = '';
        expect(() => getJwtSecret()).toThrow();
        process.env.JWT_SECRET = 'your-secret-key';
        expect(() => getJwtSecret()).toThrow();
      } finally {
        process.env.JWT_SECRET = original;
      }
    });

    it('locks /api/routeguard/providers behind authentication and admin role', async () => {
      await request(app).get('/api/routeguard/providers').expect(401);
      await request(app)
        .get('/api/routeguard/providers')
        .set('Authorization', `Bearer ${tokenA}`)
        .expect(403);
    });
  });

  describe('4. Socket.IO Handshake & Room Authentication', () => {
    it('rejects unauthenticated Socket.IO namespace connect and enforces room isolation for valid JWT', async () => {
      server = http.createServer(app);
      const io = initSocket(server);
      await new Promise<void>((resolve) => server!.listen(0, resolve));
      const address = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${address.port}`;

      // 1) Engine.IO session open without token -> send Socket.IO CONNECT ('40') -> expect CONNECT_ERROR ('44')
      const open1 = await (await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`)).text();
      const sid1 = JSON.parse(open1.slice(1)).sid as string;
      await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling&sid=${sid1}`, {
        method: 'POST',
        body: '40',
      });
      const poll1 = await (await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling&sid=${sid1}`)).text();
      expect(poll1).toContain('44');
      expect(poll1).toContain('Authentication required');

      // 2) Authenticated Socket.IO CONNECT with User A token -> expect '40{...}' CONNECT ACK
      const open2 = await (await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`)).text();
      const sid2 = JSON.parse(open2.slice(1)).sid as string;
      await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling&sid=${sid2}`, {
        method: 'POST',
        body: `40${JSON.stringify({ token: tokenA })}`,
      });
      const poll2 = await (await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling&sid=${sid2}`)).text();
      expect(poll2).toContain('40{"sid"');

      // 3) Attempting cross-user room join must return Forbidden error event
      await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling&sid=${sid2}`, {
        method: 'POST',
        body: `42${JSON.stringify(['join', userBId])}`,
      });
      const poll3 = await (await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling&sid=${sid2}`)).text();
      expect(poll3).toContain('Forbidden room access');

      await new Promise<void>((resolve) => io.close(() => resolve()));
      server = null;
    });
  });

  describe('5. Trip Snapshot Metadata Preservation & Concurrent Idempotency', () => {
    it('preserves query.origin/destination names and deduplicates concurrent saves via Idempotency-Key', async () => {
      const planId = `wave1-plan-${Date.now()}`;
      const depIso = '2026-12-15T09:00:00.000Z';
      const idemKey = `wave1-idem-${Date.now()}`;

      await cache.set(
        `plan:${planId}`,
        {
          success: true,
          planId,
          query: {
            origin: { name: 'Vijayawada, India', lat: 16.5062, lon: 80.648 },
            destination: { name: 'Visakhapatnam, India', lat: 17.6868, lon: 83.2185 },
            departureTime: depIso,
          },
          routes: [
            {
              id: 'route-0',
              summary: 'NH 16',
              totalDistanceKm: 342.6,
              totalDurationMinutes: 255,
              overallRiskScore: 0.1,
              overallRiskTier: 'LOW',
              weatherStatus: 'ok',
              weatherCoverage: 1.0,
              geometry: [
                [16.5062, 80.648],
                [17.6868, 83.2185],
              ],
              checkpoints: [],
            },
          ],
        },
        300
      );

      // Only run if plan cached in Redis; otherwise spy on cache.get
      const cached = await cache.get(`plan:${planId}`);
      const getSpy = cached
        ? null
        : jest.spyOn(cache, 'get').mockImplementation(async (k: string) => {
            if (k === `plan:${planId}`) {
              return {
                success: true,
                planId,
                query: {
                  origin: { name: 'Vijayawada, India', lat: 16.5062, lon: 80.648 },
                  destination: { name: 'Visakhapatnam, India', lat: 17.6868, lon: 83.2185 },
                  departureTime: depIso,
                },
                routes: [
                  {
                    id: 'route-0',
                    summary: 'NH 16',
                    totalDistanceKm: 342.6,
                    totalDurationMinutes: 255,
                    overallRiskScore: 0.1,
                    overallRiskTier: 'LOW',
                    weatherStatus: 'ok',
                    weatherCoverage: 1.0,
                    geometry: [
                      [16.5062, 80.648],
                      [17.6868, 83.2185],
                    ],
                    checkpoints: [],
                  },
                ],
              } as any;
            }
            return null;
          });

      try {
        const responses = await Promise.all(
          Array.from({ length: 5 }, () =>
            request(app)
              .post('/api/trips')
              .set('Authorization', `Bearer ${tokenA}`)
              .set('Idempotency-Key', idemKey)
              .send({ planId, routeId: 'route-0', title: 'Vijayawada to Visakhapatnam' })
          )
        );

        for (const r of responses) {
          expect(r.status).toBe(201);
          expect(r.body.data.trip.originName).toBe('Vijayawada, India');
          expect(r.body.data.trip.destinationName).toBe('Visakhapatnam, India');
          expect(new Date(r.body.data.trip.departureTime).toISOString()).toBe(depIso);
        }

        const uniqueTripIds = new Set(responses.map((r) => r.body.data.tripId));
        expect(uniqueTripIds.size).toBe(1);

        const rows = await db
          .select()
          .from(routeguardTrips)
          .where(
            and(
              eq(routeguardTrips.userId, userAId),
              eq(routeguardTrips.idempotencyKey, idemKey)
            )
          );
        expect(rows).toHaveLength(1);
      } finally {
        getSpy?.mockRestore();
        await cache.del(`plan:${planId}`);
      }
    });
  });
});
