import { db } from './src/config/database';
import { groups, groupMembers } from './src/models/index';
import { eq, and } from 'drizzle-orm';

async function fixOwnership() {
    console.log('--- FIXING OWNERSHIP ---');
    const allGroups = await db.select().from(groups);

    for (const group of allGroups) {
        // Check if owner is a member
        const [member] = await db
            .select()
            .from(groupMembers)
            .where(and(eq(groupMembers.groupId, group.id), eq(groupMembers.userId, group.ownerId)));

        if (!member) {
            console.log(`Fixing Group ${group.id}: Adding Owner ${group.ownerId} to members...`);
            await db.insert(groupMembers).values({
                groupId: group.id,
                userId: group.ownerId,
                role: 'owner',
            });
            console.log('Done.');
        } else if (member.role !== 'owner') {
            console.log(`Fixing Group ${group.id}: Promoting User ${group.ownerId} to owner role...`);
            await db.update(groupMembers)
                .set({ role: 'owner' })
                .where(eq(groupMembers.id, member.id));
        } else {
            console.log(`Group ${group.id}: Owner ${group.ownerId} is valid.`);
        }
    }
    process.exit(0);
}

fixOwnership();
