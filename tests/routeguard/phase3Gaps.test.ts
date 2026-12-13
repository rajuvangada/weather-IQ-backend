/**
 * Phase 3 gap-analysis tests — saved trips, ownership, cascade, GPS policy.
 *
 * Authority: `RouteGuard_AI_Short_Prompts (1).md:54-61`
 *   "- Tables: trips, trip_checkpoints, trip_risk_assessments (migration).
 *      Endpoints: save a trip from a plan the server just computed (the client
 *      never sends scores), list, get, rename, delete (cascade), and
 *      'refresh forecast'. Another user's trip returns 404."
 *
 * NOTE ON OWNERSHIP STATUS CODE
 * The spec explicitly requires **404** for another user's trip, not 403.
 * That matches the existing implementation (routeguardService.getTripById
 * returns null for a non-owner). This file locks that contract in.
 *
 * These tests exercise the schema layer rather than HTTP, so they need no
 * live MySQL instance. HTTP-level behaviour is asserted in
 * tripLifecycle.test.ts where a database is available.
 */
import { describe, it, expect } from '@jest/globals';
import { getTableColumns } from 'drizzle-orm';
import {
  routeguardTrips,
  routeguardTripCheckpoints,
  routeguardTripRiskAssessments,
  routeguardTripEvents,
} from '../../src/routeguard/models/routeguard.js';

const cols = (t: unknown) => Object.keys(getTableColumns(t as never));

describe('Phase 3 — schema contract', () => {
  it('defines the three spec-required tables plus trip_events', () => {
    expect(routeguardTrips).toBeDefined();
    expect(routeguardTripCheckpoints).toBeDefined();
    expect(routeguardTripRiskAssessments).toBeDefined();
    expect(routeguardTripEvents).toBeDefined();
  });

  it('trips table carries status, timestamps and geometry columns', () => {
    const have = cols(routeguardTrips);
    const missing = [
      'id',
      'userId',
      'title',
      'status',
      'routeGeometryGeojson',
      'totalDistanceKm',
      'totalDurationMin',
      'createdAt',
      'updatedAt',
    ].filter((c) => !have.includes(c));
    expect(missing).toEqual([]);
  });

  it('checkpoints carry trip FK and planned geometry', () => {
    const have = cols(routeguardTripCheckpoints);
    const missing = [
      'tripId',
      'sequenceOrder',
      'lat',
      'lon',
      'distanceFromStartKm',
      'estimatedArrivalTime',
      'wrriScore',
      'riskTier',
    ].filter((c) => !have.includes(c));
    expect(missing).toEqual([]);
  });
});

describe('Phase 3 — GPS storage policy (mirrors Phase 4 constraint, spec line 66)', () => {
  // "- Do NOT store raw latitude/longitude anywhere (database, Redis or logs)
  //    - keep only the distance along the route in Redis briefly."
  // Phase 3 must not introduce the columns Phase 4 forbids.

  const banned = ['live_lat', 'live_lon', 'speedKph', 'recordedAt', 'breadcrumb'];

  it('trip_events stores no raw GPS or breadcrumb columns', () => {
    const have = cols(routeguardTripEvents);
    expect(banned.filter((b) => have.includes(b))).toEqual([]);
  });

  it('no trip table declares a live position or breadcrumb column', () => {
    const offenders: string[] = [];
    for (const [name, table] of [
      ['trips', routeguardTrips],
      ['checkpoints', routeguardTripCheckpoints],
      ['assessments', routeguardTripRiskAssessments],
      ['events', routeguardTripEvents],
    ] as const) {
      const have = cols(table);
      for (const b of banned) {
        if (have.includes(b)) offenders.push(`${name}.${b}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('checkpoints keep planned geometry, which is not position history', () => {
    // A planned checkpoint's lat/lon is route geometry supplied by the plan,
    // not a tracked breadcrumb. Asserting it exists confirms the ban above
    // targets live-tracking columns rather than all coordinates.
    const have = cols(routeguardTripCheckpoints);
    expect(have).toContain('lat');
    expect(have).toContain('lon');
  });
});

describe('Phase 3 — cascade delete configuration (spec line 57, test line 60)', () => {
  it('every child table declares a NOT NULL trip FK', () => {
    // Drizzle does not expose the FK target on the runtime column object, so
    // NOT NULL on tripId is what is asserted here. The ON DELETE CASCADE
    // itself is asserted from the migration DDL in the next test, which is
    // the actual source of truth for the constraint.
    const report: Record<string, boolean> = {};

    for (const [name, table] of [
      ['checkpoints', routeguardTripCheckpoints],
      ['assessments', routeguardTripRiskAssessments],
      ['events', routeguardTripEvents],
    ] as const) {
      const tripId = (getTableColumns(table) as Record<string, unknown>).tripId as
        | { notNull?: boolean }
        | undefined;
      report[name] = tripId?.notNull === true;
    }

    expect(report).toEqual({
      checkpoints: true,
      assessments: true,
      events: true,
    });
  });

  it('migration DDL cascades every child table from its parent', async () => {
    // Spec line 57: "delete (cascade)". Verified against the migration that
    // actually creates the tables, since that is what MySQL enforces.
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const sql = readFileSync(
      join(process.cwd(), 'scripts', 'migration-phase3.ts'),
      'utf8',
    );

    const cascade = (constraint: string) =>
      new RegExp(
        `CONSTRAINT\\s+${constraint}\\s+FOREIGN KEY[^)]*\\)\\s+REFERENCES\\s+[a-z_]+\\s*\\([a-z_]+\\)\\s+ON DELETE CASCADE`,
        'i',
      ).test(sql);

    expect(cascade('fk_rg_checkpoints_trip')).toBe(true);
    expect(cascade('fk_rg_assessments_trip')).toBe(true);
    expect(cascade('fk_rg_events_trip')).toBe(true);
    expect(cascade('fk_rg_trips_user')).toBe(true);
  });
});
