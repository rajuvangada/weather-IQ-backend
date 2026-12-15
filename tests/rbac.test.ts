import request from 'supertest';
import app from '../src/app';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { db } from '../src/config/database';
import { users } from '../src/models/index';
import { inArray } from 'drizzle-orm';

describe('RBAC Verification', () => {
    const JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key';

    let adminToken: string;
    let managerToken: string;
    let userToken: string;
    const createdUserIds: number[] = [];

    beforeAll(async () => {
        const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
        const password = await bcrypt.hash('TestPassword123!', 10);

        const seedSpecs: Array<{ email: string; name: string; role: 'admin' | 'manager' | 'user' }> = [
            { email: `rbac_admin_${suffix}@test.com`, name: 'RBAC Admin', role: 'admin' },
            { email: `rbac_manager_${suffix}@test.com`, name: 'RBAC Manager', role: 'manager' },
            { email: `rbac_user_${suffix}@test.com`, name: 'RBAC User', role: 'user' },
        ];

        for (const spec of seedSpecs) {
            const [res] = await db.insert(users).values({
                email: spec.email,
                password,
                name: spec.name,
                role: spec.role,
                isActive: true,
            });
            const id = Number((res as any).insertId);
            createdUserIds.push(id);
            const tok = jwt.sign({ userId: id, email: spec.email, role: spec.role }, JWT_SECRET);
            if (spec.role === 'admin') adminToken = tok;
            if (spec.role === 'manager') managerToken = tok;
            if (spec.role === 'user') userToken = tok;
        }
    });

    afterAll(async () => {
        if (createdUserIds.length > 0) {
            await db.delete(users).where(inArray(users.id, createdUserIds));
        }
    });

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
