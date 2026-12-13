import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

/**
 * Phase 3 Migration: Additive tables per Blueprint §9.1
 * - routeguard_trips
 * - routeguard_trip_checkpoints
 * - routeguard_trip_risk_assessments
 * - routeguard_trip_events
 * - routeguard_trip_alert_deliveries
 * - routeguard_trip_monitor_state
 */
export async function runPhase3Migration(): Promise<void> {
    console.log('🔄 Running Phase 3 additive database migration...');

    const connection = await mysql.createConnection({
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '3306'),
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '',
        database: process.env.DB_NAME || 'weather_alert_db',
    });

    try {
        // 1. routeguard_trips
        await connection.execute(`
            CREATE TABLE IF NOT EXISTS routeguard_trips (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                title VARCHAR(255) NOT NULL DEFAULT 'Trip',
                origin_name VARCHAR(255) NOT NULL,
                origin_lat DECIMAL(10, 6) NOT NULL,
                origin_lon DECIMAL(10, 6) NOT NULL,
                destination_name VARCHAR(255) NOT NULL,
                destination_lat DECIMAL(10, 6) NOT NULL,
                destination_lon DECIMAL(10, 6) NOT NULL,
                departure_time TIMESTAMP NOT NULL,
                selected_route_id VARCHAR(64) NULL,
                route_summary VARCHAR(255) NULL,
                vehicle_type VARCHAR(50) DEFAULT 'car',
                total_distance_km DECIMAL(8, 2) NOT NULL,
                total_duration_min INT NOT NULL,
                route_geometry_geojson JSON NOT NULL,
                provider_routing VARCHAR(30) DEFAULT 'osrm',
                status ENUM('planned', 'active', 'completed', 'cancelled') NOT NULL DEFAULT 'planned',
                monitoring_started_at TIMESTAMP NULL,
                ended_at TIMESTAMP NULL,
                contract_version VARCHAR(20) DEFAULT '1.0.0',
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                INDEX idx_trips_user_status (user_id, status),
                INDEX idx_trips_user_dep_time (user_id, departure_time),
                INDEX idx_trips_status (status),
                CONSTRAINT fk_rg_trips_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);
        console.log('✅ Table routeguard_trips verified.');

        // 2. routeguard_trip_checkpoints
        await connection.execute(`
            CREATE TABLE IF NOT EXISTS routeguard_trip_checkpoints (
                id INT AUTO_INCREMENT PRIMARY KEY,
                trip_id INT NOT NULL,
                sequence_order INT NOT NULL,
                lat DECIMAL(10, 6) NOT NULL,
                lon DECIMAL(10, 6) NOT NULL,
                name VARCHAR(255) NULL,
                segment_distance_km DECIMAL(8, 2) NOT NULL,
                distance_from_start_km DECIMAL(8, 2) NOT NULL,
                estimated_arrival_time TIMESTAMP NOT NULL,
                eta_source VARCHAR(30) NOT NULL DEFAULT 'step_duration',
                weather_snapshot_json JSON NULL,
                wrri_score DECIMAL(5, 4) NULL,
                risk_tier ENUM('LOW', 'MODERATE', 'HIGH', 'SEVERE', 'UNAVAILABLE') NOT NULL DEFAULT 'UNAVAILABLE',
                risk_status VARCHAR(20) NOT NULL DEFAULT 'ok',
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE INDEX uniq_trip_checkpoints_seq (trip_id, sequence_order),
                CONSTRAINT fk_rg_checkpoints_trip FOREIGN KEY (trip_id) REFERENCES routeguard_trips(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);
        console.log('✅ Table routeguard_trip_checkpoints verified.');

        // 3. routeguard_trip_risk_assessments
        await connection.execute(`
            CREATE TABLE IF NOT EXISTS routeguard_trip_risk_assessments (
                id INT AUTO_INCREMENT PRIMARY KEY,
                trip_id INT NOT NULL,
                assessment_kind ENUM('plan', 'reassess', 'monitor') NOT NULL DEFAULT 'plan',
                route_id VARCHAR(64) NULL,
                composite_wrri DECIMAL(5, 4) NULL,
                max_risk_tier ENUM('LOW', 'MODERATE', 'HIGH', 'SEVERE', 'UNAVAILABLE') NULL,
                risk_status VARCHAR(20) NOT NULL DEFAULT 'ok',
                coverage_distance_pct DECIMAL(5, 2) NOT NULL,
                primary_hazard VARCHAR(50) NULL,
                ranking_score DECIMAL(6, 4) NULL,
                weights_json JSON NULL,
                model_version VARCHAR(20) NOT NULL DEFAULT 'wrri-v2',
                explanation_json JSON NULL,
                forecast_fetched_at TIMESTAMP NOT NULL,
                assessed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_assessments_trip_assessed (trip_id, assessed_at),
                CONSTRAINT fk_rg_assessments_trip FOREIGN KEY (trip_id) REFERENCES routeguard_trips(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);
        console.log('✅ Table routeguard_trip_risk_assessments verified.');

        // 4. routeguard_trip_events (D-03: No live GPS coordinates)
        await connection.execute(`
            CREATE TABLE IF NOT EXISTS routeguard_trip_events (
                id INT AUTO_INCREMENT PRIMARY KEY,
                trip_id INT NOT NULL,
                event_type ENUM('risk_escalation','risk_clear','route_deviation','delay_warning','monitoring_degraded','monitoring_restored','trip_started','trip_ended') NOT NULL,
                severity ENUM('info', 'warning', 'severe') NOT NULL DEFAULT 'info',
                checkpoint_sequence INT NULL,
                message VARCHAR(500) NOT NULL,
                payload_json JSON NULL,
                dedupe_key VARCHAR(191) NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE INDEX uniq_trip_events_dedupe (dedupe_key),
                INDEX idx_events_trip_created (trip_id, created_at),
                CONSTRAINT fk_rg_events_trip FOREIGN KEY (trip_id) REFERENCES routeguard_trips(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);
        console.log('✅ Table routeguard_trip_events verified.');

        // 5. routeguard_trip_alert_deliveries
        await connection.execute(`
            CREATE TABLE IF NOT EXISTS routeguard_trip_alert_deliveries (
                id INT AUTO_INCREMENT PRIMARY KEY,
                event_id INT NOT NULL,
                channel ENUM('in_app', 'push', 'email', 'sms') NOT NULL,
                state ENUM('queued', 'attempted', 'accepted', 'confirmed', 'failed', 'suppressed') NOT NULL DEFAULT 'queued',
                provider_ref VARCHAR(255) NULL,
                error_code VARCHAR(50) NULL,
                attempts INT NOT NULL DEFAULT 0,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                UNIQUE INDEX uniq_deliveries_event_channel (event_id, channel),
                CONSTRAINT fk_rg_deliveries_event FOREIGN KEY (event_id) REFERENCES routeguard_trip_events(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);
        console.log('✅ Table routeguard_trip_alert_deliveries verified.');

        // 6. routeguard_trip_monitor_state
        await connection.execute(`
            CREATE TABLE IF NOT EXISTS routeguard_trip_monitor_state (
                trip_id INT PRIMARY KEY,
                last_evaluated_at TIMESTAMP NULL,
                last_alert_tier ENUM('LOW', 'MODERATE', 'HIGH', 'SEVERE', 'UNAVAILABLE') NULL,
                last_alert_score DECIMAL(5, 4) NULL,
                last_alert_at TIMESTAMP NULL,
                last_forecast_fetched_at TIMESTAMP NULL,
                last_progress_at TIMESTAMP NULL,
                cooldown_until TIMESTAMP NULL,
                consecutive_failures INT NOT NULL DEFAULT 0,
                CONSTRAINT fk_rg_monitor_state_trip FOREIGN KEY (trip_id) REFERENCES routeguard_trips(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);
        console.log('✅ Table routeguard_trip_monitor_state verified.');

        console.log('🎉 Phase 3 additive migration completed successfully.');
    } catch (err: any) {
        console.error('❌ Phase 3 migration failed:', err.message);
        throw err;
    } finally {
        await connection.end();
    }
}

/**
 * Rollback function for Phase 3 tables
 */
export async function rollbackPhase3Migration(): Promise<void> {
    console.log('⚠️ Running Phase 3 rollback (dropping only RouteGuard tables)...');
    const connection = await mysql.createConnection({
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '3306'),
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '',
        database: process.env.DB_NAME || 'weather_alert_db',
    });

    try {
        await connection.execute('DROP TABLE IF EXISTS routeguard_trip_monitor_state;');
        await connection.execute('DROP TABLE IF EXISTS routeguard_trip_alert_deliveries;');
        await connection.execute('DROP TABLE IF EXISTS routeguard_trip_events;');
        await connection.execute('DROP TABLE IF EXISTS routeguard_trip_risk_assessments;');
        await connection.execute('DROP TABLE IF EXISTS routeguard_trip_checkpoints;');
        await connection.execute('DROP TABLE IF EXISTS routeguard_trips;');
        console.log('✅ Rollback complete: Phase 3 tables dropped.');
    } finally {
        await connection.end();
    }
}

if (process.argv[1]?.includes('migration-phase3')) {
    if (process.argv.includes('--rollback')) {
        rollbackPhase3Migration().catch((e) => {
            console.error('Fatal rollback error:', e);
            process.exit(1);
        });
    } else {
        runPhase3Migration().catch((e) => {
            console.error('Fatal migration error:', e);
            process.exit(1);
        });
    }
}
