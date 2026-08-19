import { db } from './dist/config/database.js';
import { alerts } from './dist/models/index.js';
import { desc } from 'drizzle-orm';
import dotenv from 'dotenv';
dotenv.config();

async function checkAlerts() {
    try {
        const recentAlerts = await db.select().from(alerts).orderBy(desc(alerts.createdAt)).limit(5);
        console.log('--- Recent Alerts ---');
        recentAlerts.forEach(a => {
            console.log(`[${a.id}] ${a.alertTitle} (${a.createdAt})`);
            console.log(`    Message: ${a.message}`);
        });
        process.exit(0);
    } catch (error) {
        console.error(error);
        process.exit(1);
    }
}
checkAlerts();
