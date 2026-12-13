import { jest } from '@jest/globals';
import axios from 'axios';
import {
  OwmForecastAdapter,
  WeatherApiForecastAdapter,
  ForecastProviderRegistry,
  ProviderError,
} from '../../src/routeguard/services/forecastProvider.js';

describe('Authoritative ForecastProvider & Adapter Tests (Blueprint §10.1 - §10.2)', () => {
  let getSpy: any;

  beforeEach(() => {
    process.env.OPENWEATHERMAP_API_KEY = 'test-owm-key';
    process.env.WEATHERAPI_KEY = 'test-wapi-key';
    jest.clearAllMocks();
    getSpy = jest.spyOn(axios, 'get');
  });

  afterEach(() => {
    getSpy.mockRestore();
  });

  test('OwmForecastAdapter correctly normalises valid 3h forecast and applies absent-rain rule', async () => {
    const adapter = new OwmForecastAdapter();
    const mockOwmData = {
      list: [
        {
          dt: 1700000000,
          main: { temp: 24.6, pressure: 1012 },
          wind: { speed: 6.2, gust: 9.8 },
          visibility: 10000,
          weather: [{ main: 'Clear', description: 'clear sky', icon: '01d' }],
          pop: 0.1,
          // rain omitted: absent-rain rule applies -> 0.0 mm/h
        },
        {
          dt: 1700010800,
          main: { temp: 22.0, pressure: 1008 },
          wind: { speed: 8.5 },
          visibility: 5000,
          weather: [{ main: 'Rain', description: 'moderate rain', icon: '10d' }],
          rain: { '3h': 9.6 }, // 9.6 mm in 3h -> 3.2 mm/h
          pop: 0.85,
        },
      ],
    };

    getSpy.mockResolvedValueOnce({ data: mockOwmData });

    const series = await adapter.fetchSeries({ lat: 12.97, lon: 77.59 });
    expect(series.providerId).toBe('openweathermap');
    expect(series.steps).toHaveLength(2);

    // Step 0: absent rain -> 0.0 mm/h
    expect(series.steps[0].values.rainMmPerH).toBe(0.0);
    expect(series.steps[0].values.tempC).toBe(24.6);
    expect(series.steps[0].values.windMs).toBe(6.2);
    expect(series.steps[0].values.gustMs).toBe(9.8);
    expect(series.steps[0].values.visibilityM).toBe(10000);
    expect(series.steps[0].values.pressureHpa).toBe(1012);

    // Step 1: 9.6 / 3.0 = 3.2 mm/h
    expect(series.steps[1].values.rainMmPerH).toBe(3.2);
    expect(series.steps[1].values.visibilityM).toBe(5000);
  });

  test('OwmForecastAdapter strictly rejects corrupt/negative precipitation (never coerces to zero)', async () => {
    const adapter = new OwmForecastAdapter();
    const mockCorruptData = {
      list: [
        {
          dt: 1700000000,
          main: { temp: 25.0, pressure: 1010 },
          wind: { speed: 5.0 },
          visibility: 10000,
          rain: { '3h': -5.0 }, // Corrupt negative rain
        },
      ],
    };

    getSpy.mockResolvedValueOnce({ data: mockCorruptData });

    await expect(adapter.fetchSeries({ lat: 12.97, lon: 77.59 })).rejects.toThrow(ProviderError);
  });

  test('WeatherApiForecastAdapter normalises units: wind_kph to m/s, vis_km to m, and precip_mm', async () => {
    const adapter = new WeatherApiForecastAdapter();
    const mockWapiData = {
      forecast: {
        forecastday: [
          {
            hour: [
              {
                time_epoch: 1700000000,
                temp_c: 26.4,
                wind_kph: 36.0, // 36 / 3.6 = 10.0 m/s
                gust_kph: 54.0, // 54 / 3.6 = 15.0 m/s
                vis_km: 8.0,    // 8.0 * 1000 = 8000 m
                precip_mm: 4.5, // 4.5 mm/h
                pressure_mb: 1014.0,
                chance_of_rain: 60,
                condition: { text: 'Patchy rain', icon: '10d.png' },
              },
            ],
          },
        ],
      },
    };

    getSpy.mockResolvedValueOnce({ data: mockWapiData });

    const series = await adapter.fetchSeries({ lat: 13.0, lon: 77.5 });
    expect(series.providerId).toBe('weatherapi');
    expect(series.steps).toHaveLength(1);

    const step = series.steps[0].values;
    expect(step.tempC).toBe(26.4);
    expect(step.windMs).toBe(10.0);
    expect(step.gustMs).toBe(15.0);
    expect(step.visibilityM).toBe(8000);
    expect(step.rainMmPerH).toBe(4.5);
    expect(step.pressureHpa).toBe(1014.0);
    expect(step.rainProbability).toBe(0.6);
  });

  test('ForecastProviderRegistry triggers fallback to WeatherAPI on OWM mandatory factor failure', async () => {
    const registry = new ForecastProviderRegistry();

    // 1st call (OWM): fails due to missing mandatory visibility
    const badOwm = {
      list: [
        {
          dt: 1700000000,
          main: { temp: 25.0, pressure: 1010 },
          wind: { speed: 5.0 },
          // visibility missing!
        },
      ],
    };

    // 2nd call (WeatherAPI fallback): succeeds
    const goodWapi = {
      forecast: {
        forecastday: [
          {
            hour: [
              {
                time_epoch: 1700000000,
                temp_c: 25.0,
                wind_kph: 18.0,
                vis_km: 10.0,
                precip_mm: 0.0,
                pressure_mb: 1010.0,
              },
            ],
          },
        ],
      },
    };

    getSpy
      .mockResolvedValueOnce({ data: badOwm })
      .mockResolvedValueOnce({ data: goodWapi });

    const { series } = await registry.fetchWithFallback(
      { lat: 12.9, lon: 77.5 },
      new Date(Date.now() + 3600000).toISOString()
    );

    expect(series.providerId).toBe('weatherapi');
    expect(series.steps[0].values.tempC).toBe(25.0);
    expect(getSpy).toHaveBeenCalledTimes(2);
  });
});
