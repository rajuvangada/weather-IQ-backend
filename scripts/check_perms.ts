import { db } from './src/config/database';
import { groups, groupMembers, users } from './src/models/index';
import { eq, and } from 'drizzle-orm';

async function checkPermissions(targetUserId: number) {
    console.log(`Checking groups for User ${targetUserId}...`);
    try {
        const members = await db
            .select({
                groupId: groupMembers.groupId,
                role: groupMembers.role
            })
            .from(groupMembers)
            .where(eq(groupMembers.userId, targetUserId));

        console.log('Memberships:', members);
        process.exit(0);
    } catch (e) {
        console.error(e);
        process.exit(1);
    }
}

checkPermissions(2);
