/**
 * API Tests - Analytics Endpoints
 */
import request from 'supertest';
import app from '../src/app';

describe('Analytics API', () => {
    let authToken: string;
    let locationId: number;

    beforeAll(async () => {
        const testUser = {
            name: 'Analytics Test User',
            email: `analyticstest${Date.now()}@example.com`,
            password: 'TestPassword123!',
        };

        const registerRes = await request(app)
            .post('/api/auth/register')
            .send(testUser);

        authToken = registerRes.body.data.token;

        // Create a test location for trend queries
        const locationRes = await request(app)
            .post('/api/locations')
            .set('Authorization', `Bearer ${authToken}`)
            .send({
                locationName: 'Paris, FR',
                city: 'Paris',
                country: 'FR',
                latitude: '48.8566',
                longitude: '2.3522',
            });

        locationId = locationRes.body.data.id;
    });

    describe('GET /api/analytics/dashboard', () => {
        it('should return dashboard statistics', async () => {
            const res = await request(app)
                .get('/api/analytics/dashboard')
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toBeDefined();
        });

        it('should reject unauthenticated request', async () => {
            await request(app)
                .get('/api/analytics/dashboard')
                .expect(401);
        });
    });

    describe('GET /api/analytics/weather-trends/:locationId', () => {
        it('should return weather trends for a location', async () => {
            const res = await request(app)
                .get(`/api/analytics/weather-trends/${locationId}`)
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
        });
    });

    describe('GET /api/analytics/alert-stats', () => {
        it('should return alert statistics', async () => {
            const res = await request(app)
                .get('/api/analytics/alert-stats')
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
        });
    });

    describe('GET /api/analytics/prediction-accuracy', () => {
        it('should return prediction accuracy metrics', async () => {
            const res = await request(app)
                .get('/api/analytics/prediction-accuracy')
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
        });
    });

    describe('GET /api/analytics/location-comparison', () => {
        it('should return location comparison data', async () => {
            const res = await request(app)
                .get('/api/analytics/location-comparison')
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
        });
    });

    describe('POST /api/analytics/export', () => {
        it('should export weather data', async () => {
            const res = await request(app)
                .post('/api/analytics/export')
                .set('Authorization', `Bearer ${authToken}`)
                .send({
                    locationId,
                    format: 'csv',
                    dateRange: '30d',
                })
                .expect(200);

            expect(res.headers['content-type']).toContain('text/csv');
            expect(res.text).toContain('Date,Temperature,Humidity,Wind Speed');
        });
    });
});
