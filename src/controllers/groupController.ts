import { Response } from 'express';
import { eq, and, desc } from 'drizzle-orm';
import { db } from '../config/database.js';
import { groups, groupMembers, users, locations } from '../models/index.js';
import { AuthRequest } from '../types/index.js';
import { successResponse, errorResponse } from '../utils/helpers.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import weatherService from '../services/weatherService.js';

// Get user's groups (Admins see all)
export const getGroups = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const isSystemAdmin = user.role === 'admin';

    let userGroups;
    if (isSystemAdmin) {
        userGroups = await db
            .select()
            .from(groups)
            .where(eq(groups.isDeleted, false));

        const formattedGroups = userGroups.map(item => ({
            ...item,
            role: 'admin' // System admins act as group admins
        }));
        successResponse(res, formattedGroups);
    } else {
        userGroups = await db
            .select()
            .from(groups)
            .innerJoin(groupMembers, eq(groups.id, groupMembers.groupId))
            .where(and(eq(groupMembers.userId, user.id), eq(groups.isDeleted, false)));

        const formattedGroups = userGroups.map(item => ({
            ...item.groups,
            role: item.group_members.role
        }));
        successResponse(res, formattedGroups);
    }
});

// Get single group
export const getGroup = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const groupId = parseInt(req.params.id);
    const isSystemAdmin = user.role === 'admin';

    const [membership] = await db
        .select()
        .from(groupMembers)
        .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, user.id)))
        .limit(1);

    if (!isSystemAdmin && !membership) {
        errorResponse(res, 'Group not found or access denied', 404);
        return;
    }

    const [group] = await db
        .select()
        .from(groups)
        .where(eq(groups.id, groupId))
        .limit(1);

    if (!group || (group.isDeleted && !isSystemAdmin)) {
        errorResponse(res, 'Group not found', 404);
        return;
    }

    const members = await db
        .select({
            member: groupMembers,
            user: users,
        })
        .from(groupMembers)
        .innerJoin(users, eq(groupMembers.userId, users.id))
        .where(eq(groupMembers.groupId, groupId));

    const formattedMembers = members.map(item => ({
        ...item.member,
        user: {
            id: item.user.id,
            name: item.user.name,
            email: item.user.email
        }
    }));

    successResponse(res, {
        group: { ...group, role: isSystemAdmin ? 'admin' : membership?.role },
        members: formattedMembers
    });
});

// Create group
export const createGroup = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const { groupName, description } = req.body;

    const [result] = await db.insert(groups).values({
        ownerId: user.id,
        groupName,
        description,
    });

    const groupId = (result as any).insertId;

    // Add creator as owner
    await db.insert(groupMembers).values({
        groupId,
        userId: user.id,
        role: 'owner',
    });

    successResponse(res, {
        group: { id: groupId, groupName, description, ownerId: user.id }
    }, 'Group created', 201);
});

// Update group
export const updateGroup = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const groupId = parseInt(req.params.id);
    const updates = req.body;
    const isSystemAdmin = user.role === 'admin';

    const [group] = await db
        .select()
        .from(groups)
        .where(eq(groups.id, groupId))
        .limit(1);

    if (!group || (!isSystemAdmin && group.ownerId !== user.id)) {
        errorResponse(res, 'Group not found or access denied', 404);
        return;
    }

    await db.update(groups).set(updates).where(eq(groups.id, groupId));

    successResponse(res, updates, 'Group updated');
});

// Delete group
export const deleteGroup = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const groupId = parseInt(req.params.id);
    const isSystemAdmin = user.role === 'admin';

    const [group] = await db
        .select()
        .from(groups)
        .where(eq(groups.id, groupId))
        .limit(1);

    if (!group || (!isSystemAdmin && group.ownerId !== user.id)) {
        errorResponse(res, 'Group not found or access denied', 404);
        return;
    }

    await db.update(groups).set({ isDeleted: true }).where(eq(groups.id, groupId));

    successResponse(res, null, 'Group deleted');
});

