import Redis from 'ioredis';
import dotenv from 'dotenv';

dotenv.config();

const redisConfig = {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6379'),
    password: process.env.REDIS_PASSWORD || undefined,
    maxRetriesPerRequest: 3,
    retryDelayOnFailover: 100,
    lazyConnect: true,
    retryStrategy(times: number) {
        if (times > 3) {
            return null; // Stop retrying after 3 attempts
        }
        return Math.min(times * 50, 2000);
    },
};

export const redis = new Redis(redisConfig);

redis.on('connect', () => {
    console.log('✅ Redis connected successfully');
});

redis.on('error', (err: Error) => {
    console.error('❌ Redis connection error:', err.message);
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

    async flush(): Promise<void> {
        try {
            await redis.flushdb();
        } catch (error) {
            console.error('Cache flush error:', error);
        }
    },
};

export default redis;
