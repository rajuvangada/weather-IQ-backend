import {
  normalizeOWMCurrent,
  normalizeOWM3hForecast,
  normalizeOWMOneCallHourly,
  normalizeWeatherAPIHourly,
  normalizeDailyPrecipitation,
} from '../../src/routeguard/services/weatherNormalizer.js';

describe('Weather Normalization Tests', () => {
  describe('OpenWeatherMap Current Observation', () => {
    it('Normalises rain 1h accumulation into mm/h', () => {
      const data = {
        main: { temp: 24.5, pressure: 1012 },
        wind: { speed: 5.5 },
        visibility: 9000,
        rain: { '1h': 4.8 },
      };
      const res = normalizeOWMCurrent(data);
      expect(res.status).toBe('available');
      expect(res.precipitationRateMmH).toBe(4.8);
      expect(res.airTemperature2mC).toBe(24.5);
      expect(res.windSpeedMS).toBe(5.5);
      expect(res.visibilityMeters).toBe(9000);
      expect(res.pressureHpa).toBe(1012);
    });

    it('Treats missing rain object as 0.0 mm/h (standard convention)', () => {
      const data = {
        main: { temp: 20.0, pressure: 1015 },
        wind: { speed: 3.0 },
      };
      const res = normalizeOWMCurrent(data);
      expect(res.status).toBe('available');
      expect(res.precipitationRateMmH).toBe(0.0);
    });

    it('Rejects negative rain as invalid and marks unavailable', () => {
      const data = {
        main: { temp: 20.0 },
        wind: { speed: 3.0 },
        rain: { '1h': -2.5 },
      };
      const res = normalizeOWMCurrent(data);
      expect(res.status).toBe('unavailable');
      expect(res.precipitationRateMmH).toBeNull();
    });
  });

  describe('OpenWeatherMap 3-Hour Forecast', () => {
    it('Divides rain 3h accumulation by 3.0 to obtain average hourly rate', () => {
      const item = {
        main: { temp: 18.0, pressure: 1008 },
        wind: { speed: 6.2 },
        visibility: 8500,
        rain: { '3h': 9.6 },
      };
      const res = normalizeOWM3hForecast(item);
      expect(res.status).toBe('available');
      expect(res.precipitationRateMmH).toBe(3.2); // 9.6 / 3.0
      expect(res.airTemperature2mC).toBe(18.0);
    });

    it('Treats missing rain in 3h block as 0.0 mm/h', () => {
      const item = {
        main: { temp: 18.0 },
        wind: { speed: 6.2 },
      };
      const res = normalizeOWM3hForecast(item);
      expect(res.status).toBe('available');
      expect(res.precipitationRateMmH).toBe(0.0);
    });
  });

  describe('OpenWeatherMap One Call Hourly', () => {
    it('Extracts rain 1h directly as mm/h', () => {
      const item = {
        temp: 26.0,
        wind_speed: 4.0,
        rain: { '1h': 2.4 },
      };
      const res = normalizeOWMOneCallHourly(item);
      expect(res.status).toBe('available');
      expect(res.precipitationRateMmH).toBe(2.4);
    });
  });

  describe('WeatherAPI Hourly Forecast', () => {
    it('Normalises precip_mm directly as mm/h and converts wind_kph to m/s', () => {
      const hour = {
        temp_c: 21.0,
        precip_mm: 3.5,
        wind_kph: 18.0, // 18 / 3.6 = 5.0 m/s
        vis_km: 10.0,   // 10000 m
        pressure_mb: 1010,
      };
      const res = normalizeWeatherAPIHourly(hour);
      expect(res.status).toBe('available');
      expect(res.precipitationRateMmH).toBe(3.5);
      expect(res.windSpeedMS).toBe(5.0);
      expect(res.visibilityMeters).toBe(10000);
      expect(res.airTemperature2mC).toBe(21.0);
    });

    it('Falls back to precip_in * 25.4 when precip_mm is missing', () => {
      const hour = {
        temp_c: 21.0,
        precip_in: 0.5, // 0.5 * 25.4 = 12.7 mm
        wind_kph: 14.4, // 4 m/s
      };
      const res = normalizeWeatherAPIHourly(hour);
      expect(res.status).toBe('available');
      expect(res.precipitationRateMmH).toBe(12.7);
    });
  });

  describe('Daily Precipitation Conversion Refusal', () => {
    it('Refuses to divide daily accumulation by 24 and marks rate unavailable', () => {
      const daily = {
        totalprecip_mm: 24.0,
      };
      const res = normalizeDailyPrecipitation(daily);
      expect(res.status).toBe('unavailable');
      expect(res.precipitationRateMmH).toBeNull();
      expect(res.unavailableReason).toBe('DAILY_ACCUMULATION_CANNOT_BE_CONVERTED_TO_HOURLY_RATE');
    });
  });
});
