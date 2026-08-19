import { mysqlTable, int, varchar, boolean, timestamp, mysqlEnum, text } from 'drizzle-orm/mysql-core';

export const users = mysqlTable('users', {
    id: int('id').primaryKey().autoincrement(),
    email: varchar('email', { length: 255 }).notNull().unique(),
    password: varchar('password', { length: 255 }).notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    role: mysqlEnum('role', ['user', 'manager', 'admin']).default('user').notNull(),
    phoneNumber: varchar('phone_number', { length: 20 }),
    fcmToken: text('fcm_token'),
    timezone: varchar('timezone', { length: 50 }).default('UTC'),
    language: varchar('language', { length: 10 }).default('en'),
    notificationEnabled: boolean('notification_enabled').default(true).notNull(),
    unsubscribeToken: varchar('unsubscribe_token', { length: 100 }).unique(),
    isActive: boolean('is_active').default(true).notNull(),
    lastLoginAt: timestamp('last_login_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
});

export const userPreferences = mysqlTable('user_preferences', {
    id: int('id').primaryKey().autoincrement(),
    userId: int('user_id').notNull().references(() => users.id),
    emailNotifications: boolean('email_notifications').default(true).notNull(),
    pushNotifications: boolean('push_notifications').default(true).notNull(),
    smsNotifications: boolean('sms_notifications').default(false).notNull(),
    quietHoursEnabled: boolean('quiet_hours_enabled').default(false).notNull(),
    quietHoursStart: varchar('quiet_hours_start', { length: 5 }),
    quietHoursEnd: varchar('quiet_hours_end', { length: 5 }),
    temperatureUnit: mysqlEnum('temperature_unit', ['celsius', 'fahrenheit']).default('celsius').notNull(),
    soundEnabled: boolean('sound_enabled').default(true).notNull(),
    notificationChannels: text('notification_channels'),
    alertSound: varchar('alert_sound', { length: 50 }).default('default'),
    language: varchar('language', { length: 10 }).default('en'),
    webhookUrl: varchar('webhook_url', { length: 500 }),
});

export type UserSelect = typeof users.$inferSelect;
export type UserInsert = typeof users.$inferInsert;
export type UserPreferencesSelect = typeof userPreferences.$inferSelect;
export type UserPreferencesInsert = typeof userPreferences.$inferInsert;
