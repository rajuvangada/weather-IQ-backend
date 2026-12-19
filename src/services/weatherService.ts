import axios from 'axios';
import { cache } from '../config/redis.js';
import { CACHE_TTL, API_ENDPOINTS } from '../utils/constants.js';
import { GeocodingResult } from '../types/index.js';

const getOwmKey = (): string => process.env.OPENWEATHERMAP_API_KEY || '';
const getWeatherApiKey = (): string => process.env.WEATHERAPI_KEY || '';
let uvRestrictedLogged = false;
const BASE_URL = 'https://api.openweathermap.org/data/2.5';
const WEATHERAPI_BASE = 'https://api.weatherapi.com/v1';

interface CurrentWeatherData {
    temperature: number;
    feelsLike: number;
    humidity: number;
    pressure: number;
    windSpeed: number;
    windDirection: number;
    visibility: number;
    cloudCover: number;
    weatherCondition: string;
    weatherDescription: string;
    weatherIcon: string;
    sunrise: Date;
    sunset: Date;
    uvIndex?: number;
    aqi?: number;
    source?: string;
}

interface HourlyForecast {
    forecastDate: Date;
    temperature: number;
    humidity: number;
    precipitationProb: number;
    windSpeed: number;
    weatherCondition: string;
    weatherIcon: string;
}

interface DailyForecast {
    forecastDate: Date;
    temperatureHigh: number;
    temperatureLow: number;
    temperature: number;
    humidity: number;
    precipitationProb: number;
    windSpeed: number;
    weatherCondition: string;
    weatherIcon: string;
}

class WeatherService {
    // Map WeatherAPI condition to OWM-style icon codes for consistency
    private mapWeatherApiIcon(isDay: number, conditionCode: number): string {
        // Map common WeatherAPI condition codes to OpenWeatherMap icon codes
        const iconMap: Record<number, [string, string]> = {
            1000: ['01d', '01n'], // Clear
            1003: ['02d', '02n'], // Partly cloudy
            1006: ['03d', '03n'], // Cloudy
            1009: ['04d', '04n'], // Overcast
            1030: ['50d', '50n'], // Mist
            1063: ['10d', '10n'], // Patchy rain
            1066: ['13d', '13n'], // Patchy snow
            1087: ['11d', '11n'], // Thundery
            1135: ['50d', '50n'], // Fog
            1183: ['10d', '10n'], // Light rain
            1186: ['10d', '10n'], // Moderate rain
            1189: ['10d', '10n'], // Moderate rain
            1192: ['09d', '09n'], // Heavy rain
            1195: ['09d', '09n'], // Heavy rain
            1213: ['13d', '13n'], // Light snow
            1219: ['13d', '13n'], // Moderate snow
            1225: ['13d', '13n'], // Heavy snow
            1273: ['11d', '11n'], // Thundery rain
            1276: ['11d', '11n'], // Heavy thundery rain
        };

        const icons = iconMap[conditionCode] || ['03d', '03n'];
        return isDay ? icons[0] : icons[1];
    }

    // Fallback: Get weather from WeatherAPI.com
    private async getWeatherFromFallback(lat: number, lon: number): Promise<CurrentWeatherData | null> {
        const weatherApiKey = getWeatherApiKey();
        if (!weatherApiKey) {
            console.warn('WeatherAPI.com key not configured, fallback unavailable');
            return null;
        }

        try {
            const response = await axios.get(`${WEATHERAPI_BASE}/forecast.json`, {
                params: {
                    key: weatherApiKey,
                    q: `${lat},${lon}`,
                    days: 1,
                    aqi: 'yes',
                },
                timeout: 10000,
            });

            const data = response.data;
            const current = data.current;
            const astro = data.forecast?.forecastday?.[0]?.astro;

            // Parse sunrise/sunset from WeatherAPI format (e.g. "06:45 AM")
            const parseSunTime = (timeStr: string): Date => {
                const now = new Date();
                const [time, meridiem] = timeStr.split(' ');
                const [hours, minutes] = time.split(':').map(Number);
                let h = hours;
                if (meridiem === 'PM' && h !== 12) h += 12;
                if (meridiem === 'AM' && h === 12) h = 0;
                now.setHours(h, minutes, 0, 0);
                return now;
            };

            const weather: CurrentWeatherData = {
                temperature: current.temp_c,
                feelsLike: current.feelslike_c,
                humidity: current.humidity,
                pressure: current.pressure_mb,
                windSpeed: current.wind_kph / 3.6, // Convert kph to m/s
                windDirection: current.wind_degree || 0,
                visibility: (current.vis_km || 10) * 1000, // Convert km to meters
                cloudCover: current.cloud || 0,
                weatherCondition: current.condition?.text || 'Unknown',
                weatherDescription: current.condition?.text?.toLowerCase() || 'unknown',
                weatherIcon: this.mapWeatherApiIcon(current.is_day, current.condition?.code || 1000),
                sunrise: astro ? parseSunTime(astro.sunrise) : new Date(),
                sunset: astro ? parseSunTime(astro.sunset) : new Date(),
                uvIndex: current.uv || 0,
                aqi: current.air_quality?.['us-epa-index'] || 0,
                source: 'weatherapi',
            };

            console.log('✅ Weather data fetched from fallback source (WeatherAPI.com)');
            return weather;
        } catch (error) {
            console.error('WeatherAPI.com fallback also failed:', error);
            return null;
        }
    }

