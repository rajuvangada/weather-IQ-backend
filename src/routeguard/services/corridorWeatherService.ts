import { cache } from '../../config/redis.js';
import {
  WRRI_V2_PARAMETERS,
  Checkpoint,
  AvailableCheckpointWeather,
  UnavailableCheckpointWeather,
  CacheStatus,
} from '@weatheriq/shared';
import { RouteCheckpoint } from './types.js';
import {
  forecastRegistry,
  ForecastSeries,
  ForecastStep,
  ProviderError,
} from './forecastProvider.js';
import { computeWRRIv2, WRRIv2Result } from './wrriEngine.js';

export interface SelectedWeatherAtEta {
  status: 'available' | 'unavailable';
  weather?: AvailableCheckpointWeather;
  unavailableReason?: string;
  unavailableCode?: UnavailableCheckpointWeather['code'];
  isStale?: boolean;
  cacheStatus?: CacheStatus;
  cacheAgeSeconds?: number;
}

/**
 * Pure function: Selects and interpolates forecast values for an ETA from a ForecastSeries (Blueprint §10.4)
 */
export function selectForecastForEta(
  series: ForecastSeries,
  etaIso: string,
  cacheStatus: CacheStatus = 'live',
  cacheAgeSeconds: number = 0
): SelectedWeatherAtEta {
  const steps = series.steps;
  if (!steps || steps.length === 0) {
    return {
      status: 'unavailable',
      unavailableReason: 'No forecast steps available in series',
      unavailableCode: 'NO_FORECAST_FOR_ETA',
    };
  }

  const etaMs = new Date(etaIso).getTime();
  const firstStepMs = new Date(steps[0].t).getTime();
  const lastStepMs = new Date(steps[steps.length - 1].t).getTime();

  // Step length (ms) estimated from first two steps or default to 3 hours
  const stepMs = steps.length > 1
    ? new Date(steps[1].t).getTime() - firstStepMs
    : 3 * 3600 * 1000;

  // 1. Beyond Horizon: eta after last step + step length
  if (etaMs > lastStepMs + stepMs) {
    return {
      status: 'unavailable',
      unavailableReason: `ETA ${etaIso} exceeds maximum forecast horizon (${new Date(lastStepMs).toISOString()})`,
      unavailableCode: 'BEYOND_HORIZON',
    };
  }

  // 2. Precedes first step: if by <= 1 step length, use first step (nearest)
  if (etaMs < firstStepMs) {
    if (firstStepMs - etaMs <= stepMs) {
      const v = steps[0].values;
      return {
        status: 'available',
        weather: {
          status: 'available',
          source: series.providerId as 'openweathermap' | 'weatherapi',
          kind: 'forecast',
          isStale: cacheStatus === 'stale',
          cacheStatus,
          cacheAgeSeconds,
          fetchedAt: series.fetchedAt,
          validFor: steps[0].t,
          precipitationRateMmH: v.rainMmPerH,
          precipitationProb: v.rainProbability,
          windSpeedMS: v.windMs,
          windGustMS: v.gustMs,
          visibilityMeters: v.visibilityM,
          airTemperature2mC: v.tempC,
          pressureHpa: v.pressureHpa,
          pressureDelta3hHpa: null, // preceding series start -> null
          condition: v.condition,
          description: v.description,
          icon: v.icon,
        },
      };
    } else {
      return {
        status: 'unavailable',
        unavailableReason: 'ETA precedes forecast series start by more than 1 step',
        unavailableCode: 'NO_FORECAST_FOR_ETA',
      };
    }
  }

  // Helper to interpolate continuous pressure at any timestamp
  const getPressureAt = (targetMs: number): number | null => {
    if (targetMs < firstStepMs || targetMs > lastStepMs) return null;
    for (let i = 0; i < steps.length - 1; i++) {
      const t0 = new Date(steps[i].t).getTime();
      const t1 = new Date(steps[i + 1].t).getTime();
      if (targetMs >= t0 && targetMs <= t1) {
        const p0 = steps[i].values.pressureHpa;
        const p1 = steps[i + 1].values.pressureHpa;
        if (p0 === null || p1 === null) return null;
        const alpha = t1 > t0 ? (targetMs - t0) / (t1 - t0) : 0;
        return (1 - alpha) * p0 + alpha * p1;
      }
    }
    return steps[steps.length - 1].values.pressureHpa;
  };

  // 3. ETA lies between steps t_i <= eta <= t_{i+1}
  for (let i = 0; i < steps.length - 1; i++) {
    const t0 = new Date(steps[i].t).getTime();
    const t1 = new Date(steps[i + 1].t).getTime();

    if (etaMs >= t0 && etaMs <= t1) {
      const alpha = t1 > t0 ? (etaMs - t0) / (t1 - t0) : 0;
      const v0 = steps[i].values;
      const v1 = steps[i + 1].values;

      // Continuous fields: linear interpolation
      const tempC = Math.round(((1 - alpha) * v0.tempC + alpha * v1.tempC) * 10) / 10;
      const windMs = Math.round(((1 - alpha) * v0.windMs + alpha * v1.windMs) * 10) / 10;

      let gustMs: number | null = null;
      if (v0.gustMs !== null && v1.gustMs !== null) {
        gustMs = Math.round(((1 - alpha) * v0.gustMs + alpha * v1.gustMs) * 10) / 10;
      } else {
        gustMs = v0.gustMs ?? v1.gustMs ?? null;
      }

      let visibilityM: number | null = null;
      if (v0.visibilityM !== null && v1.visibilityM !== null) {
        visibilityM = Math.min(10000, Math.round((1 - alpha) * v0.visibilityM + alpha * v1.visibilityM));
      } else {
        visibilityM = v0.visibilityM ?? v1.visibilityM ?? null;
      }

      let pressureHpa: number | null = null;
      if (v0.pressureHpa !== null && v1.pressureHpa !== null) {
        pressureHpa = Math.round(((1 - alpha) * v0.pressureHpa + alpha * v1.pressureHpa) * 10) / 10;
      } else {
        pressureHpa = v0.pressureHpa ?? v1.pressureHpa ?? null;
      }

      // Step selection for precipitation fields (contains t)
      const rainMmPerH = v0.rainMmPerH;
      const rainProbability = v0.rainProbability;

      // 3-hour pressure trend: P(t) - P(t - 3h)
      let pressureDelta3hHpa: number | null = null;
      const pCurrent = pressureHpa;
      const pPrev = getPressureAt(etaMs - 3 * 3600 * 1000);
      if (pCurrent !== null && pPrev !== null) {
        pressureDelta3hHpa = Math.round((pCurrent - pPrev) * 10) / 10;
      }

      return {
        status: 'available',
        weather: {
          status: 'available',
          source: series.providerId as 'openweathermap' | 'weatherapi',
          kind: 'forecast',
          isStale: cacheStatus === 'stale',
          cacheStatus,
          cacheAgeSeconds,
          fetchedAt: series.fetchedAt,
          validFor: steps[i].t,
          precipitationRateMmH: rainMmPerH,
          precipitationProb: rainProbability,
          windSpeedMS: windMs,
          windGustMS: gustMs,
          visibilityMeters: visibilityM,
          airTemperature2mC: tempC,
          pressureHpa,
          pressureDelta3hHpa,
          condition: v0.condition,
          description: v0.description,
          icon: v0.icon,
        },
      };
    }
  }

  // Fallback to exact last step if etaMs === lastStepMs
  const lastV = steps[steps.length - 1].values;
  return {
    status: 'available',
    weather: {
      status: 'available',
      source: series.providerId as 'openweathermap' | 'weatherapi',
      kind: 'forecast',
      isStale: cacheStatus === 'stale',
      cacheStatus,
      cacheAgeSeconds,
      fetchedAt: series.fetchedAt,
      validFor: steps[steps.length - 1].t,
      precipitationRateMmH: lastV.rainMmPerH,
      precipitationProb: lastV.rainProbability,
      windSpeedMS: lastV.windMs,
      windGustMS: lastV.gustMs,
      visibilityMeters: lastV.visibilityM,
      airTemperature2mC: lastV.tempC,
      pressureHpa: lastV.pressureHpa,
      pressureDelta3hHpa: null,
      condition: lastV.condition,
      description: lastV.description,
      icon: lastV.icon,
    },
  };
}

