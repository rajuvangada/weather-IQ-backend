#!/usr/bin/env node
/**
 * Cross-platform launcher for database-backed tests.
 *
 * Sets DB_NAME to the isolated test database before spawning Jest, so the
 * test run cannot be pointed at production by whatever shell is in use.
 * Written as a Node script rather than `cross-env ... jest` deliberately:
 * `VAR=x cmd` is Unix-only syntax that PowerShell rejects, and adding
 * cross-env would mean a new dependency for three lines of env handling.
 *
 * tests/globalSetup.ts remains the authoritative guard — it aborts the run if
 * the resolved database name is not a *_test database. This launcher only
 * makes the correct name the default.
 *
 * Usage:
 *   node scripts/run-isolated-tests.mjs [jest args...]
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const TEST_DB = process.env.TEST_DB_NAME || 'weatheriq_test';

if (!TEST_DB.endsWith('_test')) {
  console.error(
    `Refusing to run: TEST_DB_NAME "${TEST_DB}" does not end in "_test".`,
  );
  process.exit(1);
}

const jestBin = path.join('node_modules', 'jest', 'bin', 'jest.js');
if (!existsSync(jestBin)) {
  console.error(`Jest not found at ${jestBin}. Run npm install first.`);
  process.exit(1);
}

const child = spawn(
  process.execPath,
  ['--experimental-vm-modules', jestBin, ...process.argv.slice(2)],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      DB_NAME: TEST_DB,
      // Keep the guard's own override variable unset so DB_NAME wins.
      TEST_DB_NAME: TEST_DB,
    },
  },
);

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
