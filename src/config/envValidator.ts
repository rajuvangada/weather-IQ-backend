/**
 * Environment Variable Validator
 * Validates required environment variables at startup
 */

interface EnvConfig {
    // Database
    DB_HOST: string;
    DB_PORT: string;
    DB_USER: string;
    DB_PASSWORD: string;
    DB_NAME: string;

    // JWT
    JWT_SECRET: string;
    JWT_EXPIRES_IN: string;

    // Server
    PORT: string;
    NODE_ENV: string;
    CLIENT_URL: string;

    // Optional
    REDIS_HOST?: string;
    REDIS_PORT?: string;
    OPENWEATHERMAP_API_KEY?: string;
    ML_SERVICE_URL?: string;

    // Build-time reference scraping (optional; not used by the running app)
    CONTEXT_DEV_API_KEY?: string;
}

const requiredVars = [
    'DB_HOST',
    'DB_PORT',
    'DB_USER',
    'DB_PASSWORD',
    'DB_NAME',
    'JWT_SECRET',
];

const optionalVars = [
    'PORT',
    'NODE_ENV',
    'CLIENT_URL',
    'REDIS_HOST',
    'REDIS_PORT',
    'OPENWEATHERMAP_API_KEY',
    'ML_SERVICE_URL',
    'JWT_EXPIRES_IN',
    'NOMINATIM_CONTACT_EMAIL',
    'OSRM_BASE_URL',
    'CONTEXT_DEV_API_KEY',
];

const KNOWN_WEAK_JWT_SECRETS = new Set([
    'your-secret-key',
    'secret',
    'changeme',
    'default-secret',
]);

/**
 * Resolve and validate the JWT signing secret at runtime.
 * Never falls back to a hardcoded default secret.
 */
export function getJwtSecret(): string {
    const raw = process.env.JWT_SECRET?.trim() || '';
    if (!raw || KNOWN_WEAK_JWT_SECRETS.has(raw)) {
        throw new Error('JWT_SECRET is missing or set to an insecure placeholder value.');
    }
    if (process.env.NODE_ENV === 'production' && raw.length < 32) {
        throw new Error('JWT_SECRET must be at least 32 characters in production.');
    }
    return raw;
}

export function validateEnv(): void {
    const missing: string[] = [];

    for (const varName of requiredVars) {
        const val = process.env[varName];
        if (val === undefined || val.trim() === '') {
            missing.push(varName);
        }
    }

    if (missing.length > 0) {
        console.error('❌ Missing required environment variables:');
        missing.forEach(v => console.error(`   - ${v}`));
        console.error('\nPlease check your .env file or environment configuration.');
        process.exit(1);
    }

    try {
        getJwtSecret();
    } catch (err: any) {
        console.error(`❌ Invalid JWT_SECRET configuration: ${err.message}`);
        process.exit(1);
    }

    // Warn about missing optional vars
    const missingOptional = optionalVars.filter(v => !process.env[v]);
    if (missingOptional.length > 0 && process.env.NODE_ENV !== 'production') {
        console.warn('⚠️  Missing optional environment variables (using defaults):');
        missingOptional.forEach(v => console.warn(`   - ${v}`));
    }

    console.log('✅ Environment variables validated');
}

export function getEnvConfig(): EnvConfig {
    return {
        DB_HOST: process.env.DB_HOST!,
        DB_PORT: process.env.DB_PORT!,
        DB_USER: process.env.DB_USER!,
        DB_PASSWORD: process.env.DB_PASSWORD!,
        DB_NAME: process.env.DB_NAME!,
        JWT_SECRET: process.env.JWT_SECRET!,
        JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '7d',
        PORT: process.env.PORT || '5000',
        NODE_ENV: process.env.NODE_ENV || 'development',
        CLIENT_URL: process.env.CLIENT_URL || 'http://localhost:5173',
        REDIS_HOST: process.env.REDIS_HOST,
        REDIS_PORT: process.env.REDIS_PORT,
        OPENWEATHERMAP_API_KEY: process.env.OPENWEATHERMAP_API_KEY,
        ML_SERVICE_URL: process.env.ML_SERVICE_URL,
    };
}