    // Get current weather for a location (with fallback)
    async getCurrentWeather(lat: number, lon: number): Promise<CurrentWeatherData | null> {
        const cacheKey = `weather:current:${lat}:${lon}`;

        // Check cache first
        const cached = await cache.get<CurrentWeatherData>(cacheKey);
        if (cached) {
            return {
                ...cached,
                sunrise: new Date(cached.sunrise),
                sunset: new Date(cached.sunset)
            };
        }

        try {
            const response = await axios.get(`${BASE_URL}/weather`, {
                params: {
                    lat,
                    lon,
                    appid: getOwmKey(),
                    units: 'metric',
                },
                timeout: 10000,
            });

            const data = response.data;

            const weather: CurrentWeatherData = {
                temperature: data.main.temp,
                feelsLike: data.main.feels_like,
                humidity: data.main.humidity,
                pressure: data.main.pressure,
                windSpeed: data.wind.speed,
                windDirection: data.wind.deg || 0,
                visibility: data.visibility || 10000,
                cloudCover: data.clouds?.all || 0,
                weatherCondition: data.weather[0].main,
                weatherDescription: data.weather[0].description,
                weatherIcon: data.weather[0].icon,
                sunrise: new Date(data.sys.sunrise * 1000),
                sunset: new Date(data.sys.sunset * 1000),
                uvIndex: 0,
                aqi: 0,
                source: 'openweathermap',
            };

            // Fetch AQI and UV Index separately as they are different endpoints
            try {
                const [aqi, uv] = await Promise.all([
                    this.getAirQuality(lat, lon),
                    this.getUVIndex(lat, lon),
                ]);
                weather.aqi = aqi || 0;
                weather.uvIndex = uv || 0;
            } catch (err) {
                console.error('Failed to fetch auxiliary weather data', err);
            }

            // Cache for 5 minutes
            await cache.set(cacheKey, weather, CACHE_TTL.WEATHER_CURRENT);

            return weather;
        } catch (error) {
            console.error('OpenWeatherMap failed, trying fallback (WeatherAPI.com):', error);

            // Fallback to WeatherAPI.com
            const fallbackWeather = await this.getWeatherFromFallback(lat, lon);
            if (fallbackWeather) {
                await cache.set(cacheKey, fallbackWeather, CACHE_TTL.WEATHER_CURRENT);
                return fallbackWeather;
            }

            return null;
        }
    }

    // Get hourly forecast (48 hours)
    async getHourlyForecast(lat: number, lon: number): Promise<HourlyForecast[]> {
        const cacheKey = `weather:hourly:${lat}:${lon}`;

        const cached = await cache.get<HourlyForecast[]>(cacheKey);
        if (cached) return cached;

        try {
            const response = await axios.get(`${BASE_URL}/forecast`, {
                params: {
                    lat,
                    lon,
                    appid: getOwmKey(),
                    units: 'metric',
                    cnt: 48,
                },
                timeout: 10000,
            });

            const forecast: HourlyForecast[] = response.data.list.map((item: any) => ({
                forecastDate: new Date(item.dt * 1000),
                temperature: item.main.temp,
                humidity: item.main.humidity,
                precipitationProb: Math.round((item.pop || 0) * 100),
                windSpeed: item.wind.speed,
                weatherCondition: item.weather[0].main,
                weatherIcon: item.weather[0].icon,
            }));

            await cache.set(cacheKey, forecast, CACHE_TTL.WEATHER_FORECAST);

            return forecast;
        } catch (error) {
            console.error('Failed to fetch hourly forecast:', error);
            return [];
        }
    }

