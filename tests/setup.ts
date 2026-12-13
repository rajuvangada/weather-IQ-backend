import { jest, afterAll } from '@jest/globals';

/**
 * Jest Setup File
 */

// Set test environment variables
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-key';
process.env.JWT_EXPIRES_IN = '1h';

/**
 * Second line of defence. globalSetup already forced DB_NAME and aborted the
 * run if it was not a *_test database, but this asserts the invariant again
 * inside the test process itself, so a future config change that drops
 * globalSetup cannot silently reintroduce production access.
 */
const dbName = process.env.DB_NAME || '';
if (!dbName.endsWith('_test')) {
  throw new Error(
    `Refusing to run: resolved DB_NAME is "${dbName || '(empty)'}", which is not a *_test database. ` +
      'Tests must never touch production. Set TEST_DB_NAME=weatheriq_test.',
  );
}

// Increase timeout for API tests
jest.setTimeout(30000);

// Clean up after all tests
afterAll(async () => {
    // Add any cleanup logic here
});