// Add member
export const addMember = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const groupId = parseInt(req.params.id);
    const { userId: providedUserId, email, role = 'member' } = req.body;
    let targetUserId = providedUserId;

    if (!targetUserId && email) {
        const [targetUser] = await db
            .select()
            .from(users)
            .where(eq(users.email, email))
            .limit(1);

        if (targetUser) {
            targetUserId = targetUser.id;
        } else {
            errorResponse(res, 'User not found', 404);
            return;
        }
    }

    if (!targetUserId) {
        errorResponse(res, 'User ID or Email is required', 400);
        return;
    }

    // Allow system admin or group owner/admin
    const [membership] = await db
        .select()
        .from(groupMembers)
        .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, user.id)))
        .limit(1);

    const isSystemAdmin = user.role === 'admin';
    const isGroupAuthority = membership && (membership.role === 'owner' || membership.role === 'admin');

    console.log(`[ACL] addMember: User ${user.id} (${user.role}) trying to add to Group ${groupId}. Membership role: ${membership?.role}. Authority: ${isGroupAuthority}`);

    if (!isSystemAdmin && !isGroupAuthority) {
        errorResponse(res, `Access denied. You must be a group owner or admin. Your current group role is: ${membership?.role || 'none'}`, 403);
        return;
    }

    // Check if user is already a member
    const [existingMember] = await db
        .select()
        .from(groupMembers)
        .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, targetUserId)))
        .limit(1);

    if (existingMember) {
        errorResponse(res, 'User is already a member', 400);
        return;
    }

    await db.insert(groupMembers).values({
        groupId,
        userId: targetUserId,
        role,
    });

    successResponse(res, null, 'Member added', 201);
});

// Remove member
export const removeMember = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const groupId = parseInt(req.params.id);
    const memberUserId = parseInt(req.params.userId);

    // Allow system admin or group owner/admin
    const [membership] = await db
        .select()
        .from(groupMembers)
        .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, user.id)))
        .limit(1);

    const isSystemAdmin = user.role === 'admin';
    const isGroupAuthority = membership && (membership.role === 'owner' || membership.role === 'admin');

    console.log(`[ACL] removeMember: User ${user.id} (${user.role}) trying to remove from Group ${groupId}. Membership role: ${membership?.role}. Authority: ${isGroupAuthority}`);

    if (!isSystemAdmin && !isGroupAuthority) {
        errorResponse(res, `Access denied. You must be a group owner or admin. Your current group role is: ${membership?.role || 'none'}`, 403);
        return;
    }

    const result = await db.delete(groupMembers)
        .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, memberUserId)));

    if ((result as any).affectedRows === 0) {
        errorResponse(res, 'Member not found in this group', 404);
        return;
    }

    successResponse(res, { userId: memberUserId, groupId }, 'Member removed');
});

// Get group weather
export const getGroupWeather = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const groupId = parseInt(req.params.id);

    const isSystemAdmin = user.role === 'admin';
    const [membership] = await db
        .select()
        .from(groupMembers)
        .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, user.id)))
        .limit(1);

    if (!isSystemAdmin && !membership) {
        errorResponse(res, 'Access denied', 403);
        return;
    }

    // Get all members' locations
    const memberLocations = await db
        .select({
            location: locations,
            user: users,
        })
        .from(groupMembers)
        .innerJoin(users, eq(groupMembers.userId, users.id))
        .innerJoin(locations, and(eq(locations.userId, users.id), eq(locations.isPrimary, true)))
        .where(and(eq(groupMembers.groupId, groupId), eq(locations.isDeleted, false)));

    // Fetch weather for each
    const weatherData = await Promise.all(
        memberLocations.map(async (ml) => {
            const weather = await weatherService.getCurrentWeather(
                parseFloat(ml.location.latitude),
                parseFloat(ml.location.longitude)
            );
            return {
                user: { id: ml.user.id, name: ml.user.name },
                location: ml.location,
                weather,
            };
        })
    );

    successResponse(res, weatherData);
});

export default {
    getGroups,
    getGroup,
    createGroup,
    updateGroup,
    deleteGroup,
    addMember,
    removeMember,
    getGroupWeather,
};
