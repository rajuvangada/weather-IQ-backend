/**
 * Jest Setup File
 */

// Set test environment variables
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-key';
process.env.JWT_EXPIRES_IN = '1h';

// Increase timeout for API tests
jest.setTimeout(30000);

// Clean up after all tests
afterAll(async () => {
    // Add any cleanup logic here
});
