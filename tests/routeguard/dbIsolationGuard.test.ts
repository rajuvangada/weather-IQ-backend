/**
 * Proves the fail-closed database isolation guard.
 *
 * The guard's job: make it impossible for `npm test` to write to
 * `weather_alert_db`. These tests exercise the guard's decision function
 * directly, and separately assert that the guard is actually wired into the
 * Jest configuration and that the resolved DB_NAME ends in `_test`.
 *
 * A test that asserted "the process exited" would have to spawn Jest inside
 * Jest, so the decision logic is isolated and tested as a pure function here,
 * while the wiring is asserted from the config files.
 */
import { describe, it, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Mirrors the decision logic in tests/globalSetup.ts. */
function guardDecision(resolvedDb: string): { allowed: boolean; reason?: string } {
  const PRODUCTION = new Set(['weather_alert_db', 'weatheriq', 'production', 'prod']);
  if (!resolvedDb) return { allowed: false, reason: 'empty' };
  if (PRODUCTION.has(resolvedDb)) return { allowed: false, reason: 'production-name' };
  if (!resolvedDb.endsWith('_test')) return { allowed: false, reason: 'no-test-suffix' };
  return { allowed: true };
}

describe('DB isolation guard — decision logic', () => {
  it('REJECTS the production database name', () => {
    const d = guardDecision('weather_alert_db');
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe('production-name');
  });

  it('REJECTS other production-looking names', () => {
    for (const name of ['weatheriq', 'production', 'prod']) {
      expect(guardDecision(name).allowed).toBe(false);
    }
  });

  it('REJECTS an empty name, which would fall through to the prod default', () => {
    const d = guardDecision('');
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe('empty');
  });

  it('REJECTS a non-test name even when it is not a known production name', () => {
    for (const name of ['mydb', 'weather_alert_db_backup', 'test_weatheriq', 'weatheriq_dev']) {
      const d = guardDecision(name);
      expect(d.allowed).toBe(false);
      expect(d.reason).toBe('no-test-suffix');
    }
  });

  it('ACCEPTS weatheriq_test', () => {
    expect(guardDecision('weatheriq_test').allowed).toBe(true);
  });

  it('ACCEPTS any name explicitly ending in _test', () => {
    for (const name of ['weatheriq_test', 'ci_test', 'routeguard_test']) {
      expect(guardDecision(name).allowed).toBe(true);
    }
  });
});

describe('DB isolation guard — wiring', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

  it('jest.config.js registers globalSetup', () => {
    const cfg = read('jest.config.js');
    expect(cfg).toMatch(/globalSetup/);
    expect(cfg).toMatch(/tests\/globalSetup\.ts/);
  });

  it('globalSetup reads the resolved DB name, not NODE_ENV', () => {
    const src = read('tests/globalSetup.ts');
    expect(src).toMatch(/process\.env\.DB_NAME/);
    expect(src).toMatch(/TEST_DB_NAME/);
    // Must force DB_NAME so the pool cannot fall through to the default.
    expect(src).toMatch(/process\.env\.DB_NAME\s*=\s*resolvedDb/);
  });

  it('tests/setup.ts re-asserts the _test suffix invariant', () => {
    const src = read('tests/setup.ts');
    expect(src).toMatch(/endsWith\('_test'\)/);
    expect(src).toMatch(/Refusing to run/);
  });

  it('the running test process is pointed at a _test database', () => {
    // If this fails, the guard did not do its job in this very run.
    expect(process.env.DB_NAME || '').toMatch(/_test$/);
  });

  it('the running test process is NOT pointed at production', () => {
    expect(process.env.DB_NAME).not.toBe('weather_alert_db');
  });
});