    // Get daily forecast (5 days derived from 3-hour forecast)
    async getDailyForecast(lat: number, lon: number): Promise<DailyForecast[]> {
        const cacheKey = `weather:daily:${lat}:${lon}`;

        const cached = await cache.get<DailyForecast[]>(cacheKey);
        if (cached) return cached;

        try {
            // Use standard forecast API (free tier compatible) instead of OneCall
            const response = await axios.get(`${BASE_URL}/forecast`, {
                params: {
                    lat,
                    lon,
                    appid: getOwmKey(),
                    units: 'metric',
                },
                timeout: 10000,
            });

            // Group 3-hour forecasts by local destination date using OWM city.timezone offset (seconds)
            const tzOffsetSeconds = Number(response.data?.city?.timezone || 0);
            const dailyMap = new Map<string, {
                temps: number[];
                humidities: number[];
                winds: number[];
                pops: number[];
                conditions: string[];
                icons: string[];
                date: Date;
            }>();

            response.data.list.forEach((item: any) => {
                const date = new Date(item.dt * 1000);
                const localShifted = new Date((item.dt + tzOffsetSeconds) * 1000);
                const dayKey = localShifted.toISOString().split('T')[0];

                if (!dailyMap.has(dayKey)) {
                    dailyMap.set(dayKey, {
                        temps: [],
                        humidities: [],
                        winds: [],
                        pops: [],
                        conditions: [],
                        icons: [],
                        date
                    });
                }

                const dayData = dailyMap.get(dayKey)!;
                dayData.temps.push(item.main.temp);
                dayData.humidities.push(item.main.humidity);
                dayData.winds.push(item.wind.speed);
                dayData.pops.push(item.pop || 0);

                // Prioritize local midday weather for icon/condition (around 11:00-14:00 local time)
                const localHour = localShifted.getUTCHours();
                if (localHour >= 11 && localHour <= 14) {
                    dayData.conditions.unshift(item.weather[0].main);
                    dayData.icons.unshift(item.weather[0].icon);
                } else {
                    dayData.conditions.push(item.weather[0].main);
                    dayData.icons.push(item.weather[0].icon);
                }
            });

            const forecast: DailyForecast[] = Array.from(dailyMap.values())
                .slice(0, 5) // Limit to 5 days
                .map(data => ({
                    forecastDate: data.date,
                    temperatureHigh: Math.max(...data.temps),
                    temperatureLow: Math.min(...data.temps),
                    temperature: data.temps.reduce((a, b) => a + b, 0) / data.temps.length,
                    humidity: Math.round(data.humidities.reduce((a, b) => a + b, 0) / data.humidities.length),
                    precipitationProb: Math.round(Math.max(...data.pops) * 100),
                    windSpeed: Math.max(...data.winds),
                    weatherCondition: data.conditions[0], // Use the prioritized one
                    weatherIcon: data.icons[0],
                }));

            await cache.set(cacheKey, forecast, CACHE_TTL.WEATHER_FORECAST);

            return forecast;
        } catch (error) {
            console.error('Failed to fetch daily forecast:', error);
            // Return empty array instead of failing completely
            return [];
        }
    }

    // Get UV Index
    async getUVIndex(lat: number, lon: number): Promise<number | null> {
        const owmKey = getOwmKey();
        if (owmKey && !uvRestrictedLogged) {
            try {
                // Using One Call API 3.0 if subscription enabled
                const response = await axios.get('https://api.openweathermap.org/data/3.0/onecall', {
                    params: {
                        lat,
                        lon,
                        appid: owmKey,
                        exclude: 'minutely,hourly,daily,alerts',
                    },
                    timeout: 5000,
                });

                return response.data.current?.uvi ?? 0;
            } catch (error) {
                if (axios.isAxiosError(error) && (error.response?.status === 401 || error.response?.status === 403)) {
                    uvRestrictedLogged = true;
                    console.warn('UV Index restricted: One Call 3.0 subscription required. Trying WeatherAPI UV fallback.');
                } else {
                    console.error('Failed to fetch UV index:', (error as any)?.message);
                }
            }
        }

        // Real UV fallback from WeatherAPI current endpoint when configured
        const weatherApiKey = getWeatherApiKey();
        if (weatherApiKey) {
            try {
                const resp = await axios.get(`${WEATHERAPI_BASE}/current.json`, {
                    params: { key: weatherApiKey, q: `${lat},${lon}`, aqi: 'no' },
                    timeout: 5000,
                });
                const uv = resp.data?.current?.uv;
                if (typeof uv === 'number' && Number.isFinite(uv)) {
                    return uv;
                }
            } catch {
                // Fallback to 0 cleanly when unavailable
            }
        }

        return 0;
    }

