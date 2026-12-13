/**
 * API Tests - Authentication Endpoints
 */
import request from 'supertest';
import app from '../src/app';

describe('Auth API', () => {
    const testUser = {
        name: 'Test User',
        email: `test${Date.now()}@example.com`,
        password: 'TestPassword123!',
    };
    /**
     * A dedicated account for the authenticated-profile test.
     *
     * Deliberately NOT `testUser`: the registration tests assert on that
     * account's lifecycle (the first create succeeds with 201, the repeat
     * conflicts with 409), so pre-registering it here would consume the state
     * they check.
     *
     * There is intentionally no shared `authToken` variable. There used to be
     * one, assigned by the login test and read by the profile test in a
     * different describe block; it made the profile test depend on which tests
     * had already run. The profile test now registers and logs in this account
     * for itself.
     */
    const tokenUser = {
        name: 'Token User',
        email: `token${Date.now()}@example.com`,
        password: 'TestPassword123!',
    };

    describe('POST /api/auth/register', () => {
        it('should register a new user', async () => {
            const res = await request(app)
                .post('/api/auth/register')
                .send(testUser)
                .expect(201);

            expect(res.body.success).toBe(true);
            expect(res.body.data.token).toBeDefined();
            expect(res.body.data.user.email).toBe(testUser.email);
        });

        it('should reject duplicate email', async () => {
            // The API answers a duplicate registration with 409 Conflict, not
            // 400 — see authController's three `'Email already registered', 409`
            // responses. This expectation said 400 and had been failing since
            // the controller chose 409; it is a stale assertion, not a defect
            // in the endpoint.
            const res = await request(app)
                .post('/api/auth/register')
                .send(testUser)
                .expect(409);

            expect(res.body.success).toBe(false);
        });

        it('should validate required fields', async () => {
            const res = await request(app)
                .post('/api/auth/register')
                .send({ email: 'test@example.com' })
                .expect(400);

            expect(res.body.success).toBe(false);
        });
    });

    describe('POST /api/auth/login', () => {
        it('should login with valid credentials', async () => {
            const res = await request(app)
                .post('/api/auth/login')
                .send({
                    email: testUser.email,
                    password: testUser.password,
                })
                .expect(200);

            expect(res.body.success).toBe(true);
            expect(res.body.data.token).toBeDefined();
        });

        it('should reject invalid password', async () => {
            const res = await request(app)
                .post('/api/auth/login')
                .send({
                    email: testUser.email,
                    password: 'wrongpassword',
                })
                .expect(401);

            expect(res.body.success).toBe(false);
        });

        it('should reject non-existent user', async () => {
            const res = await request(app)
                .post('/api/auth/login')
                .send({
                    email: 'nonexistent@example.com',
                    password: 'password123',
                })
                .expect(401);

            expect(res.body.success).toBe(false);
        });
    });

    describe('GET /api/auth/profile', () => {
        it('should return profile for authenticated user', async () => {
            // Register and authenticate this account here, so the test depends
            // on nothing that another test did. Registering is idempotent for
            // our purposes: a 409 on a re-run just means it already exists.
            await request(app).post('/api/auth/register').send(tokenUser);

            const login = await request(app)
                .post('/api/auth/login')
                .send({ email: tokenUser.email, password: tokenUser.password })
                .expect(200);

            const res = await request(app)
                .get('/api/auth/profile')
                .set('Authorization', `Bearer ${login.body.data.token}`)
                .expect(200);

            expect(res.body.success).toBe(true);
            // The profile endpoint returns the user fields FLAT in `data`
            // (authController: `successResponse(res, { id, email, name, ... })`),
            // which is what the frontend's AuthContext consumes. This assertion
            // previously read `data.user.email`, a nesting the API never had.
            expect(res.body.data.email).toBe(tokenUser.email);
        });

        it('should reject unauthenticated request', async () => {
            const res = await request(app)
                .get('/api/auth/profile')
                .expect(401);

            expect(res.body.success).toBe(false);
        });
    });
});
