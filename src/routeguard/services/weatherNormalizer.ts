/**
 * Provider-Specific Weather and Precipitation Normalization
 * Blueprint §7 & Phase 1 requirements
 */

export interface NormalizedWeather {
  precipitationRateMmH: number | null;
  airTemperature2mC: number | null;
  windSpeedMS: number | null;
  visibilityMeters: number | null;
  pressureHpa: number | null;
  status: 'available' | 'unavailable';
  unavailableReason?: string;
}

function isValidFinite(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && !Number.isNaN(val);
}

/**
 * Normalises OpenWeatherMap current weather observation (/data/2.5/weather).
 * rain['1h'] represents millimetres accumulated over 1 hour.
 * Missing rain object represents 0.0 mm/h per meteorological convention.
 */
export function normalizeOWMCurrent(data: any): NormalizedWeather {
  if (!data || typeof data !== 'object') {
    return {
      precipitationRateMmH: null,
      airTemperature2mC: null,
      windSpeedMS: null,
      visibilityMeters: null,
      pressureHpa: null,
      status: 'unavailable',
      unavailableReason: 'MALFORMED_OWM_PAYLOAD',
    };
  }

  // Precipitation: rain['1h']
  let precipitationRateMmH: number | null = 0.0;
  if (data.rain && typeof data.rain === 'object') {
    const raw1h = data.rain['1h'];
    if (raw1h !== undefined && raw1h !== null) {
      if (isValidFinite(raw1h) && raw1h >= 0) {
        precipitationRateMmH = raw1h;
      } else {
        precipitationRateMmH = null; // invalid
      }
    }
  }

  // Temperature (air temperature at 2m)
  const airTemperature2mC = isValidFinite(data.main?.temp) ? data.main.temp : null;

  // Wind speed (m/s)
  const windSpeedMS = isValidFinite(data.wind?.speed) && data.wind.speed >= 0 ? data.wind.speed : null;

  // Visibility (meters)
  const visibilityMeters = isValidFinite(data.visibility) && data.visibility >= 0 ? data.visibility : null;

  // Pressure (hPa)
  const pressureHpa = isValidFinite(data.main?.pressure) ? data.main.pressure : null;

  const isMandatoryAvailable = precipitationRateMmH !== null && windSpeedMS !== null;

  return {
    precipitationRateMmH,
    airTemperature2mC,
    windSpeedMS,
    visibilityMeters,
    pressureHpa,
    status: isMandatoryAvailable ? 'available' : 'unavailable',
    unavailableReason: isMandatoryAvailable ? undefined : 'MANDATORY_WEATHER_FACTOR_MISSING',
  };
}

/**
 * Normalises OpenWeatherMap 3-hour forecast (/data/2.5/forecast).
 * item.rain['3h'] represents millimetres accumulated over 3 hours.
 * Precipitation rate = item.rain['3h'] / 3.0 (mm/h).
 * Missing rain object represents 0.0 mm/h.
 */
export function normalizeOWM3hForecast(item: any): NormalizedWeather {
  if (!item || typeof item !== 'object') {
    return {
      precipitationRateMmH: null,
      airTemperature2mC: null,
      windSpeedMS: null,
      visibilityMeters: null,
      pressureHpa: null,
      status: 'unavailable',
      unavailableReason: 'MALFORMED_OWM_FORECAST_ITEM',
    };
  }

  let precipitationRateMmH: number | null = 0.0;
  if (item.rain && typeof item.rain === 'object') {
    const raw3h = item.rain['3h'];
    if (raw3h !== undefined && raw3h !== null) {
      if (isValidFinite(raw3h) && raw3h >= 0) {
        precipitationRateMmH = Math.round((raw3h / 3.0) * 1000) / 1000;
      } else {
        precipitationRateMmH = null; // invalid
      }
    }
  }

  const airTemperature2mC = isValidFinite(item.main?.temp) ? item.main.temp : null;
  const windSpeedMS = isValidFinite(item.wind?.speed) && item.wind.speed >= 0 ? item.wind.speed : null;
  const visibilityMeters = isValidFinite(item.visibility) && item.visibility >= 0 ? item.visibility : null;
  const pressureHpa = isValidFinite(item.main?.pressure) ? item.main.pressure : null;

  const isMandatoryAvailable = precipitationRateMmH !== null && windSpeedMS !== null;

  return {
    precipitationRateMmH,
    airTemperature2mC,
    windSpeedMS,
    visibilityMeters,
    pressureHpa,
    status: isMandatoryAvailable ? 'available' : 'unavailable',
    unavailableReason: isMandatoryAvailable ? undefined : 'MANDATORY_WEATHER_FACTOR_MISSING',
  };
}

