import axios from 'axios';
import { PHYSICAL_BOUNDS } from '@weatheriq/shared';

export interface ForecastStepValues {
  tempC: number;
  rainMmPerH: number;
  rainProbability: number | null;
  windMs: number;
  gustMs: number | null;
  visibilityM: number | null;
  pressureHpa: number | null;
  condition: string;
  description: string;
  icon: string;
}

export interface ForecastStep {
  t: string; // ISO 8601 UTC
  values: ForecastStepValues;
}

export interface ForecastSeries {
  providerId: 'openweathermap' | 'weatherapi' | 'open-meteo';
  fetchedAt: string;
  steps: ForecastStep[];
}

export interface ProviderCapabilities {
  maxHorizonHours: number;
  stepMinutes: number;
  hasVisibility: boolean;
  hasGust: boolean;
  hasPressure: boolean;
  hasPrecipProbability: boolean;
  supportsBatch: boolean;
}

export interface ForecastProvider {
  readonly id: 'openweathermap' | 'weatherapi' | 'open-meteo';
  capabilities(): ProviderCapabilities;
  fetchSeries(cell: { lat: number; lon: number }, signal?: AbortSignal): Promise<ForecastSeries>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly providerId: string,
    public readonly statusCode?: number,
    public readonly isRetryable: boolean = false
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/**
 * OpenWeatherMap 5-day / 3-hour Forecast Adapter (Blueprint §10.1)
 */
export class OwmForecastAdapter implements ForecastProvider {
  readonly id = 'openweathermap' as const;
  private readonly baseUrl = 'https://api.openweathermap.org/data/2.5';

  capabilities(): ProviderCapabilities {
    return {
      maxHorizonHours: 120, // 5 days
      stepMinutes: 180,     // 3 hours
      hasVisibility: true,
      hasGust: true,
      hasPressure: true,
      hasPrecipProbability: true,
      supportsBatch: false,
    };
  }

