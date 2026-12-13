/**
 * Database identity preflight for audit and test workflows.
 *
 * WHY THIS EXISTS
 * The Jest isolation guard (tests/globalSetup.ts) fails closed, but it only
 * runs inside the Jest process. Direct HTTP calls (`curl`, integration
 * scripts) and browser-driven audits bypass it entirely: they talk to a
 * running server, and that server may be attached to any database. A Stage 6
 * audit wrote one user and two trips into the working database (`weather_alert_db`)
 * precisely that way — the request path had no guard at all.
 *
 * WHAT IT DOES
 * Exposes:
 *   - `assertTestDatabase()` — server-side, fails closed unless the connection
 *     is a *_test database. Call it from an audit-only route or at boot when
 *     AUDIT_MODE is set.
 *   - `describeDatabaseIdentity()` — reports the resolved database so a client
 *     can verify the server it is about to write through.
 *
 * The important property is that the check is performed by the SERVER, against
 * the connection the server actually holds. A client cannot spoof it, and a
 * client that forgets to check cannot accidentally skip it.
 */
import { db } from './database.js';
import { sql } from 'drizzle-orm';
import type { Request, Response, NextFunction } from 'express';

/** A database name is only acceptable if it is explicitly a test database. */
export function isTestDatabaseName(name: string): boolean {
  return typeof name === 'string' && name.endsWith('_test');
}

/**
 * Names that look like production even without further context. Kept explicit
 * so the error message can name the specific hazard.
 */
const KNOWN_PRODUCTION_NAMES = ['weather_alert_db', 'weatheriq', 'production', 'prod'];

export function isKnownProductionName(name: string): boolean {
  return KNOWN_PRODUCTION_NAMES.includes(name);
}

export interface DatabaseIdentity {
  database: string;
  host: string;
  port: number;
  isTest: boolean;
  isKnownProduction: boolean;
}

/** Ask the live connection what it is actually attached to. */
export async function describeDatabaseIdentity(): Promise<DatabaseIdentity> {
  const rows = await db.execute(sql`SELECT DATABASE() AS db, @@hostname AS host, @@port AS port`);
  const row = (rows as unknown as [Array<{ db: string | null; host: string; port: number }>])[0][0];
  const name = row?.db ?? '';
  return {
    database: name,
    host: String(row?.host ?? ''),
    port: Number(row?.port ?? 0),
    isTest: isTestDatabaseName(name),
    isKnownProduction: isKnownProductionName(name),
  };
}

/**
 * Fail closed unless the live connection is a test database.
 *
 * Throws rather than returning a boolean: a caller that ignores a return value
 * would defeat the guard, and that is the exact failure mode being prevented.
 *
 * `identitySource` is injectable so the guard's refusal paths can be tested
 * against a synthetic production identity without pointing a real suite at a
 * production database. Under ESM the module namespace is read-only, so a
 * parameter is the clean seam where jest.spyOn cannot be used.
 */
export async function assertTestDatabase(
  context: string,
  identitySource: () => Promise<DatabaseIdentity> = describeDatabaseIdentity,
): Promise<DatabaseIdentity> {
  const identity = await identitySource();

  if (!identity.isTest) {
    const hazard = identity.isKnownProduction
      ? ` "${identity.database}" is a KNOWN PRODUCTION database.`
      : '';
    throw new Error(
      `Refusing to run "${context}": resolved database is ` +
        `"${identity.database || '(empty)'}", which is not a *_test database.${hazard} ` +
        'Audit and test workflows must target an isolated database. ' +
        'Start the audit backend with DB_NAME=weatheriq_test.',
    );
  }

  return identity;
}

/**
 * Express middleware enforcing the guard on write-capable audit routes.
 *
 * Mount this in front of any endpoint an audit workflow will POST to. It
 * answers 503 (not 500) so the condition reads as "this server is not
 * configured for what you are asking", and it never partial-writes: the check
 * runs before the handler.
 */
export function requireTestDatabase(
  context: string,
  identitySource?: () => Promise<DatabaseIdentity>,
) {
  return async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await assertTestDatabase(context, identitySource);
      next();
    } catch (error) {
      res.status(503).json({
        success: false,
        error: {
          code: 'DATABASE_NOT_ISOLATED',
          message: (error as Error).message,
        },
      });
    }
  };
}