export class CorridorWeatherService {
  private inFlightCells = new Map<
    string,
    Promise<{ series: ForecastSeries; cacheStatus: CacheStatus; cacheAgeSeconds: number }>
  >();

  /**
   * Rounds coordinates to 0.1 deg (~11 km) grid cell (Blueprint §10.5)
   */
  getGridCell(lat: number, lon: number): { lat: number; lon: number } {
    const deg = WRRI_V2_PARAMETERS.gridDeg; // 0.1
    return {
      lat: Math.round(lat / deg) * deg,
      lon: Math.round(lon / deg) * deg,
    };
  }

  private getFreshCacheKey(provider: string, cell: { lat: number; lon: number }): string {
    return `weather:fc:${provider}:${cell.lat.toFixed(2)}:${cell.lon.toFixed(2)}`;
  }

  private getStaleCacheKey(provider: string, cell: { lat: number; lon: number }): string {
    return `weather:fc:stale:${provider}:${cell.lat.toFixed(2)}:${cell.lon.toFixed(2)}`;
  }

  /**
   * Retrieves forecast series for a grid cell using 15m fresh TTL and 6h stale window (Blueprint §10.5)
   * Coalesces concurrent requests for the same grid cell across candidate routes.
   */
  async getForecastSeriesForCell(
    cell: { lat: number; lon: number },
    etaIso: string
  ): Promise<{ series: ForecastSeries; cacheStatus: CacheStatus; cacheAgeSeconds: number }> {
    const flightKey = `${cell.lat.toFixed(2)}:${cell.lon.toFixed(2)}`;
    const existingFlight = this.inFlightCells.get(flightKey);
    if (existingFlight) {
      return existingFlight;
    }

    const promise = this.fetchForecastSeriesForCellInternal(cell, etaIso).finally(() => {
      this.inFlightCells.delete(flightKey);
    });
    this.inFlightCells.set(flightKey, promise);
    return promise;
  }

