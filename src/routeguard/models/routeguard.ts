import {
  mysqlTable,
  serial,
  int,
  varchar,
  decimal,
  timestamp,
  json,
  mysqlEnum,
  uniqueIndex,
  index,
} from 'drizzle-orm/mysql-core';
import { users } from '../../models/user.js';

/**
 * Blueprint §9.1 routeguard_trips
 * Represents a saved, planned, or active road corridor trip.
 */
export const routeguardTrips = mysqlTable(
  'routeguard_trips',
  {
    id: serial('id').primaryKey(),
    userId: int('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    title: varchar('title', { length: 255 }).notNull().default('Trip'),
    originName: varchar('origin_name', { length: 255 }).notNull(),
    originLat: decimal('origin_lat', { precision: 10, scale: 6 }).notNull(),
    originLon: decimal('origin_lon', { precision: 10, scale: 6 }).notNull(),
    destinationName: varchar('destination_name', { length: 255 }).notNull(),
    destinationLat: decimal('destination_lat', { precision: 10, scale: 6 }).notNull(),
    destinationLon: decimal('destination_lon', { precision: 10, scale: 6 }).notNull(),
    departureTime: timestamp('departure_time').notNull(),
    selectedRouteId: varchar('selected_route_id', { length: 64 }),
    idempotencyKey: varchar('idempotency_key', { length: 128 }),
    routeSummary: varchar('route_summary', { length: 255 }),
    vehicleType: varchar('vehicle_type', { length: 50 }).default('car'),
    totalDistanceKm: decimal('total_distance_km', { precision: 8, scale: 2 }).notNull(),
    totalDurationMin: int('total_duration_min').notNull(),
    routeGeometryGeojson: json('route_geometry_geojson').notNull(),
    providerRouting: varchar('provider_routing', { length: 30 }).default('osrm'),
    status: mysqlEnum('status', ['planned', 'active', 'completed', 'cancelled'])
      .default('planned')
      .notNull(),
    monitoringStartedAt: timestamp('monitoring_started_at'),
    endedAt: timestamp('ended_at'),
    contractVersion: varchar('contract_version', { length: 20 }).default('1.0.0'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    userIdStatusIdx: index('idx_trips_user_status').on(table.userId, table.status),
    userIdDepTimeIdx: index('idx_trips_user_dep_time').on(table.userId, table.departureTime),
    statusIdx: index('idx_trips_status').on(table.status),
    userIdIdempotencyUnique: uniqueIndex('uniq_trips_user_idem').on(table.userId, table.idempotencyKey),
  })
);

/**
 * Blueprint §9.1 routeguard_trip_checkpoints
 * Pre-sampled highway checkpoints along the corridor.
 * D-03: No live latitude/longitude columns.
 */
export const routeguardTripCheckpoints = mysqlTable(
  'routeguard_trip_checkpoints',
  {
    id: serial('id').primaryKey(),
    tripId: int('trip_id')
      .references(() => routeguardTrips.id, { onDelete: 'cascade' })
      .notNull(),
    sequenceOrder: int('sequence_order').notNull(),
    lat: decimal('lat', { precision: 10, scale: 6 }).notNull(),
    lon: decimal('lon', { precision: 10, scale: 6 }).notNull(),
    name: varchar('name', { length: 255 }),
    segmentDistanceKm: decimal('segment_distance_km', { precision: 8, scale: 2 }).notNull(),
    distanceFromStartKm: decimal('distance_from_start_km', { precision: 8, scale: 2 }).notNull(),
    estimatedArrivalTime: timestamp('estimated_arrival_time').notNull(),
    etaSource: varchar('eta_source', { length: 30 }).default('step_duration').notNull(),
    weatherSnapshotJson: json('weather_snapshot_json'),
    wrriScore: decimal('wrri_score', { precision: 5, scale: 4 }), // Nullable per D-11 (unavailable != 0)
    riskTier: mysqlEnum('risk_tier', ['LOW', 'MODERATE', 'HIGH', 'SEVERE', 'UNAVAILABLE'])
      .default('UNAVAILABLE')
      .notNull(),
    riskStatus: varchar('risk_status', { length: 20 }).default('ok').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    tripSeqUnique: uniqueIndex('uniq_trip_checkpoints_seq').on(table.tripId, table.sequenceOrder),
  })
);

/**
 * Blueprint §9.1 routeguard_trip_risk_assessments
 * Periodic or on-demand corridor risk reassessments. Nullable scores mandatory.
 */
