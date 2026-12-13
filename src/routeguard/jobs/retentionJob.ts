import { db } from '../../config/database.js';
import { routeguardTripRiskAssessments, routeguardTripEvents } from '../models/routeguard.js';
import { sql } from 'drizzle-orm';
import logger from '../../utils/logger.js';

export interface RetentionJobResult {
  deletedAssessmentsCount: number;
  deletedEventsCount: number;
  timestamp: string;
}

/**
 * RouteGuard AI Data Retention Job
 * Blueprint §9.3 & §6:
 * - Trips: until user deletes (cascade).
 * - Events: 90 days after creation.
 * - Assessments: keep latest 20 per trip, purge older.
 */
export async function runRetentionJob(): Promise<RetentionJobResult> {
  const startTime = Date.now();
  logger.info('[RouteGuard Retention] Starting data retention cleanup job...');

  let deletedAssessmentsCount = 0;
  let deletedEventsCount = 0;

  try {
    // 1. Purge events older than 90 days
    const eventsResult = await db.execute(sql`
      DELETE FROM routeguard_trip_events
      WHERE created_at < NOW() - INTERVAL 90 DAY
    `);
    deletedEventsCount = (eventsResult as any)?.[0]?.affectedRows ?? 0;

    // 2. Purge assessments older than latest 20 per trip
    const assessmentsResult = await db.execute(sql`
      DELETE FROM routeguard_trip_risk_assessments
      WHERE id NOT IN (
        SELECT id FROM (
          SELECT id,
                 ROW_NUMBER() OVER (PARTITION BY trip_id ORDER BY assessed_at DESC) as rn
          FROM routeguard_trip_risk_assessments
        ) ranked_assessments
        WHERE ranked_assessments.rn <= 20
      )
    `);
    deletedAssessmentsCount = (assessmentsResult as any)?.[0]?.affectedRows ?? 0;

    const durationMs = Date.now() - startTime;
    logger.info(
      `[RouteGuard Retention] Completed in ${durationMs}ms: deleted ${deletedAssessmentsCount} excess assessments, ${deletedEventsCount} expired events (>90 days).`
    );

    return {
      deletedAssessmentsCount,
      deletedEventsCount,
      timestamp: new Date().toISOString(),
    };
  } catch (error: any) {
    logger.error('[RouteGuard Retention] Retention cleanup failed', { error: error?.message || String(error) });
    throw error;
  }
}
