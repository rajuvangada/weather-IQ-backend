import { mysqlTable, int, varchar, timestamp, text, mysqlEnum, date } from 'drizzle-orm/mysql-core';
import { users } from './user.js';
import { locations } from './location.js';

export const activities = mysqlTable('activities', {
    id: int('id').primaryKey().autoincrement(),
    userId: int('user_id').notNull().references(() => users.id),
    activityName: varchar('activity_name', { length: 100 }).notNull(),
    activityType: varchar('activity_type', { length: 100 }),
    description: text('description'),
    locationId: int('location_id').references(() => locations.id),
    scheduledDate: date('scheduled_date'),
    scheduledTime: varchar('scheduled_time', { length: 10 }),
    weatherRequirements: text('weather_requirements'), // JSON string of requirements
    status: mysqlEnum('status', ['planned', 'confirmed', 'cancelled', 'completed', 'scheduled', 'rescheduled']).default('planned'),
    minTemp: int('min_temp'),
    maxTemp: int('max_temp'),
    maxWindSpeed: int('max_wind_speed'),
    maxPrecipProb: int('max_precip_prob'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
});

export type ActivitySelect = typeof activities.$inferSelect;
export type ActivityInsert = typeof activities.$inferInsert;