export const routeguardTripRiskAssessments = mysqlTable(
  'routeguard_trip_risk_assessments',
  {
    id: serial('id').primaryKey(),
    tripId: int('trip_id')
      .references(() => routeguardTrips.id, { onDelete: 'cascade' })
      .notNull(),
    assessmentKind: mysqlEnum('assessment_kind', ['plan', 'reassess', 'monitor'])
      .default('plan')
      .notNull(),
    routeId: varchar('route_id', { length: 64 }),
    compositeWrri: decimal('composite_wrri', { precision: 5, scale: 4 }),
    maxRiskTier: mysqlEnum('max_risk_tier', ['LOW', 'MODERATE', 'HIGH', 'SEVERE', 'UNAVAILABLE']),
    riskStatus: varchar('risk_status', { length: 20 }).default('ok').notNull(),
    coverageDistancePct: decimal('coverage_distance_pct', { precision: 5, scale: 2 }).notNull(),
    primaryHazard: varchar('primary_hazard', { length: 50 }),
    rankingScore: decimal('ranking_score', { precision: 6, scale: 4 }),
    weightsJson: json('weights_json'),
    modelVersion: varchar('model_version', { length: 20 }).default('wrri-v2').notNull(),
    explanationJson: json('explanation_json'),
    forecastFetchedAt: timestamp('forecast_fetched_at').notNull(),
    assessedAt: timestamp('assessed_at').defaultNow().notNull(),
  },
  (table) => ({
    tripAssessedIdx: index('idx_assessments_trip_assessed').on(table.tripId, table.assessedAt),
  })
);

/**
 * Blueprint §9.1 routeguard_trip_events
 * Scaffolding for Phases 4-5 lifecycle events. D-03: No live GPS coordinates.
 */
export const routeguardTripEvents = mysqlTable(
  'routeguard_trip_events',
  {
    id: serial('id').primaryKey(),
    tripId: int('trip_id')
      .references(() => routeguardTrips.id, { onDelete: 'cascade' })
      .notNull(),
    eventType: mysqlEnum('event_type', [
      'risk_escalation',
      'risk_clear',
      'route_deviation',
      'delay_warning',
      'monitoring_degraded',
      'monitoring_restored',
      'trip_started',
      'trip_ended',
    ]).notNull(),
    severity: mysqlEnum('severity', ['info', 'warning', 'severe']).default('info').notNull(),
    checkpointSequence: int('checkpoint_sequence'),
    message: varchar('message', { length: 500 }).notNull(),
    payloadJson: json('payload_json'),
    dedupeKey: varchar('dedupe_key', { length: 191 }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    dedupeUnique: uniqueIndex('uniq_trip_events_dedupe').on(table.dedupeKey),
    tripCreatedIdx: index('idx_events_trip_created').on(table.tripId, table.createdAt),
  })
);

/**
 * Blueprint §9.1 routeguard_trip_alert_deliveries
 */
export const routeguardTripAlertDeliveries = mysqlTable(
  'routeguard_trip_alert_deliveries',
  {
    id: serial('id').primaryKey(),
    eventId: int('event_id')
      .references(() => routeguardTripEvents.id, { onDelete: 'cascade' })
      .notNull(),
    channel: mysqlEnum('channel', ['in_app', 'push', 'email', 'sms']).notNull(),
    state: mysqlEnum('state', ['queued', 'attempted', 'accepted', 'confirmed', 'failed', 'suppressed'])
      .default('queued')
      .notNull(),
    providerRef: varchar('provider_ref', { length: 255 }),
    errorCode: varchar('error_code', { length: 50 }),
    attempts: int('attempts').default(0).notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    eventChannelUnique: uniqueIndex('uniq_deliveries_event_channel').on(table.eventId, table.channel),
  })
);

/**
 * Blueprint §9.1 routeguard_trip_monitor_state
 */
export const routeguardTripMonitorState = mysqlTable('routeguard_trip_monitor_state', {
  tripId: int('trip_id')
    .primaryKey()
    .references(() => routeguardTrips.id, { onDelete: 'cascade' }),
  lastEvaluatedAt: timestamp('last_evaluated_at'),
  lastAlertTier: mysqlEnum('last_alert_tier', ['LOW', 'MODERATE', 'HIGH', 'SEVERE', 'UNAVAILABLE']),
  lastAlertScore: decimal('last_alert_score', { precision: 5, scale: 4 }),
  lastAlertAt: timestamp('last_alert_at'),
  lastForecastFetchedAt: timestamp('last_forecast_fetched_at'),
  lastProgressAt: timestamp('last_progress_at'),
  cooldownUntil: timestamp('cooldown_until'),
  consecutiveFailures: int('consecutive_failures').default(0).notNull(),
});

// Backwards compatibility aliases
export const routeguardCheckpoints = routeguardTripCheckpoints;

export type RouteguardTrip = typeof routeguardTrips.$inferSelect;
export type NewRouteguardTrip = typeof routeguardTrips.$inferInsert;
export type RouteguardTripCheckpoint = typeof routeguardTripCheckpoints.$inferSelect;
export type NewRouteguardTripCheckpoint = typeof routeguardTripCheckpoints.$inferInsert;
export type RouteguardTripRiskAssessment = typeof routeguardTripRiskAssessments.$inferSelect;
export type NewRouteguardTripRiskAssessment = typeof routeguardTripRiskAssessments.$inferInsert;
export type RouteguardTripEvent = typeof routeguardTripEvents.$inferSelect;
export type NewRouteguardTripEvent = typeof routeguardTripEvents.$inferInsert;
export type RouteguardTripAlertDelivery = typeof routeguardTripAlertDeliveries.$inferSelect;
export type NewRouteguardTripAlertDelivery = typeof routeguardTripAlertDeliveries.$inferInsert;
export type RouteguardTripMonitorState = typeof routeguardTripMonitorState.$inferSelect;
export type NewRouteguardTripMonitorState = typeof routeguardTripMonitorState.$inferInsert;
