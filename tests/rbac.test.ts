import request from 'supertest';
import app from '../src/app';
import jwt from 'jsonwebtoken';

describe('RBAC Verification', () => {
    const JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key';

    // Mock user tokens
    const adminToken = jwt.sign({ userId: 1, email: 'admin@test.com', role: 'admin' }, JWT_SECRET);
    const managerToken = jwt.sign({ userId: 2, email: 'manager@test.com', role: 'manager' }, JWT_SECRET);
    const userToken = jwt.sign({ userId: 3, email: 'user@test.com', role: 'user' }, JWT_SECRET);

    describe('Admin Route Protection (/api/admin/*)', () => {
        const adminEndpoints = [
            { method: 'get', path: '/api/admin/stats' },
            { method: 'get', path: '/api/admin/users' },
            { method: 'get', path: '/api/admin/api-usage' },
            { method: 'get', path: '/api/admin/logs' },
            { method: 'get', path: '/api/admin/ml-metrics' },
        ];

        adminEndpoints.forEach(({ method, path }) => {
            it(`should allow Admin access to ${method.toUpperCase()} ${path}`, async () => {
                const res = await (request(app) as any)[method](path)
                    .set('Authorization', `Bearer ${adminToken}`);

                // We don't necessarily check for 200 because DB might be empty/throwing, 
                // but it should NOT be 403.
                expect(res.status).not.toBe(403);
            });

            it(`should deny Manager access to ${method.toUpperCase()} ${path}`, async () => {
                const res = await (request(app) as any)[method](path)
                    .set('Authorization', `Bearer ${managerToken}`);

                expect(res.status).toBe(403);
                expect(res.body.success).toBe(false);
                expect(res.body.message).toContain('Admin privileges required');
            });

            it(`should deny User access to ${method.toUpperCase()} ${path}`, async () => {
                const res = await (request(app) as any)[method](path)
                    .set('Authorization', `Bearer ${userToken}`);

                expect(res.status).toBe(403);
                expect(res.body.success).toBe(false);
            });
        });
    });

    describe('Manager Route Protection (/api/groups/*)', () => {
        it('should allow Manager access to groups API', async () => {
            const res = await request(app)
                .get('/api/groups')
                .set('Authorization', `Bearer ${managerToken}`);

            expect(res.status).not.toBe(403);
        });

        it('should allow Admin access to groups API (Admin inherits Manager per roleGuard)', async () => {
            const res = await request(app)
                .get('/api/groups')
                .set('Authorization', `Bearer ${adminToken}`);

            expect(res.status).not.toBe(403);
        });
    });
});