    // Get Air Quality Index
    async getAirQuality(lat: number, lon: number): Promise<number | null> {
        try {
            const response = await axios.get(`${BASE_URL}/air_pollution`, {
                params: {
                    lat,
                    lon,
                    appid: getOwmKey(),
                },
                timeout: 5000,
            });

            return response.data.list[0]?.main?.aqi || null;
        } catch (error) {
            console.error('Failed to fetch air quality:', error);
            return null;
        }
    }

    // Search locations by name (OpenWeatherMap primary + Nominatim OSM fallback)
    async searchLocations(query: string): Promise<GeocodingResult[]> {
        try {
            const owmKey = getOwmKey();
            if (owmKey) {
                const response = await axios.get(API_ENDPOINTS.OPENWEATHERMAP.GEO_DIRECT, {
                    params: {
                        q: query,
                        limit: 5,
                        appid: owmKey,
                    },
                    timeout: 5000,
                });

                if (Array.isArray(response.data) && response.data.length > 0) {
                    return response.data.map((item: any) => ({
                        name: item.name,
                        city: item.name,
                        state: item.state,
                        country: item.country,
                        latitude: item.lat,
                        longitude: item.lon,
                    }));
                }
            }
        } catch (error) {
            console.warn('OWM location search failed, falling back to Nominatim:', error instanceof Error ? error.message : error);
        }

        try {
            const nomRes = await axios.get('https://nominatim.openstreetmap.org/search', {
                params: {
                    q: query,
                    format: 'json',
                    addressdetails: 1,
                    limit: 5,
                },
                headers: {
                    'User-Agent': 'WeatherIQ/1.0 (station-search)',
                },
                timeout: 6000,
            });

            if (!Array.isArray(nomRes.data)) return [];

            return nomRes.data
                .map((item: any) => {
                    const addr = item.address || {};
                    const city =
                        addr.city ||
                        addr.town ||
                        addr.village ||
                        addr.municipality ||
                        addr.county ||
                        item.name ||
                        (typeof item.display_name === 'string' ? item.display_name.split(',')[0].trim() : query);
                    const state = addr.state || addr.region || undefined;
                    const country = addr.country_code
                        ? String(addr.country_code).toUpperCase()
                        : addr.country || '';
                    return {
                        name: item.name || city,
                        city,
                        state,
                        country,
                        latitude: Number(item.lat),
                        longitude: Number(item.lon),
                    };
                })
                .filter((r: GeocodingResult) => Number.isFinite(r.latitude) && Number.isFinite(r.longitude));
        } catch (error) {
            console.error('Nominatim location search failed:', error);
            return [];
        }
    }

    // Reverse geocoding (OpenWeatherMap primary + Nominatim OSM fallback)
    async reverseGeocode(lat: number, lon: number): Promise<GeocodingResult | null> {
        try {
            const owmKey = getOwmKey();
            if (owmKey) {
                const response = await axios.get(API_ENDPOINTS.OPENWEATHERMAP.GEO_REVERSE, {
                    params: {
                        lat,
                        lon,
                        limit: 1,
                        appid: owmKey,
                    },
                    timeout: 5000,
                });

                if (Array.isArray(response.data) && response.data.length > 0) {
                    const item = response.data[0];
                    return {
                        name: item.name,
                        city: item.name,
                        state: item.state,
                        country: item.country,
                        latitude: item.lat,
                        longitude: item.lon,
                    };
                }
            }
        } catch (error) {
            console.warn('OWM reverse geocode failed, falling back to Nominatim:', error instanceof Error ? error.message : error);
        }

        try {
            const nomRes = await axios.get('https://nominatim.openstreetmap.org/reverse', {
                params: {
                    lat,
                    lon,
                    format: 'json',
                    addressdetails: 1,
                },
                headers: {
                    'User-Agent': 'WeatherIQ/1.0 (station-reverse)',
                },
                timeout: 6000,
            });
            const item = nomRes.data;
            if (!item || item.error) return null;
            const addr = item.address || {};
            const city =
                addr.city ||
                addr.town ||
                addr.village ||
                addr.municipality ||
                addr.county ||
                item.name ||
                'Detected Location';
            return {
                name: item.name || city,
                city,
                state: addr.state || addr.region || undefined,
                country: addr.country_code ? String(addr.country_code).toUpperCase() : addr.country || '',
                latitude: Number(item.lat ?? lat),
                longitude: Number(item.lon ?? lon),
            };
        } catch (error) {
            console.error('Nominatim reverse geocoding failed:', error);
            return null;
        }
    }
}

export const weatherService = new WeatherService();
export default weatherService;
