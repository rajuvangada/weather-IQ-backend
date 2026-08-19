import { db } from './src/config/database';
import { groups, groupMembers, users } from './src/models/index';
import { eq, and } from 'drizzle-orm';

async function dumpDb() {
    console.log('--- GROUPS ---');
    const allGroups = await db.select().from(groups);
    console.log(allGroups);

    console.log('--- MEMBERS ---');
    const allMembers = await db.select().from(groupMembers);
    console.log(allMembers);

    process.exit(0);
}

dumpDb();