/**
 * Normalises OpenWeatherMap One Call 3.0 hourly forecast item (/data/3.0/onecall).
 * hourly[i].rain['1h'] represents millimetres accumulated over 1 hour.
 */
export function normalizeOWMOneCallHourly(item: any): NormalizedWeather {
  if (!item || typeof item !== 'object') {
    return {
      precipitationRateMmH: null,
      airTemperature2mC: null,
      windSpeedMS: null,
      visibilityMeters: null,
      pressureHpa: null,
      status: 'unavailable',
      unavailableReason: 'MALFORMED_ONECALL_ITEM',
    };
  }

  let precipitationRateMmH: number | null = 0.0;
  if (item.rain && typeof item.rain === 'object') {
    const raw1h = item.rain['1h'];
    if (raw1h !== undefined && raw1h !== null) {
      if (isValidFinite(raw1h) && raw1h >= 0) {
        precipitationRateMmH = raw1h;
      } else {
        precipitationRateMmH = null;
      }
    }
  }

  const airTemperature2mC = isValidFinite(item.temp) ? item.temp : null;
  const windSpeedMS = isValidFinite(item.wind_speed) && item.wind_speed >= 0 ? item.wind_speed : null;
  const visibilityMeters = isValidFinite(item.visibility) && item.visibility >= 0 ? item.visibility : null;
  const pressureHpa = isValidFinite(item.pressure) ? item.pressure : null;

  const isMandatoryAvailable = precipitationRateMmH !== null && windSpeedMS !== null;

  return {
    precipitationRateMmH,
    airTemperature2mC,
    windSpeedMS,
    visibilityMeters,
    pressureHpa,
    status: isMandatoryAvailable ? 'available' : 'unavailable',
    unavailableReason: isMandatoryAvailable ? undefined : 'MANDATORY_WEATHER_FACTOR_MISSING',
  };
}

/**
 * Normalises WeatherAPI hourly forecast item (/v1/forecast.json).
 * precip_mm represents millimetres accumulated over that 1-hour interval.
 * Fallback to precip_in * 25.4 when precip_mm is absent but precip_in is provided.
 */
export function normalizeWeatherAPIHourly(hourItem: any): NormalizedWeather {
  if (!hourItem || typeof hourItem !== 'object') {
    return {
      precipitationRateMmH: null,
      airTemperature2mC: null,
      windSpeedMS: null,
      visibilityMeters: null,
      pressureHpa: null,
      status: 'unavailable',
      unavailableReason: 'MALFORMED_WEATHERAPI_HOUR_ITEM',
    };
  }

  let precipitationRateMmH: number | null = null;
  if (isValidFinite(hourItem.precip_mm)) {
    if (hourItem.precip_mm >= 0) {
      precipitationRateMmH = hourItem.precip_mm;
    }
  } else if (isValidFinite(hourItem.precip_in)) {
    if (hourItem.precip_in >= 0) {
      precipitationRateMmH = Math.round(hourItem.precip_in * 25.4 * 100) / 100;
    }
  }

  const airTemperature2mC = isValidFinite(hourItem.temp_c) ? hourItem.temp_c : null;
  // Convert wind_kph to m/s (1 kph = 1/3.6 m/s)
  const windSpeedMS = isValidFinite(hourItem.wind_kph) && hourItem.wind_kph >= 0
    ? Math.round((hourItem.wind_kph / 3.6) * 100) / 100
    : null;
  // Convert vis_km to meters (1 km = 1000 m)
  const visibilityMeters = isValidFinite(hourItem.vis_km) && hourItem.vis_km >= 0
    ? Math.round(hourItem.vis_km * 1000)
    : null;
  const pressureHpa = isValidFinite(hourItem.pressure_mb) ? hourItem.pressure_mb : null;

  const isMandatoryAvailable = precipitationRateMmH !== null && windSpeedMS !== null;

  return {
    precipitationRateMmH,
    airTemperature2mC,
    windSpeedMS,
    visibilityMeters,
    pressureHpa,
    status: isMandatoryAvailable ? 'available' : 'unavailable',
    unavailableReason: isMandatoryAvailable ? undefined : 'MANDATORY_WEATHER_FACTOR_MISSING',
  };
}

/**
 * Strict rule: Daily accumulation CANNOT be converted into an hourly rainfall rate by dividing by 24.
 * Returns unavailable for precipitationRateMmH.
 */
export function normalizeDailyPrecipitation(_dailyData: any): NormalizedWeather {
  return {
    precipitationRateMmH: null,
    airTemperature2mC: null,
    windSpeedMS: null,
    visibilityMeters: null,
    pressureHpa: null,
    status: 'unavailable',
    unavailableReason: 'DAILY_ACCUMULATION_CANNOT_BE_CONVERTED_TO_HOURLY_RATE',
  };
}
