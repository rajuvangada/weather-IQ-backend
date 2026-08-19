import { mysqlTable, int, varchar, boolean, timestamp, decimal, mysqlEnum, text } from 'drizzle-orm/mysql-core';
import { users } from './user.js';
import { locations } from './location.js';

export const alertRules = mysqlTable('alert_rules', {
    id: int('id').primaryKey().autoincrement(),
    userId: int('user_id').notNull().references(() => users.id),
    locationId: int('location_id').references(() => locations.id),
    ruleName: varchar('rule_name', { length: 100 }).notNull(),
    ruleDescription: text('rule_description'),
    conditionType: varchar('condition_type', { length: 50 }).notNull(),
    parameter: varchar('parameter', { length: 50 }).notNull(),
    operator: varchar('operator', { length: 10 }).notNull(),
    thresholdValue: decimal('threshold_value', { precision: 10, scale: 2 }).notNull(),
    logicOperator: varchar('logic_operator', { length: 10 }).default('AND'),
    priority: mysqlEnum('priority', ['critical', 'high', 'medium', 'low', 'info']).default('medium').notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    cooldownMinutes: int('cooldown_minutes').default(60).notNull(),
    lastTriggeredAt: timestamp('last_triggered_at'),
    notifyChannels: varchar('notify_channels', { length: 255 }).default('in_app').notNull(),
    timeRestrictions: text('time_restrictions'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
});

export const alerts = mysqlTable('alerts', {
    id: int('id').primaryKey().autoincrement(),
    ruleId: int('rule_id').references(() => alertRules.id),
    userId: int('user_id').notNull().references(() => users.id),
    locationId: int('location_id').references(() => locations.id),
    alertType: varchar('alert_type', { length: 50 }).default('rule_based'),
    alertTitle: varchar('alert_title', { length: 255 }).notNull(),
    message: text('message').notNull(),
    severity: mysqlEnum('severity', ['critical', 'high', 'medium', 'low', 'info']).default('medium').notNull(),
    weatherData: text('weather_data'),
    isRead: boolean('is_read').default(false).notNull(),
    acknowledgedAt: timestamp('acknowledged_at'),
    expiresAt: timestamp('expires_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const notifications = mysqlTable('notifications', {
    id: int('id').primaryKey().autoincrement(),
    alertId: int('alert_id').references(() => alerts.id),
    userId: int('user_id').notNull().references(() => users.id),
    channel: mysqlEnum('channel', ['email', 'sms', 'push', 'in_app', 'webhook']).notNull(),
    recipient: varchar('recipient', { length: 255 }),
    status: mysqlEnum('status', ['pending', 'sent', 'delivered', 'failed']).default('pending').notNull(),
    sentAt: timestamp('sent_at'),
    deliveredAt: timestamp('delivered_at'),
    errorMessage: text('error_message'),
    retryCount: int('retry_count').default(0).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
});

export type AlertRuleSelect = typeof alertRules.$inferSelect;
export type AlertRuleInsert = typeof alertRules.$inferInsert;
export type AlertSelect = typeof alerts.$inferSelect;
export type NotificationSelect = typeof notifications.$inferSelect;
