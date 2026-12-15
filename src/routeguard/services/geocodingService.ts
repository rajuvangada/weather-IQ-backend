import axios from 'axios';
import crypto from 'crypto';
import { NOMINATIM_LIMITS, GeocodeResult } from '@weatheriq/shared';
import { redis, cache } from '../../config/redis.js';
import { RoutingError } from './osrmService.js';

export class GeocodingService {
  private inMemoryLastRequestMs = 0;
  private readonly minIntervalMs = NOMINATIM_LIMITS.MIN_INTERVAL_MS; // 1000 ms

  private getUserAgent(): string {
    const contactEmail = process.env.NOMINATIM_CONTACT_EMAIL || 'support@weatheriq.org';
    return `RouteGuard-WeatherIQ/1.0 (${contactEmail})`;
  }

  /**
   * Acquire rate limit slot across multiple instances via Redis,
   * falling back to in-memory mutex when Redis is disconnected.
   */
  private async acquireRateLimitSlot(): Promise<void> {
    const lockKey = 'ratelimit:nominatim:lock';

    if (redis && redis.status === 'ready') {
      let acquired = false;
      const startWait = Date.now();

      while (!acquired && Date.now() - startWait < 10000) {
        // Attempt to set distributed lock with 1000 ms expiration
        const result = await redis.set(lockKey, '1', 'PX', this.minIntervalMs, 'NX');
        if (result === 'OK') {
          acquired = true;
          return;
        }
        // Wait 100ms before retrying slot acquisition
        await new Promise((res) => setTimeout(res, 100));
      }
    }

    // Process-level fallback (limitation: single-node only when Redis is offline)
    const now = Date.now();
    const elapsed = now - this.inMemoryLastRequestMs;
    if (elapsed < this.minIntervalMs) {
      await new Promise((res) => setTimeout(res, this.minIntervalMs - elapsed));
    }
    this.inMemoryLastRequestMs = Date.now();
  }

  /**
   * Forward geocoding with 24h caching and strict rate limit enforcement.
   */
  async searchPlace(query: string): Promise<GeocodeResult[]> {
    if (!query || !query.trim()) {
      return [];
    }

    const trimmedQuery = query.trim().toLowerCase();
    const queryHash = crypto.createHash('sha256').update(trimmedQuery).digest('hex');
    const cacheKey = `geo:nominatim:${queryHash}`;

    // 1. Check cache first
    try {
      const cached = await cache.get<GeocodeResult[]>(cacheKey);
      if (cached && Array.isArray(cached)) {
        return cached;
      }
    } catch (e) {
      // cache miss or read error, proceed to fetch
    }

    // 2. Enforce global rate limit (1 req/sec)
    await this.acquireRateLimitSlot();

    // 3. Dispatch to Nominatim
    try {
      const response = await axios.get('https://nominatim.openstreetmap.org/search', {
        params: {
          q: query,
          format: 'json',
          limit: 5,
          addressdetails: 1,
        },
        headers: {
          'User-Agent': this.getUserAgent(),
          Accept: 'application/json',
        },
        timeout: 5000,
      });

      const results: GeocodeResult[] = (response.data || []).map((item: any) => ({
        placeId: item.place_id,
        name: item.name || (item.display_name ? item.display_name.split(',')[0] : 'Unknown'),
        displayName: item.display_name,
        lat: parseFloat(item.lat),
        lon: parseFloat(item.lon),
        type: item.type,
        importance: item.importance,
      }));

      // 4. Cache valid results for 24 hours (86,400s)
      try {
        await cache.set(cacheKey, results, NOMINATIM_LIMITS.CACHE_TTL_SECONDS);
      } catch (e) {
        // Cache write failure non-blocking
      }

      return results;
    } catch (error: any) {
      console.error('Nominatim geocoding error:', error.message);
      const isTimeout =
        axios.isCancel(error) ||
        error?.code === 'ECONNABORTED' ||
        error?.code === 'ETIMEDOUT' ||
        String(error?.message || '').toLowerCase().includes('timeout');
      if (isTimeout) {
        throw new RoutingError(
          'GEOCODING_TIMEOUT',
          'Location search timed out while waiting for geocoding provider. Please retry.',
          504,
          true
        );
      }
      const status = error?.response?.status;
      if (status === 429) {
        throw new RoutingError(
          'GEOCODING_RATE_LIMITED',
          'Geocoding provider rate limit reached. Please wait a moment and retry.',
          429,
          true
        );
      }
      throw new RoutingError(
        'GEOCODING_PROVIDER_ERROR',
        'Location search service is temporarily unavailable.',
        502,
        true
      );
    }
  }
}

export const geocodingService = new GeocodingService();
