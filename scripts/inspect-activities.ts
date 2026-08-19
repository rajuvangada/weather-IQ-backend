import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

async function inspectTable() {
    const connection = await mysql.createConnection({
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '3306'),
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '',
        database: process.env.DB_NAME || 'weather_alert_db',
    });

    try {
        const [rows] = await connection.execute('DESCRIBE activities');
        console.log('activities table structure:', JSON.stringify(rows, null, 2));
    } catch (err: any) {
        console.error('❌ Failed to inspect table:', err.message);
    } finally {
        await connection.end();
    }
}

inspectTable().catch(err => {
    console.error('❌ Error execution script:', err);
});
