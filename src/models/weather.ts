import { mysqlTable, int, varchar, timestamp, decimal, mysqlEnum, text } from 'drizzle-orm/mysql-core';
import { locations } from './location.js';

export const weatherData = mysqlTable('weather_data', {
    id: int('id').primaryKey().autoincrement(),
    locationId: int('location_id').notNull().references(() => locations.id),
    temperature: decimal('temperature', { precision: 5, scale: 2 }).notNull(),
    feelsLike: decimal('feels_like', { precision: 5, scale: 2 }).notNull(),
    humidity: int('humidity').notNull(),
    pressure: int('pressure').notNull(),
    windSpeed: decimal('wind_speed', { precision: 5, scale: 2 }).notNull(),
    windDirection: int('wind_direction').notNull(),
    visibility: int('visibility').notNull(),
    cloudCover: int('cloud_cover').notNull(),
    precipitation: decimal('precipitation', { precision: 6, scale: 2 }).default('0'),
    precipitationProb: int('precipitation_prob').default(0),
    uvIndex: decimal('uv_index', { precision: 3, scale: 1 }),
    aqi: int('aqi'),
    weatherCondition: varchar('weather_condition', { length: 50 }).notNull(),
    weatherDescription: varchar('weather_description', { length: 100 }).notNull(),
    weatherIcon: varchar('weather_icon', { length: 10 }).notNull(),
    iconCode: varchar('icon_code', { length: 10 }),
    sunrise: timestamp('sunrise').notNull(),
    sunset: timestamp('sunset').notNull(),
    fetchedAt: timestamp('fetched_at').defaultNow().notNull(),
});

export const weatherForecast = mysqlTable('weather_forecast', {
    id: int('id').primaryKey().autoincrement(),
    locationId: int('location_id').notNull().references(() => locations.id),
    forecastType: mysqlEnum('forecast_type', ['hourly', 'daily']).notNull(),
    forecastDate: timestamp('forecast_date').notNull(),
    temperature: decimal('temperature', { precision: 5, scale: 2 }).notNull(),
    temperatureHigh: decimal('temperature_high', { precision: 5, scale: 2 }),
    temperatureLow: decimal('temperature_low', { precision: 5, scale: 2 }),
    humidity: int('humidity').notNull(),
    precipitationProb: int('precipitation_prob').default(0).notNull(),
    precipitationAmount: decimal('precipitation_amount', { precision: 6, scale: 2 }).default('0'),
    windSpeed: decimal('wind_speed', { precision: 5, scale: 2 }).notNull(),
    weatherCondition: varchar('weather_condition', { length: 50 }).notNull(),
    weatherIcon: varchar('weather_icon', { length: 10 }).notNull(),
    confidenceScore: decimal('confidence_score', { precision: 5, scale: 4 }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const weatherPredictions = mysqlTable('weather_predictions', {
    id: int('id').primaryKey().autoincrement(),
    locationId: int('location_id').notNull().references(() => locations.id),
    predictionType: varchar('prediction_type', { length: 50 }).notNull(),
    predictionDate: timestamp('prediction_date').notNull(),
    predictedValue: decimal('predicted_value', { precision: 10, scale: 4 }).notNull(),
    confidence: decimal('confidence', { precision: 5, scale: 4 }).notNull(),
    modelVersion: varchar('model_version', { length: 20 }).notNull(),
    actualValue: decimal('actual_value', { precision: 10, scale: 4 }),
    accuracy: decimal('accuracy', { precision: 5, scale: 2 }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
});

export type WeatherDataSelect = typeof weatherData.$inferSelect;
export type WeatherForecastSelect = typeof weatherForecast.$inferSelect;
export type WeatherPredictionSelect = typeof weatherPredictions.$inferSelect;