  private async fetchForecastSeriesForCellInternal(
    cell: { lat: number; lon: number },
    etaIso: string
  ): Promise<{ series: ForecastSeries; cacheStatus: CacheStatus; cacheAgeSeconds: number }> {
    // 1. Check fresh cache (15 min TTL)
    for (const provider of ['openweathermap', 'weatherapi']) {
      const freshKey = this.getFreshCacheKey(provider, cell);
      try {
        const cached = await cache.get<{ series: ForecastSeries; timestamp: number }>(freshKey);
        if (cached && cached.series) {
          const age = Math.round((Date.now() - cached.timestamp) / 1000);
          return {
            series: cached.series,
            cacheStatus: age > 60 ? 'cached' : 'live',
            cacheAgeSeconds: age,
          };
        }
      } catch {
        // Cache miss or Redis error
      }
    }

    // 2. Fetch live via forecastRegistry with fallback
    try {
      const { series } = await forecastRegistry.fetchWithFallback(cell, etaIso);
      const now = Date.now();
      const freshKey = this.getFreshCacheKey(series.providerId, cell);
      const staleKey = this.getStaleCacheKey(series.providerId, cell);

      // Save to fresh cache (15 min = 900 s) and stale cache (6 h = 21600 s)
      try {
        await cache.set(freshKey, { series, timestamp: now }, WRRI_V2_PARAMETERS.forecastTtlMinutes * 60);
        await cache.set(staleKey, { series, timestamp: now }, WRRI_V2_PARAMETERS.staleWindowHours * 3600);
      } catch {}

      return {
        series,
        cacheStatus: 'live',
        cacheAgeSeconds: 0,
      };
    } catch (liveErr) {
      // 3. Stale-on-error fallback up to 6 hours
      for (const provider of ['openweathermap', 'weatherapi']) {
        const staleKey = this.getStaleCacheKey(provider, cell);
        try {
          const staleCopy = await cache.get<{ series: ForecastSeries; timestamp: number }>(staleKey);
          if (staleCopy && staleCopy.series) {
            const age = Math.round((Date.now() - staleCopy.timestamp) / 1000);
            if (age <= WRRI_V2_PARAMETERS.staleWindowHours * 3600) {
              return {
                series: staleCopy.series,
                cacheStatus: 'stale',
                cacheAgeSeconds: age,
              };
            }
          }
        } catch {}
      }

      throw liveErr;
    }
  }