  async fetchSeries(cell: { lat: number; lon: number }, signal?: AbortSignal): Promise<ForecastSeries> {
    const apiKey = process.env.OPENWEATHERMAP_API_KEY;
    if (!apiKey) {
      throw new ProviderError('OPENWEATHERMAP_API_KEY not configured', this.id, 401, false);
    }

    try {
      const response = await axios.get(`${this.baseUrl}/forecast`, {
        params: {
          lat: cell.lat,
          lon: cell.lon,
          appid: apiKey,
          units: 'metric',
        },
        timeout: 4000,
        signal,
      });

      if (!response.data || !Array.isArray(response.data.list)) {
        throw new ProviderError('Malformed OWM forecast response', this.id, 502, true);
      }

      const fetchedAt = new Date().toISOString();
      const steps: ForecastStep[] = [];
      let skippedMissingVisibility = 0;

      for (const item of response.data.list) {
        const t = new Date(item.dt * 1000).toISOString();

        // 1. Temperature
        const temp = item.main?.temp;
        if (typeof temp !== 'number' || isNaN(temp) || temp < PHYSICAL_BOUNDS.airTempC.min || temp > PHYSICAL_BOUNDS.airTempC.max) {
          throw new ProviderError('Missing or invalid temperature in OWM step', this.id, 502, true);
        }

        // 2. Wind speed
        const wind = item.wind?.speed;
        if (typeof wind !== 'number' || isNaN(wind) || wind < PHYSICAL_BOUNDS.windMS.min || wind > PHYSICAL_BOUNDS.windMS.max) {
          throw new ProviderError('Missing or invalid wind speed in OWM step', this.id, 502, true);
        }

        // 3. Visibility: skip isolated steps where OWM omits visibility rather than invalidating an entire 5-day series;
        // still reject if visibility is physically out of bounds or missing across all steps.
        const vis = item.visibility;
        if (vis === undefined || vis === null) {
          skippedMissingVisibility++;
          continue;
        }
        if (typeof vis !== 'number' || isNaN(vis) || vis < PHYSICAL_BOUNDS.visMeters.min || vis > PHYSICAL_BOUNDS.visMeters.max) {
          throw new ProviderError('Missing or invalid visibility in OWM step', this.id, 502, true);
        }

        // 4. Precipitation rate (Blueprint §10.1 Absent-rain rule)
        let rainRate = 0.0;
        if (item.rain) {
          if (typeof item.rain['3h'] === 'number' && !isNaN(item.rain['3h']) && item.rain['3h'] >= 0) {
            rainRate = item.rain['3h'] / 3.0; // mm/h average
          } else if (typeof item.rain['1h'] === 'number' && !isNaN(item.rain['1h']) && item.rain['1h'] >= 0) {
            rainRate = item.rain['1h'];
          } else {
            throw new ProviderError('Corrupt or negative rain value in OWM step', this.id, 502, true);
          }
        } // absent rain key in OWM correctly implies 0.0 mm/h

        // Optional fields
        const gust = typeof item.wind?.gust === 'number' && !isNaN(item.wind.gust) && item.wind.gust >= 0
          ? item.wind.gust
          : null;

        const pressure = typeof item.main?.pressure === 'number' && !isNaN(item.main.pressure)
          ? item.main.pressure
          : null;

        const pop = typeof item.pop === 'number' && !isNaN(item.pop)
          ? Math.min(1.0, Math.max(0.0, item.pop))
          : null;

        steps.push({
          t,
          values: {
            tempC: Math.round(temp * 10) / 10,
            rainMmPerH: Math.round(rainRate * 100) / 100,
            rainProbability: pop,
            windMs: Math.round(wind * 10) / 10,
            gustMs: gust ? Math.round(gust * 10) / 10 : null,
            visibilityM: Math.min(10000, Math.round(vis)),
            pressureHpa: pressure,
            condition: item.weather?.[0]?.main || 'Clear',
            description: item.weather?.[0]?.description || 'clear',
            icon: item.weather?.[0]?.icon || '01d',
          },
        });
      }

      if (steps.length === 0) {
        throw new ProviderError(
          skippedMissingVisibility > 0
            ? 'Missing or invalid visibility in OWM step'
            : 'No valid forecast steps in OWM response',
          this.id,
          502,
          true
        );
      }

      return {
        providerId: this.id,
        fetchedAt,
        steps,
      };
    } catch (err: any) {
      if (err instanceof ProviderError) throw err;
      const status = err.response?.status;
      const isRetryable = !status || status >= 500 || status === 429;
      throw new ProviderError(err.message || 'OWM request failed', this.id, status, isRetryable);
    }
  }
}

/**
 * WeatherAPI.com Hourly Forecast Adapter (Blueprint §10.1)
 */
export class WeatherApiForecastAdapter implements ForecastProvider {
  readonly id = 'weatherapi' as const;
  private readonly baseUrl = 'https://api.weatherapi.com/v1';

  capabilities(): ProviderCapabilities {
    return {
      maxHorizonHours: 72, // 3 days
      stepMinutes: 60,     // 1 hour
      hasVisibility: true,
      hasGust: true,
      hasPressure: true,
      hasPrecipProbability: true,
      supportsBatch: false,
    };
  }

