/**
 * API Tests - Weather Endpoints
 */
import request from 'supertest';
import app from '../src/app';

describe('Weather API', () => {
    let authToken: string;
    let locationId: number;

    beforeAll(async () => {
        // Register and login test user
        const testUser = {
            name: 'Weather Test User',
            email: `weathertest${Date.now()}@example.com`,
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
                locationName: 'London, UK',
                city: 'London',
                country: 'UK',
                latitude: '51.5074',
                longitude: '-0.1278',
            });

        locationId = locationRes.body.data.id;
    });

    describe('GET /api/weather/current/:locationId', () => {
        it('should return current weather data', async () => {
            const res = await request(app)
                .get(`/api/weather/current/${locationId}`)
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
            expect(res.body.data.weather).toBeDefined();
            expect(res.body.data.weather.temperature).toBeDefined();
        });

        it('should reject invalid location ID', async () => {
            const res = await request(app)
                .get('/api/weather/current/99999')
                .set('Authorization', `Bearer ${authToken}`)
                .expect(404);

            expect(res.body.success).toBe(false);
        });
    });

    describe('GET /api/weather/forecast/*/:locationId', () => {
        it('should return hourly forecast', async () => {
            const res = await request(app)
                .get(`/api/weather/forecast/hourly/${locationId}`)
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
            expect(res.body.data.forecast).toBeDefined();
            expect(Array.isArray(res.body.data.forecast)).toBe(true);
        });

        it('should return daily forecast', async () => {
            const res = await request(app)
                .get(`/api/weather/forecast/daily/${locationId}`)
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
            expect(Array.isArray(res.body.data.forecast)).toBe(true);
        });
    });
});
