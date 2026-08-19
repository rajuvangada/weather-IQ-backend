import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

async function runMigration() {
    console.log('🔄 Running manual migration for Phase 1 gaps...');

    const connection = await mysql.createConnection({
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '3306'),
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '',
        database: process.env.DB_NAME || 'weather_alert_db',
    });

    try {
        // Add date column to api_usage
        try {
            await connection.execute('ALTER TABLE api_usage ADD COLUMN date DATE NOT NULL DEFAULT (CURRENT_DATE)');
            console.log('✅ api_usage.date added.');
        } catch (err: any) {
            if (err.code === 'ER_DUP_COLUMN_NAME') console.log('ℹ️ api_usage.date already exists.');
            else throw err;
        }

        // Add updated_at to activities
        try {
            await connection.execute('ALTER TABLE activities ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP');
            console.log('✅ activities.updated_at added.');
        } catch (err: any) {
            if (err.code === 'ER_DUP_COLUMN_NAME') console.log('ℹ️ activities.updated_at already exists.');
            else throw err;
        }

        // Update activities status enum if needed
        try {
            await connection.execute("ALTER TABLE activities MODIFY COLUMN status ENUM('planned', 'confirmed', 'cancelled', 'completed', 'scheduled', 'rescheduled') DEFAULT 'planned'");
            console.log('✅ activities.status enum updated.');
        } catch (err: any) {
            console.log('ℹ️ activities.status enum update skipped or failed:', err.message);
        }

        console.log('✅ Migration completed successfully.');
    } catch (err: any) {
        console.error('❌ Migration failed:', err.message);
    } finally {
        await connection.end();
    }
}

runMigration().catch(err => {
    console.error('❌ Error execution script:', err);
});