  async fetchSeries(cell: { lat: number; lon: number }, signal?: AbortSignal): Promise<ForecastSeries> {
    const apiKey = process.env.WEATHERAPI_KEY;
    if (!apiKey) {
      throw new ProviderError('WEATHERAPI_KEY not configured', this.id, 401, false);
    }

    try {
      const response = await axios.get(`${this.baseUrl}/forecast.json`, {
        params: {
          key: apiKey,
          q: `${cell.lat},${cell.lon}`,
          days: 3,
          aqi: 'no',
        },
        timeout: 4000,
        signal,
      });

      const forecastDays = response.data?.forecast?.forecastday;
      if (!Array.isArray(forecastDays) || forecastDays.length === 0) {
        throw new ProviderError('Malformed WeatherAPI forecast response', this.id, 502, true);
      }

      const fetchedAt = new Date().toISOString();
      const steps: ForecastStep[] = [];

      for (const day of forecastDays) {
        if (!Array.isArray(day.hour)) continue;
        for (const h of day.hour) {
          const t = new Date(h.time_epoch * 1000).toISOString();

          // 1. Temperature
          const temp = h.temp_c;
          if (typeof temp !== 'number' || isNaN(temp) || temp < PHYSICAL_BOUNDS.airTempC.min || temp > PHYSICAL_BOUNDS.airTempC.max) {
            throw new ProviderError('Missing or invalid temperature in WeatherAPI step', this.id, 502, true);
          }

          // 2. Wind speed (convert kph to m/s)
          const windKph = h.wind_kph;
          if (typeof windKph !== 'number' || isNaN(windKph) || windKph < 0) {
            throw new ProviderError('Missing or invalid wind speed in WeatherAPI step', this.id, 502, true);
          }
          const wind = windKph / 3.6;

          // 3. Visibility (convert km to meters)
          const visKm = h.vis_km;
          if (typeof visKm !== 'number' || isNaN(visKm) || visKm < 0) {
            throw new ProviderError('Missing or invalid visibility in WeatherAPI step', this.id, 502, true);
          }
          const vis = visKm * 1000;

          // 4. Precipitation rate (precip_mm represents 1h rate)
          let rainRate: number | null = null;
          if (typeof h.precip_mm === 'number' && !isNaN(h.precip_mm) && h.precip_mm >= 0) {
            rainRate = h.precip_mm;
          } else if (typeof h.precip_in === 'number' && !isNaN(h.precip_in) && h.precip_in >= 0) {
            rainRate = h.precip_in * 25.4;
          }

          if (rainRate === null) {
            throw new ProviderError('Missing or invalid precipitation in WeatherAPI step', this.id, 502, true);
          }

          // Optional fields
          const gust = typeof h.gust_kph === 'number' && !isNaN(h.gust_kph) && h.gust_kph >= 0
            ? h.gust_kph / 3.6
            : null;

          const pressure = typeof h.pressure_mb === 'number' && !isNaN(h.pressure_mb)
            ? h.pressure_mb // 1 mb = 1 hPa
            : null;

          const pop = typeof h.chance_of_rain === 'number' && !isNaN(h.chance_of_rain)
            ? Math.min(1.0, Math.max(0.0, h.chance_of_rain / 100))
            : null;

          steps.push({
            t,
            values: {
              tempC: Math.round(temp * 10) / 10,
              rainMmPerH: Math.round(rainRate * 100) / 100,
              rainProbability: pop,
              windMs: Math.round(wind * 10) / 10,
              gustMs: gust ? Math.round(gust * 10) / 10 : null,
              visibilityM: Math.min(10000, Math.round(vis)),
              pressureHpa: pressure,
              condition: h.condition?.text || 'Clear',
              description: (h.condition?.text || 'clear').toLowerCase(),
              icon: h.condition?.icon || '',
            },
          });
        }
      }

      return {
        providerId: this.id,
        fetchedAt,
        steps,
      };
    } catch (err: any) {
      if (err instanceof ProviderError) throw err;
      const status = err.response?.status;
      const isRetryable = !status || status >= 500 || status === 429;
      throw new ProviderError(err.message || 'WeatherAPI request failed', this.id, status, isRetryable);
    }
  }
}

/**
 * Provider Capability Registry and Circuit Breaker (Blueprint §10.2)
 */
export interface ProviderStatusRecord {
  configured: boolean;
  callsCount: number;
  lastSuccess: string | null;
  lastError: string | null;
  circuitOpenUntil: number | null;
}

export class ForecastProviderRegistry {
  private readonly owm = new OwmForecastAdapter();
  private readonly weatherApi = new WeatherApiForecastAdapter();

