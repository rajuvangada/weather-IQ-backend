/**
 * Jest global setup — FAIL-CLOSED database isolation guard.
 *
 * Runs once before any test file or module import, so it can force the
 * test database name before `src/config/database.ts` calls dotenv.config()
 * and builds its pool.
 *
 * WHY THIS EXISTS
 * `tests/setup.ts` previously set only NODE_ENV=test. `config/database.ts`
 * defaults `database` to `weather_alert_db`, which is the PRODUCTION
 * database. So `npm test` ran integration suites against production data.
 * This guard makes that impossible: if the resolved database name is not a
 * dedicated test database, the whole run aborts before a single write.
 *
 * The check reads the resolved value that the connection will actually use
 * (POSTGRES-style precedence is not used here; DB_NAME is the single source),
 * not NODE_ENV, which proves nothing about which database is targeted.
 */
import dotenv from 'dotenv';
import path from 'node:path';

const PRODUCTION_DB_NAMES = new Set(['weather_alert_db', 'weatheriq', 'production', 'prod']);

function fail(lines: string[]): never {
  const bar = '='.repeat(72);
  console.error(`\n${bar}\n  REFUSING TO RUN TESTS — DATABASE ISOLATION NOT SATISFIED\n${bar}`);
  for (const l of lines) console.error(`  ${l}`);
  console.error(`${bar}\n`);
  process.exit(1);
}

export default async function globalSetup(): Promise<void> {
  // Load the project .env exactly as the application does, so the guard sees
  // the same values the connection pool would.
  dotenv.config({ path: path.resolve(process.cwd(), '.env') });

  // A test-specific override may be supplied without touching .env.
  const resolvedDb = process.env.TEST_DB_NAME || process.env.DB_NAME || '';

  if (!resolvedDb) {
    fail([
      'No database name resolved from TEST_DB_NAME or DB_NAME.',
      'Refusing to run: an empty name would fall through to the',
      'production default in src/config/database.ts.',
    ]);
  }

  if (PRODUCTION_DB_NAMES.has(resolvedDb)) {
    fail([
      `Resolved database "${resolvedDb}" is a PRODUCTION database.`,
      '',
      'Tests must never run against production.',
      'Set TEST_DB_NAME=weatheriq_test (or another name ending in _test).',
    ]);
  }

  if (!resolvedDb.endsWith('_test')) {
    fail([
      `Resolved database "${resolvedDb}" does not end in "_test".`,
      '',
      'A test database must be explicitly named as one, so that a',
      'misconfiguration cannot silently point tests at real data.',
      'Set TEST_DB_NAME=weatheriq_test.',
    ]);
  }

  // Force the whole run onto the isolated database. Because this executes
  // before any test module is imported, config/database.ts will read these
  // values when it builds its pool.
  process.env.DB_NAME = resolvedDb;
  process.env.NODE_ENV = 'test';

  console.log(`\n✅ Test database isolation confirmed: ${resolvedDb} @ ${process.env.DB_HOST}:${process.env.DB_PORT}\n`);
}
