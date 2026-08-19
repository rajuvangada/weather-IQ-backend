/**
 * API Tests - Notifications Endpoints
 */
import request from 'supertest';
import app from '../src/app';

describe('Notifications API', () => {
    let authToken: string;

    beforeAll(async () => {
        const testUser = {
            name: 'Notification Test User',
            email: `notiftest${Date.now()}@example.com`,
            password: 'TestPassword123!',
        };

        const registerRes = await request(app)
            .post('/api/auth/register')
            .send(testUser);

        authToken = registerRes.body.data.token;
    });

    describe('GET /api/notifications', () => {
        it('should list notifications', async () => {
            const res = await request(app)
                .get('/api/notifications')
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
            expect(Array.isArray(res.body.data.notifications)).toBe(true);
        });

        it('should reject unauthenticated request', async () => {
            await request(app)
                .get('/api/notifications')
                .expect(401);
        });
    });

    describe('GET /api/notifications/unread', () => {
        it('should return unread count', async () => {
            const res = await request(app)
                .get('/api/notifications/unread')
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
            expect(typeof res.body.data.count).toBe('number');
        });
    });

    describe('GET /api/notifications/stats', () => {
        it('should return notification statistics', async () => {
            const res = await request(app)
                .get('/api/notifications/stats')
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
        });
    });

    describe('POST /api/notifications/test', () => {
        it('should send a test notification', async () => {
            const res = await request(app)
                .post('/api/notifications/test')
                .set('Authorization', `Bearer ${authToken}`)
                .send({ channel: 'in_app' })
                .expect(200);

            expect(res.body.success).toBe(true);
        });
    });
});