  private statusMap: Record<'openweathermap' | 'weatherapi', ProviderStatusRecord> = {
    openweathermap: {
      configured: !!process.env.OPENWEATHERMAP_API_KEY,
      callsCount: 0,
      lastSuccess: null,
      lastError: null,
      circuitOpenUntil: null,
    },
    weatherapi: {
      configured: !!process.env.WEATHERAPI_KEY,
      callsCount: 0,
      lastSuccess: null,
      lastError: null,
      circuitOpenUntil: null,
    },
  };

  private consecutiveErrors: Record<string, number> = {
    openweathermap: 0,
    weatherapi: 0,
  };

  private isProviderConfigured(providerId: 'openweathermap' | 'weatherapi'): boolean {
    const configured =
      providerId === 'openweathermap'
        ? !!process.env.OPENWEATHERMAP_API_KEY
        : !!process.env.WEATHERAPI_KEY;
    this.statusMap[providerId].configured = configured;
    return configured;
  }

  getStatus() {
    this.isProviderConfigured('openweathermap');
    this.isProviderConfigured('weatherapi');
    return {
      openweathermap: { ...this.statusMap.openweathermap },
      weatherapi: { ...this.statusMap.weatherapi },
    };
  }

  isCircuitOpen(providerId: 'openweathermap' | 'weatherapi'): boolean {
    const until = this.statusMap[providerId].circuitOpenUntil;
    if (!until) return false;
    if (Date.now() > until) {
      this.statusMap[providerId].circuitOpenUntil = null;
      this.consecutiveErrors[providerId] = 0;
      return false;
    }
    return true;
  }

  recordSuccess(providerId: 'openweathermap' | 'weatherapi') {
    this.statusMap[providerId].callsCount++;
    this.statusMap[providerId].lastSuccess = new Date().toISOString();
    this.consecutiveErrors[providerId] = 0;
  }

  recordFailure(providerId: 'openweathermap' | 'weatherapi', errorMsg: string) {
    this.statusMap[providerId].callsCount++;
    this.statusMap[providerId].lastError = `${new Date().toISOString()}: ${errorMsg}`;
    this.consecutiveErrors[providerId] = (this.consecutiveErrors[providerId] || 0) + 1;

    // Circuit breaker: open for 60s after 5 consecutive failures
    if (this.consecutiveErrors[providerId] >= 5) {
      this.statusMap[providerId].circuitOpenUntil = Date.now() + 60000;
    }
  }

  async fetchWithFallback(
    cell: { lat: number; lon: number },
    requiredEtaIso: string,
    signal?: AbortSignal
  ): Promise<{ series: ForecastSeries; isStale: boolean }> {
    const targetTime = new Date(requiredEtaIso).getTime();
    const now = Date.now();
    const leadHours = (targetTime - now) / (1000 * 60 * 60);

    const providers: ForecastProvider[] = [this.owm, this.weatherApi];
    let lastErr: Error | null = null;

    for (const provider of providers) {
      const pid = provider.id as 'openweathermap' | 'weatherapi';
      if (!this.isProviderConfigured(pid)) continue;
      if (this.isCircuitOpen(pid)) continue;

      // Skip provider if ETA exceeds its max horizon
      if (leadHours > provider.capabilities().maxHorizonHours) continue;

      try {
        const series = await provider.fetchSeries(cell, signal);
        this.recordSuccess(pid);
        return { series, isStale: false };
      } catch (err: any) {
        lastErr = err;
        this.recordFailure(pid, err.message);
        // Continue to fallback provider
      }
    }

    throw lastErr || new ProviderError('All forecast providers failed or out of range', 'none', 502, false);
  }
}

export const forecastRegistry = new ForecastProviderRegistry();
