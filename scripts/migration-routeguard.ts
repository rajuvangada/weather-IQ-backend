import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

export async function runRouteguardMigration(): Promise<void> {
    console.log('🔄 Running RouteGuard migration (additive tables only)...');

    const connection = await mysql.createConnection({
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '3306'),
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '',
        database: process.env.DB_NAME || 'weather_alert_db',
    });

    try {
        await connection.execute(`
            CREATE TABLE IF NOT EXISTS routeguard_trips (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NULL,
                title VARCHAR(255) NOT NULL DEFAULT 'Trip',
                origin_name VARCHAR(255) NOT NULL,
                origin_lat DECIMAL(10, 7) NOT NULL,
                origin_lon DECIMAL(10, 7) NOT NULL,
                destination_name VARCHAR(255) NOT NULL,
                destination_lat DECIMAL(10, 7) NOT NULL,
                destination_lon DECIMAL(10, 7) NOT NULL,
                departure_time TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                status ENUM('planned', 'active', 'completed', 'cancelled') NOT NULL DEFAULT 'planned',
                selected_route_index INT NOT NULL DEFAULT 0,
                route_data JSON NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                CONSTRAINT fk_routeguard_trips_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);
        console.log('✅ Table routeguard_trips verified / created.');

        await connection.execute(`
            CREATE TABLE IF NOT EXISTS routeguard_checkpoints (
                id INT AUTO_INCREMENT PRIMARY KEY,
                trip_id INT NOT NULL,
                sequence_index INT NOT NULL,
                lat DECIMAL(10, 7) NOT NULL,
                lon DECIMAL(10, 7) NOT NULL,
                name VARCHAR(255) NULL,
                cumulative_distance_km DECIMAL(8, 2) NOT NULL,
                estimated_arrival TIMESTAMP NOT NULL,
                weather_risk_score DECIMAL(4, 3) NULL,
                weather_risk_level ENUM('LOW', 'MODERATE', 'HIGH', 'SEVERE', 'UNAVAILABLE') NOT NULL DEFAULT 'UNAVAILABLE',
                weather_snapshot JSON NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT fk_routeguard_checkpoints_trip FOREIGN KEY (trip_id) REFERENCES routeguard_trips(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);
        console.log('✅ Table routeguard_checkpoints verified / created.');
        console.log('✅ RouteGuard migration finished successfully.');
    } catch (err: any) {
        console.error('❌ RouteGuard migration error:', err.message);
        throw err;
    } finally {
        await connection.end();
    }
}

// Allow direct execution
if (process.argv[1]?.endsWith('migration-routeguard.ts') || process.argv[1]?.endsWith('migration-routeguard.js')) {
    runRouteguardMigration().catch((err) => {
        console.error('Fatal migration failure:', err);
        process.exit(1);
    });
}
