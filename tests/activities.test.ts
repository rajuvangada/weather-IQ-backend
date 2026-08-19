/**
 * API Tests - Activities Endpoints
 */
import request from 'supertest';
import app from '../src/app';

describe('Activities API', () => {
    let authToken: string;
    let activityId: number;

    beforeAll(async () => {
        const testUser = {
            name: 'Activity Test User',
            email: `activitytest${Date.now()}@example.com`,
            password: 'TestPassword123!',
        };

        const registerRes = await request(app)
            .post('/api/auth/register')
            .send(testUser);

        authToken = registerRes.body.data.token;
    });

    describe('POST /api/activities', () => {
        it('should create a new activity', async () => {
            const res = await request(app)
                .post('/api/activities')
                .set('Authorization', `Bearer ${authToken}`)
                .send({
                    activityName: 'Morning Jog',
                    description: 'Daily morning jog',
                    minTemp: 10,
                    maxTemp: 28,
                    maxWindSpeed: 15,
                    maxPrecipProb: 20,
                })
                .expect(201);

            expect(res.body.success).toBe(true);
            expect(res.body.data.activity.activityName).toBe('Morning Jog');
            activityId = res.body.data.activity.id;
        });

        it('should require activity name', async () => {
            const res = await request(app)
                .post('/api/activities')
                .set('Authorization', `Bearer ${authToken}`)
                .send({
                    description: 'No name activity',
                })
                .expect(400);

            expect(res.body.success).toBe(false);
        });
    });

    describe('GET /api/activities', () => {
        it('should return user activities', async () => {
            const res = await request(app)
                .get('/api/activities')
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
            expect(Array.isArray(res.body.data.activities)).toBe(true);
            expect(res.body.data.activities.length).toBeGreaterThan(0);
        });
    });

    describe('GET /api/activities/:id', () => {
        it('should return specific activity', async () => {
            const res = await request(app)
                .get(`/api/activities/${activityId}`)
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
            expect(res.body.data.activity.id).toBe(activityId);
        });
    });

    describe('PUT /api/activities/:id', () => {
        it('should update activity', async () => {
            const res = await request(app)
                .put(`/api/activities/${activityId}`)
                .set('Authorization', `Bearer ${authToken}`)
                .send({
                    activityName: 'Evening Jog',
                    maxTemp: 30,
                })
                .expect(200);

            expect(res.body.success).toBe(true);
            expect(res.body.data.activity.activityName).toBe('Evening Jog');
        });
    });

    describe('DELETE /api/activities/:id', () => {
        it('should delete activity', async () => {
            const res = await request(app)
                .delete(`/api/activities/${activityId}`)
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
        });

        it('should return 404 for deleted activity', async () => {
            const res = await request(app)
                .get(`/api/activities/${activityId}`)
                .set('Authorization', `Bearer ${authToken}`)
                .expect(404);

            expect(res.body.success).toBe(false);
        });
    });
});
