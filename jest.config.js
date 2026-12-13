/** @type {import('jest').Config} */
export default {
    preset: 'ts-jest/presets/default-esm',
    testEnvironment: 'node',
    roots: ['<rootDir>/tests'],
    testMatch: ['**/*.test.ts'],
    moduleFileExtensions: ['ts', 'js', 'json'],
    extensionsToTreatAsEsm: ['.ts'],
    moduleNameMapper: {
        '^@weatheriq/shared$': '<rootDir>/../shared/src/index.ts',
        '^(\\.{1,2}/.*)\\.js$': '$1',
    },
    transform: {
        '^.+\\.tsx?$': [
            'ts-jest',
            {
                useESM: true,
                isolatedModules: true,
            },
        ],
    },
    collectCoverageFrom: [
        'src/**/*.ts',
        '!src/**/*.d.ts',
    ],
    coverageDirectory: 'coverage',
    verbose: true,
    testTimeout: 30000,
    // globalSetup runs before any test module is imported, so it can point
    // DB_NAME at the isolated test database and abort the run if the
    // resolved name is not a *_test database.
    globalSetup: '<rootDir>/tests/globalSetup.ts',
    setupFilesAfterEnv: ['<rootDir>/tests/setup.ts'],
};