  /**
   * Enriches checkpoints with arrival-time weather and WRRI-v2 risk scores
   */
  async enrichCheckpointsWithWeather(
    checkpoints: RouteCheckpoint[],
    departureIso: string
  ): Promise<{
    enrichedCheckpoints: RouteCheckpoint[];
    coverageRatio: number;
    weatherStatus: 'ok' | 'partial' | 'unavailable';
    isStale: boolean;
  }> {
    if (!checkpoints || checkpoints.length === 0) {
      return {
        enrichedCheckpoints: [],
        coverageRatio: 0,
        weatherStatus: 'unavailable',
        isStale: false,
      };
    }

    // 1. Check departure horizon: [now - 15 min .. now + 120 h]
    const depMs = new Date(departureIso).getTime();
    const now = Date.now();
    const maxHorizonMs = 120 * 3600 * 1000;

    if (depMs < now - 15 * 60 * 1000 || depMs > now + maxHorizonMs) {
      // Departure exceeds allowed provider horizon
      const unavailableResult: UnavailableCheckpointWeather = {
        status: 'unavailable',
        reason: 'Departure time is outside the allowable forecast window (now - 15m to now + 120h)',
        code: 'FORECAST_OUT_OF_RANGE',
        retryable: false,
      };

      const enriched: RouteCheckpoint[] = checkpoints.map((cp) => ({
        ...cp,
        weather: unavailableResult,
        risk: {
          score: null,
          tier: 'UNAVAILABLE',
          color: '#94A3B8',
          completeness: 'unavailable',
          coverageRatio: 0,
          missingFactors: ['all'],
          invalidFactors: [],
          reason: 'FORECAST_OUT_OF_RANGE',
          model_version: 'wrri-v2',
        },
      }));

      return {
        enrichedCheckpoints: enriched,
        coverageRatio: 0,
        weatherStatus: 'unavailable',
        isStale: false,
      };
    }

    // 2. Group unique grid cells for batching & deduplication
    const cellMap = new Map<string, { lat: number; lon: number }>();
    for (const cp of checkpoints) {
      const lat = cp.coordinate?.lat ?? cp.lat;
      const lon = cp.coordinate?.lon ?? cp.lon;
      const cell = this.getGridCell(lat, lon);
      const key = `${cell.lat.toFixed(2)}:${cell.lon.toFixed(2)}`;
      if (!cellMap.has(key)) {
        cellMap.set(key, cell);
      }
    }

    // 3. Fetch unique grid cells with bounded concurrency (5)
    const seriesCache = new Map<string, { series: ForecastSeries; cacheStatus: CacheStatus; cacheAgeSeconds: number }>();
    const cellEntries = Array.from(cellMap.entries());
    const concurrency = 5;

    for (let i = 0; i < cellEntries.length; i += concurrency) {
      const chunk = cellEntries.slice(i, i + concurrency);
      await Promise.all(
        chunk.map(async ([key, cell]) => {
          try {
            const data = await this.getForecastSeriesForCell(cell, departureIso);
            seriesCache.set(key, data);
          } catch {
            // Failed cell remains absent from seriesCache
          }
        })
      );
    }

    // 4. Enrich each checkpoint with ETA-aligned weather and WRRI-v2 score
    let anyStale = false;
    let assessedCount = 0;

    const enrichedCheckpoints: RouteCheckpoint[] = checkpoints.map((cp) => {
      const lat = cp.coordinate?.lat ?? cp.lat;
      const lon = cp.coordinate?.lon ?? cp.lon;
      const eta = cp.estimatedArrivalTime || cp.estimatedArrival || departureIso;
      const cell = this.getGridCell(lat, lon);
      const cellKey = `${cell.lat.toFixed(2)}:${cell.lon.toFixed(2)}`;

      const cellData = seriesCache.get(cellKey);
      if (!cellData) {
        const unavailWeather: UnavailableCheckpointWeather = {
          status: 'unavailable',
          reason: 'Failed to retrieve forecast series for coordinate',
          code: 'PROVIDER_FAILED',
          retryable: true,
        };
        const unavailRisk: WRRIv2Result = {
          score: null,
          tier: 'UNAVAILABLE',
          color: '#94A3B8',
          status: 'unavailable',
          completeness: 'unavailable',
          coverageRatio: 0,
          primaryHazard: 'none',
          missingFactors: ['all'],
          invalidFactors: [],
          reason: 'PROVIDER_FAILED',
          model_version: 'wrri-v2',
        };

        return {
          ...cp,
          weather: unavailWeather,
          risk: unavailRisk,
        };
      }

      if (cellData.cacheStatus === 'stale') {
        anyStale = true;
      }

      const selected = selectForecastForEta(
        cellData.series,
        eta,
        cellData.cacheStatus,
        cellData.cacheAgeSeconds
      );

      if (selected.status === 'available' && selected.weather) {
        const riskResult = computeWRRIv2({
          precipitationRateMmH: selected.weather.precipitationRateMmH,
          windSpeedMS: selected.weather.windSpeedMS,
          windGustMS: selected.weather.windGustMS,
          visibilityMeters: selected.weather.visibilityMeters,
          airTemperature2mC: selected.weather.airTemperature2mC,
          pressureDelta3hHpa: selected.weather.pressureDelta3hHpa,
        });

        if (riskResult.status !== 'unavailable' && riskResult.score !== null) {
          assessedCount++;
        }

        return {
          ...cp,
          weather: selected.weather,
          risk: riskResult,
        };
      } else {
        const unavailWeather: UnavailableCheckpointWeather = {
          status: 'unavailable',
          reason: selected.unavailableReason || 'Weather unavailable for arrival time',
          code: selected.unavailableCode || 'NO_FORECAST_FOR_ETA',
          retryable: false,
        };
        const unavailRisk: WRRIv2Result = {
          score: null,
          tier: 'UNAVAILABLE',
          color: '#94A3B8',
          status: 'unavailable',
          completeness: 'unavailable',
          coverageRatio: 0,
          primaryHazard: 'none',
          missingFactors: ['all'],
          invalidFactors: [],
          reason: selected.unavailableReason || 'WEATHER_UNAVAILABLE',
          model_version: 'wrri-v2',
        };

        return {
          ...cp,
          weather: unavailWeather,
          risk: unavailRisk,
        };
      }
    });

    const coverageRatio = checkpoints.length > 0 ? assessedCount / checkpoints.length : 0;
    let weatherStatus: 'ok' | 'partial' | 'unavailable' = 'ok';
    if (coverageRatio < WRRI_V2_PARAMETERS.routeCoverageThreshold) {
      weatherStatus = 'unavailable';
    } else if (coverageRatio < 1.0) {
      weatherStatus = 'partial';
    }

    return {
      enrichedCheckpoints,
      coverageRatio,
      weatherStatus,
      isStale: anyStale,
    };
  }
}

export const corridorWeatherService = new CorridorWeatherService();
