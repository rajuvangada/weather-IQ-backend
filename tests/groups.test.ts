/**
 * API Tests - Groups Endpoints
 */
import request from 'supertest';
import app from '../src/app';

describe('Groups API', () => {
    let authToken: string;
    let groupId: number;
    let secondUserToken: string;
    let secondUserId: number;

    beforeAll(async () => {
        // Create primary user (manager)
        const mainUser = {
            name: 'Group Manager',
            email: `groupmgr${Date.now()}@example.com`,
            password: 'TestPassword123!',
        };
        const registerRes = await request(app)
            .post('/api/auth/register')
            .send(mainUser);
        authToken = registerRes.body.data.token;

        // Create secondary user (member to be added)
        const secondUser = {
            name: 'Group Member',
            email: `groupmember${Date.now()}@example.com`,
            password: 'TestPassword123!',
        };
        const register2 = await request(app)
            .post('/api/auth/register')
            .send(secondUser);
        secondUserToken = register2.body.data.token;
        secondUserId = register2.body.data.user.id;
    });

    describe('POST /api/groups', () => {
        it('should create a new group', async () => {
            const res = await request(app)
                .post('/api/groups')
                .set('Authorization', `Bearer ${authToken}`)
                .send({
                    groupName: 'My Family',
                    description: 'Family weather group',
                })
                .expect(201);

            expect(res.body.success).toBe(true);
            expect(res.body.data.group).toBeDefined();
            expect(res.body.data.group.groupName).toBe('My Family');
            groupId = res.body.data.group.id;
        });

        it('should reject empty group name', async () => {
            await request(app)
                .post('/api/groups')
                .set('Authorization', `Bearer ${authToken}`)
                .send({ description: 'No name' })
                .expect(400);
        });
    });

    describe('GET /api/groups', () => {
        it('should list user groups', async () => {
            const res = await request(app)
                .get('/api/groups')
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
            expect(Array.isArray(res.body.data.groups)).toBe(true);
        });
    });

    describe('GET /api/groups/:id', () => {
        it('should return group details', async () => {
            const res = await request(app)
                .get(`/api/groups/${groupId}`)
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
            expect(res.body.data.group.id).toBe(groupId);
        });
    });

    describe('POST /api/groups/:id/members', () => {
        it('should add a member to the group', async () => {
            const res = await request(app)
                .post(`/api/groups/${groupId}/members`)
                .set('Authorization', `Bearer ${authToken}`)
                .send({ email: `groupmember${Date.now()}@example.com`, userId: secondUserId })
                .expect(201);

            expect(res.body.success).toBe(true);
        });
    });

    describe('PUT /api/groups/:id', () => {
        it('should update group details', async () => {
            const res = await request(app)
                .put(`/api/groups/${groupId}`)
                .set('Authorization', `Bearer ${authToken}`)
                .send({ groupName: 'Updated Family' })
                .expect(200);

            expect(res.body.success).toBe(true);
        });
    });

    describe('DELETE /api/groups/:id', () => {
        it('should delete group', async () => {
            const res = await request(app)
                .delete(`/api/groups/${groupId}`)
                .set('Authorization', `Bearer ${authToken}`)
                .expect(200);

            expect(res.body.success).toBe(true);
        });
    });
});
