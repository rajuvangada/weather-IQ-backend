import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

async function addUnsubscribeTokenColumn() {
    console.log('🔄 Adding unsubscribe_token column to users table...');

    const connection = await mysql.createConnection({
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '3306'),
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '',
        database: process.env.DB_NAME || 'weather_alert_db',
    });

    try {
        await connection.execute('ALTER TABLE users ADD COLUMN notification_enabled BOOLEAN DEFAULT true NOT NULL');
        console.log('✅ notification_enabled column added successfully.');
    } catch (err: any) {
        if (err.code === 'ER_DUP_COLUMN_NAME') {
            console.log('ℹ️ notification_enabled column already exists.');
        } else {
            console.error('❌ Failed to add notification_enabled:', err.message);
        }
    }

    try {
        await connection.execute('ALTER TABLE users ADD COLUMN unsubscribe_token VARCHAR(100) UNIQUE NULL');
        console.log('✅ unsubscribe_token column added successfully.');
    } catch (err: any) {
        if (err.code === 'ER_DUP_COLUMN_NAME') {
            console.log('ℹ️ unsubscribe_token column already exists.');
        } else {
            console.error('❌ Failed to add unsubscribe_token:', err.message);
        }
    }
    finally {
        await connection.end();
    }
}

addUnsubscribeTokenColumn().catch(err => {
    console.error('❌ Error execution script:', err);
});
