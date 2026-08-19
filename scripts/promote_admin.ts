
import { db } from './src/config/database';
import { users } from './src/models/user';
import { eq } from 'drizzle-orm';

async function main() {
    try {
        const allUsers = await db.select().from(users);

        console.log('Current Users:');
        console.log(JSON.stringify(allUsers.map(u => ({ id: u.id, email: u.email, role: u.role, name: u.name })), null, 2));

        if (process.argv[2]) {
            const emailToPromote = process.argv[2];
            console.log(`\nPromoting ${emailToPromote} to admin...`);

            await db.update(users)
                .set({ role: 'admin' })
                .where(eq(users.email, emailToPromote));

            console.log('Success! User promoted.');
        } else {
            console.log('\nTo promote a user, run: npx tsx promote_admin.ts <email>');
        }

        process.exit(0);
    } catch (error) {
        console.error('Error:', error);
        process.exit(1);
    }
}

main();
