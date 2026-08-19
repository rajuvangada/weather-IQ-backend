import { mysqlTable, int, varchar, boolean, timestamp, decimal } from 'drizzle-orm/mysql-core';
import { users } from './user.js';

export const locations = mysqlTable('locations', {
    id: int('id').primaryKey().autoincrement(),
    userId: int('user_id').notNull().references(() => users.id),
    locationName: varchar('location_name', { length: 255 }).notNull(),
    nickname: varchar('nickname', { length: 100 }),
    city: varchar('city', { length: 100 }).notNull(),
    state: varchar('state', { length: 100 }),
    country: varchar('country', { length: 100 }).notNull(),
    zipCode: varchar('zip_code', { length: 20 }),
    latitude: decimal('latitude', { precision: 10, scale: 7 }).notNull(),
    longitude: decimal('longitude', { precision: 10, scale: 7 }).notNull(),
    timezone: varchar('timezone', { length: 50 }),
    isPrimary: boolean('is_primary').default(false).notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    isDeleted: boolean('is_deleted').default(false).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
});

export type LocationSelect = typeof locations.$inferSelect;
export type LocationInsert = typeof locations.$inferInsert;
