import Redis from 'ioredis';
import dotenv from 'dotenv';

dotenv.config();

let redisClient: Redis;

const redisUrl = process.env.REDIS_URL;

if (redisUrl) {
    redisClient = new Redis(redisUrl, {
        maxRetriesPerRequest: 3,
        lazyConnect: true,
        tls: redisUrl.startsWith('rediss://') ? { rejectUnauthorized: false } : undefined,
        retryStrategy(times: number) {
            if (times > 3) {
                return null;
            }
            return Math.min(times * 50, 2000);
        },
    });
} else {
    const isTls = process.env.REDIS_TLS === 'true' ||
        (process.env.REDIS_HOST && (process.env.REDIS_HOST.includes('upstash.io') || process.env.REDIS_HOST.includes('redis.cache.windows.net')));

    const redisConfig = {
        host: process.env.REDIS_HOST || 'localhost',
        port: parseInt(process.env.REDIS_PORT || '6379'),
        username: process.env.REDIS_USERNAME || undefined,
        password: process.env.REDIS_PASSWORD || undefined,
        tls: isTls ? { rejectUnauthorized: false } : undefined,
        maxRetriesPerRequest: 3,
        lazyConnect: true,
        retryStrategy(times: number) {
            if (times > 3) {
                return null;
            }
            return Math.min(times * 50, 2000);
        },
    };

    redisClient = new Redis(redisConfig);
}

export const redis = redisClient;

redis.on('connect', () => {
    console.log('✅ Redis connected successfully');
});

redis.on('error', (err: any) => {
    console.error('❌ Redis connection error:', err?.message || err?.code || err);
});

// Cache utility functions
export const cache = {
    async get<T>(key: string): Promise<T | null> {
        try {
            const data = await redis.get(key);
            return data ? JSON.parse(data) as T : null;
        } catch (error) {
            console.error('Cache get error:', error);
            return null;
        }
    },

    async set(key: string, value: unknown, ttlSeconds: number = 300): Promise<void> {
        try {
            await redis.setex(key, ttlSeconds, JSON.stringify(value));
        } catch (error) {
            console.error('Cache set error:', error);
        }
    },

    async del(key: string): Promise<void> {
        try {
            await redis.del(key);
        } catch (error) {
            console.error('Cache delete error:', error);
        }
    },

    async ttl(key: string): Promise<number> {
        try {
            return await redis.ttl(key);
        } catch (error) {
            console.error('Cache ttl error:', error);
            return -1;
        }
    },

    async setIfNotExists(key: string, value: string, ttlSeconds: number = 30): Promise<boolean> {
        try {
            const res = await redis.set(key, value, 'EX', ttlSeconds, 'NX');
            return res === 'OK';
        } catch (error) {
            console.error('Cache setIfNotExists error:', error);
            return true; // Allow DB uniqueness constraint to remain authoritative if Redis is unavailable
        }
    },

    async flush(): Promise<void> {
        try {
            await redis.flushdb();
        } catch (error) {
            console.error('Cache flush error:', error);
        }
    },
};

export default redis;
