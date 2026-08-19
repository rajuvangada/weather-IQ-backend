/**
 * API Tests - Location Endpoints
 */
import request from 'supertest';
import app from '../src/app';

describe('Locations API', () => {
    let authToken: string;
    let locationId: number;

    beforeAll(async () => {
        const testUser = {
            name: 'Location Test User',
            email: `locationtest${Date.now()}@example.com`,
            password: 'TestPassword123!',
        };

        const registerRes = await request(app)
            .post('/api/auth/register')
            .send(testUser);

        authToken = registerRes.body.data.token;
    });

    describe('POST /api/locations', () => {
        it('should create a new location', async () => {
            const res = await request(app)
                .post('/api/locations')
                .set('Authorization', `Bearer ${authToken}`)
                .send({
                    city: 'New York',
                    country: 'US',
                    latitude: '40.7128',
                    longitude: '-74.0060',
                    nickname: 'Home',
                })
                .expect(201);

            expect(res.body.success).toBe(true);
            expect(res.body.data.location).toBeDefined();
            expect(res.body.data.location.city).toBe('New York');
            locationId = res.body.data.location.id;
        });

        it('should reject missing required fields', async () => {
            const res = await request(app)
                .post('/api/locations')
                .set('Authorization', `Bearer ${authToken}`)
                .send({ city: 'London' })
                .expect(400);

            expect(res.body.success).toBe(false);
        });
    });

    describe('GET /api/locations', () => {
        it('should return user locations', async () => {
            const res = await request(app)
                .get('/api/locations')
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
            expect(Array.isArray(res.body.data.locations)).toBe(true);
            expect(res.body.data.locations.length).toBeGreaterThan(0);
        });

        it('should reject unauthenticated request', async () => {
            await request(app)
                .get('/api/locations')
                .expect(401);
        });
    });

    describe('GET /api/locations/:id', () => {
        it('should return specific location', async () => {
            const res = await request(app)
                .get(`/api/locations/${locationId}`)
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
            expect(res.body.data.location.id).toBe(locationId);
        });

        it('should return 404 for non-existent location', async () => {
            await request(app)
                .get('/api/locations/99999')
                .set('Authorization', `Bearer ${authToken}`)
                .expect(404);
        });
    });

    describe('PUT /api/locations/:id', () => {
        it('should update location nickname', async () => {
            const res = await request(app)
                .put(`/api/locations/${locationId}`)
                .set('Authorization', `Bearer ${authToken}`)
                .send({ nickname: 'Office' })
                .expect(200);

            expect(res.body.success).toBe(true);
        });
    });

    describe('PUT /api/locations/:id/set-primary', () => {
        it('should set location as primary', async () => {
            const res = await request(app)
                .put(`/api/locations/${locationId}/set-primary`)
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
        });
    });

    describe('GET /api/locations/search', () => {
        it('should search for locations', async () => {
            const res = await request(app)
                .get('/api/locations/search?q=London')
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
        });
    });

    describe('DELETE /api/locations/:id', () => {
        it('should delete location', async () => {
            const res = await request(app)
                .delete(`/api/locations/${locationId}`)
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
        });
    });
});
