import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

async function runAdditiveColumns() {
    const conn = await mysql.createConnection({
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '3306'),
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '',
        database: process.env.DB_NAME || 'weather_alert_db',
    });

    const [tripColsRaw] = await conn.execute('DESCRIBE routeguard_trips');
    const existingTripCols = new Set((tripColsRaw as any[]).map(c => c.Field));

    const tripColumns: Array<{ col: string; sql: string }> = [
        { col: 'selected_route_id', sql: "ALTER TABLE routeguard_trips ADD COLUMN selected_route_id VARCHAR(64) NULL;" },
        { col: 'route_summary', sql: "ALTER TABLE routeguard_trips ADD COLUMN route_summary VARCHAR(255) NULL;" },
        { col: 'vehicle_type', sql: "ALTER TABLE routeguard_trips ADD COLUMN vehicle_type VARCHAR(50) DEFAULT 'car';" },
        { col: 'total_distance_km', sql: "ALTER TABLE routeguard_trips ADD COLUMN total_distance_km DECIMAL(8, 2) NOT NULL DEFAULT 0.00;" },
        { col: 'total_duration_min', sql: "ALTER TABLE routeguard_trips ADD COLUMN total_duration_min INT NOT NULL DEFAULT 0;" },
        { col: 'route_geometry_geojson', sql: "ALTER TABLE routeguard_trips ADD COLUMN route_geometry_geojson JSON NULL;" },
        { col: 'provider_routing', sql: "ALTER TABLE routeguard_trips ADD COLUMN provider_routing VARCHAR(30) DEFAULT 'osrm';" },
        { col: 'monitoring_started_at', sql: "ALTER TABLE routeguard_trips ADD COLUMN monitoring_started_at TIMESTAMP NULL;" },
        { col: 'ended_at', sql: "ALTER TABLE routeguard_trips ADD COLUMN ended_at TIMESTAMP NULL;" },
        { col: 'contract_version', sql: "ALTER TABLE routeguard_trips ADD COLUMN contract_version VARCHAR(20) DEFAULT '1.0.0';" }
    ];

    for (const item of tripColumns) {
        if (!existingTripCols.has(item.col)) {
            console.log(`Adding ${item.col} to routeguard_trips...`);
            await conn.execute(item.sql);
        }
    }

    const [cpColsRaw] = await conn.execute('DESCRIBE routeguard_checkpoints');
    const existingCpCols = new Set((cpColsRaw as any[]).map(c => c.Field));

    const cpColumns: Array<{ col: string; sql: string }> = [
        { col: 'sequence_order', sql: "ALTER TABLE routeguard_checkpoints ADD COLUMN sequence_order INT NOT NULL DEFAULT 0;" },
        { col: 'segment_distance_km', sql: "ALTER TABLE routeguard_checkpoints ADD COLUMN segment_distance_km DECIMAL(8, 2) NOT NULL DEFAULT 0.00;" },
        { col: 'distance_from_start_km', sql: "ALTER TABLE routeguard_checkpoints ADD COLUMN distance_from_start_km DECIMAL(8, 2) NOT NULL DEFAULT 0.00;" },
        { col: 'estimated_arrival_time', sql: "ALTER TABLE routeguard_checkpoints ADD COLUMN estimated_arrival_time TIMESTAMP NULL;" },
        { col: 'eta_source', sql: "ALTER TABLE routeguard_checkpoints ADD COLUMN eta_source VARCHAR(30) NOT NULL DEFAULT 'step_duration';" },
        { col: 'weather_snapshot_json', sql: "ALTER TABLE routeguard_checkpoints ADD COLUMN weather_snapshot_json JSON NULL;" },
        { col: 'wrri_score', sql: "ALTER TABLE routeguard_checkpoints ADD COLUMN wrri_score DECIMAL(5, 4) NULL;" },
        { col: 'risk_tier', sql: "ALTER TABLE routeguard_checkpoints ADD COLUMN risk_tier ENUM('LOW', 'MODERATE', 'HIGH', 'SEVERE', 'UNAVAILABLE') NOT NULL DEFAULT 'UNAVAILABLE';" },
        { col: 'risk_status', sql: "ALTER TABLE routeguard_checkpoints ADD COLUMN risk_status VARCHAR(20) NOT NULL DEFAULT 'ok';" }
    ];

    for (const item of cpColumns) {
        if (!existingCpCols.has(item.col)) {
            console.log(`Adding ${item.col} to routeguard_checkpoints...`);
            await conn.execute(item.sql);
        }
    }

    const [cols] = await conn.execute('DESCRIBE routeguard_trips');
    console.log('✅ Final routeguard_trips columns:', (cols as any[]).map(c => c.Field));
    await conn.end();
}

runAdditiveColumns().catch(console.error);
