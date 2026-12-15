/**
 * API Tests - Alert Rules & Alerts Endpoints
 */
import request from 'supertest';
import app from '../src/app';

describe('Alerts API', () => {
    let authToken: string;
    let locationId: number;
    let ruleId: number;

    beforeAll(async () => {
        const testUser = {
            name: 'Alert Test User',
            email: `alerttest${Date.now()}@example.com`,
            password: 'TestPassword123!',
        };

        const registerRes = await request(app)
            .post('/api/auth/register')
            .send(testUser);

        authToken = registerRes.body.data.token;

        // Create a test location
        const locationRes = await request(app)
            .post('/api/locations')
            .set('Authorization', `Bearer ${authToken}`)
            .send({
                locationName: 'Tokyo, JP',
                city: 'Tokyo',
                country: 'JP',
                latitude: '35.6762',
                longitude: '139.6503',
            });

        locationId = locationRes.body.data.id;
    });

    describe('Alert Rules', () => {
        describe('POST /api/alerts/rules', () => {
            it('should create a new alert rule', async () => {
                const res = await request(app)
                    .post('/api/alerts/rules')
                    .set('Authorization', `Bearer ${authToken}`)
                    .send({
                        ruleName: 'High Temperature Alert',
                        ruleDescription: 'Alert when temperature exceeds 35°C',
                        conditionType: 'threshold',
                        parameter: 'temperature',
                        operator: '>',
                        thresholdValue: 35,
                        priority: 'high',
                        locationId,
                    })
                    .expect(201);

                expect(res.body.success).toBe(true);
                expect(res.body.data).toBeDefined();
                ruleId = res.body.data.id;
            });

            it('should reject rule without required fields', async () => {
                await request(app)
                    .post('/api/alerts/rules')
                    .set('Authorization', `Bearer ${authToken}`)
                    .send({ ruleName: 'Incomplete Rule' })
                    .expect(400);
            });
        });

        describe('GET /api/alerts/rules', () => {
            it('should list all rules', async () => {
                const res = await request(app)
                    .get('/api/alerts/rules')
                    .set('Authorization', `Bearer ${authToken}`)
                    .expect(200);

                expect(res.body.success).toBe(true);
                expect(Array.isArray(res.body.data)).toBe(true);
                expect(res.body.data.length).toBeGreaterThan(0);
            });
        });

        describe('GET /api/alerts/rules/templates', () => {
            it('should return rule templates', async () => {
                const res = await request(app)
                    .get('/api/alerts/rules/templates')
                    .set('Authorization', `Bearer ${authToken}`)
                    .expect(200);

                expect(res.body.success).toBe(true);
                expect(Array.isArray(res.body.data)).toBe(true);
            });
        });

        describe('PUT /api/alerts/rules/:id/toggle', () => {
            it('should toggle rule active status', async () => {
                const res = await request(app)
                    .put(`/api/alerts/rules/${ruleId}/toggle`)
                    .set('Authorization', `Bearer ${authToken}`)
                    .expect(200);

                expect(res.body.success).toBe(true);
            });
        });

        describe('POST /api/alerts/rules/test', () => {
            it('should test rule against current conditions', async () => {
                const res = await request(app)
                    .post('/api/alerts/rules/test')
                    .set('Authorization', `Bearer ${authToken}`)
                    .send({
                        parameter: 'temperature',
                        operator: '>',
                        thresholdValue: 35,
                        locationId,
                    })
                    .expect(200);

                expect(res.body.success).toBe(true);
            });
        });
    });

    describe('Alerts', () => {
        describe('GET /api/alerts', () => {
            it('should list alerts', async () => {
                const res = await request(app)
                    .get('/api/alerts')
                    .set('Authorization', `Bearer ${authToken}`)
                    .expect(200);

                expect(res.body.success).toBe(true);
                expect(Array.isArray(res.body.data.alerts)).toBe(true);
            });
        });

        describe('GET /api/alerts/active', () => {
            it('should return only active alerts', async () => {
                const res = await request(app)
                    .get('/api/alerts/active')
                    .set('Authorization', `Bearer ${authToken}`)
                    .expect(200);

                expect(res.body.success).toBe(true);
            });
        });

        describe('GET /api/alerts/history', () => {
            it('should return alert history', async () => {
                const res = await request(app)
                    .get('/api/alerts/history')
                    .set('Authorization', `Bearer ${authToken}`)
                    .expect(200);

                expect(res.body.success).toBe(true);
            });
        });

        describe('POST /api/alerts/dismiss-all', () => {
            it('should dismiss all alerts', async () => {
                const res = await request(app)
                    .post('/api/alerts/dismiss-all')
                    .set('Authorization', `Bearer ${authToken}`)
                    .expect(200);

                expect(res.body.success).toBe(true);
            });
        });
    });

    describe('DELETE /api/alerts/rules/:id', () => {
        it('should delete alert rule', async () => {
            const res = await request(app)
                .delete(`/api/alerts/rules/${ruleId}`)
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
        });
    });
});
