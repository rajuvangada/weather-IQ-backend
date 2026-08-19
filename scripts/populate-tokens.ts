import { db } from './src/config/database.js';
import { users } from './src/models/user.js';
import { isNull, eq } from 'drizzle-orm';
import crypto from 'crypto';
import dotenv from 'dotenv';

dotenv.config();

async function populateUnsubscribeTokens() {
    console.log('🔄 Populating unsubscribe tokens...');

    const existingUsers = await db
        .select()
        .from(users)
        .where(isNull(users.unsubscribeToken));

    console.log(`Found ${existingUsers.length} users without tokens.`);

    for (const user of existingUsers) {
        const token = crypto.randomBytes(32).toString('hex');
        await db
            .update(users)
            .set({ unsubscribeToken: token })
            .where(eq(users.id, user.id));
        console.log(`Updated user ${user.email} with token.`);
    }

    console.log('✅ All users updated.');
    process.exit(0);
}

populateUnsubscribeTokens().catch(err => {
    console.error('❌ Failed to populate tokens:', err);
    process.exit(1);
});
