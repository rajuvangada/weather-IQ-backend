/**
 * Task B — the audit database-isolation guard.
 *
 * WHY THIS EXISTS
 * `tests/globalSetup.ts` fails closed, but only inside Jest. Direct HTTP calls
 * and browser-driven audits talk to a running server and bypassed it entirely;
 * a Stage 6 audit wrote one user and two trips into the working database that
 * way. This guard is enforced by the SERVER, against the connection the server
 * actually holds, so a client cannot skip it by forgetting to check.
 *
 * The service refuses by throwing and the middleware answers 503, so neither
 * can be ignored by a caller that discards a return value.
 *
 * Refusal paths are exercised through the injectable identity source rather
 * than jest.spyOn: under ESM the module namespace is read-only, and pointing a
 * real suite at a production database to test the refusal would be absurd.
 */
import { describe, it, expect, jest } from '@jest/globals';
import {
  isTestDatabaseName,
  isKnownProductionName,
  describeDatabaseIdentity,
  assertTestDatabase,
  requireTestDatabase,
  type DatabaseIdentity,
} from '../../src/config/databaseIdentity.js';

const identityOf = (
  database: string,
  isKnownProduction = false,
): DatabaseIdentity => ({
  database,
  host: 'localhost',
  port: 3307,
  isTest: database.endsWith('_test'),
  isKnownProduction,
});

describe('Task B — database name classification', () => {
  it('accepts only names ending in _test', () => {
    expect(isTestDatabaseName('weatheriq_test')).toBe(true);
    expect(isTestDatabaseName('anything_test')).toBe(true);
    expect(isTestDatabaseName('weather_alert_db')).toBe(false);
    expect(isTestDatabaseName('weatheriq')).toBe(false);
    expect(isTestDatabaseName('')).toBe(false);
    expect(isTestDatabaseName('test_weatheriq')).toBe(false);
  });

  it('flags the known production database by name', () => {
    expect(isKnownProductionName('weather_alert_db')).toBe(true);
    expect(isKnownProductionName('weatheriq')).toBe(true);
    expect(isKnownProductionName('production')).toBe(true);
    expect(isKnownProductionName('weatheriq_test')).toBe(false);
  });

  it('does not accept a near-miss that merely contains "test"', () => {
    expect(isTestDatabaseName('weatheriq_testdb')).toBe(false);
    expect(isTestDatabaseName('test')).toBe(false);
    expect(isTestDatabaseName('weatheriq_test_prod')).toBe(false);
  });
});

describe('Task B — identity reflects the live connection', () => {
  it('reports the database the process is actually attached to', async () => {
    const id = await describeDatabaseIdentity();
    // The Jest suite is guarded onto a test database, so this must hold.
    expect(id.database).toMatch(/_test$/);
    expect(id.isTest).toBe(true);
    expect(id.isKnownProduction).toBe(false);
    expect(id.port).toBeGreaterThan(0);
  });

  it('resolves for an isolated connection', async () => {
    const id = await assertTestDatabase('test suite');
    expect(id.isTest).toBe(true);
  });
});

describe('Task B — the guard fails closed', () => {
  it('refuses a known production database and names the hazard', async () => {
    const source = async () => identityOf('weather_alert_db', true);

    await expect(assertTestDatabase('unit check', source)).rejects.toThrow(/weather_alert_db/);
    await expect(assertTestDatabase('unit check', source)).rejects.toThrow(/KNOWN PRODUCTION/);
    await expect(assertTestDatabase('unit check', source)).rejects.toThrow(
      /must target an isolated database/,
    );
  });

  it('refuses a non-production name that is still not a test database', async () => {
    const source = async () => identityOf('some_other_db');
    await expect(assertTestDatabase('unit check', source)).rejects.toThrow(
      /not a \*_test database/,
    );
  });

  it('refuses an empty database name, which would fall through to a default', async () => {
    const source = async () => identityOf('');
    await expect(assertTestDatabase('unit check', source)).rejects.toThrow(/\(empty\)/);
  });

  it('names the operation in the refusal so the source is identifiable', async () => {
    const source = async () => identityOf('weather_alert_db', true);
    await expect(assertTestDatabase('my audit step', source)).rejects.toThrow(/my audit step/);
  });

  it('accepts an isolated database without complaint', async () => {
    const source = async () => identityOf('weatheriq_test');
    await expect(assertTestDatabase('unit check', source)).resolves.toMatchObject({
      database: 'weatheriq_test',
      isTest: true,
    });
  });
});

describe('Task B — the middleware answers 503, not a silent pass', () => {
  const mockRes = () => {
    const json = jest.fn();
    const status = jest.fn(() => ({ json }));
    return { res: { status } as never, status, json };
  };

  it('returns 503 with DATABASE_NOT_ISOLATED when the database is not isolated', async () => {
    const mw = requireTestDatabase('middleware check', async () => identityOf('weather_alert_db', true));
    const { res, status, json } = mockRes();
    const next = jest.fn();

    await mw({} as never, res, next as never);

    expect(status).toHaveBeenCalledWith(503);
    expect(next).not.toHaveBeenCalled();
    const payload = json.mock.calls[0][0] as { error: { code: string; message: string } };
    expect(payload.error.code).toBe('DATABASE_NOT_ISOLATED');
    expect(payload.error.message).toMatch(/weather_alert_db/);
  });

  it('calls next() when the database is isolated', async () => {
    const mw = requireTestDatabase('middleware check', async () => identityOf('weatheriq_test'));
    const { res, status } = mockRes();
    const next = jest.fn();

    await mw({} as never, res, next as never);

    expect(next).toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
  });
});
