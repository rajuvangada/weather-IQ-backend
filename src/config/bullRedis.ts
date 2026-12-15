import Redis, { type RedisOptions } from 'ioredis';
import type Bull from 'bull';

/**
 * Shared Bull v4 Redis connection factory compatible with managed/TLS Redis
 * providers such as Upstash. Setting `maxRetriesPerRequest: null` and
 * `enableReadyCheck: false` prevents blocking bclient/subscriber connections from
 * failing with "Reached the max retries per request limit (which is 20)".
 */
export function createBullRedisOptions(
  defaultJobOptions?: Bull.JobOptions
): Bull.QueueOptions {
  const redisUrl = process.env.REDIS_URL;
  const host = process.env.REDIS_HOST || 'localhost';
  const port = parseInt(process.env.REDIS_PORT || '6379', 10);
  const username = process.env.REDIS_USERNAME || undefined;
  const password = process.env.REDIS_PASSWORD || undefined;
  const isTls =
    (redisUrl && redisUrl.startsWith('rediss://')) ||
    process.env.REDIS_TLS === 'true' ||
    host.includes('upstash.io') ||
    host.includes('redis.cache.windows.net');

  const commonOpts: RedisOptions = {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    tls: isTls ? { rejectUnauthorized: false } : undefined,
    retryStrategy(times: number) {
      return Math.min(times * 250, 5000);
    },
  };

  return {
    createClient: (_type: 'client' | 'subscriber' | 'bclient') => {
      const client = redisUrl
        ? new Redis(redisUrl, commonOpts)
        : new Redis({
            host,
            port,
            username,
            password,
            ...commonOpts,
          });
      client.on('error', () => {
        // Reconnect cleanly; transient drops are handled by retryStrategy.
      });
      return client as any;
    },
    ...(defaultJobOptions ? { defaultJobOptions } : {}),
  };
}
