import { mysqlTable, int, varchar, timestamp, date } from 'drizzle-orm/mysql-core';
import { sql } from 'drizzle-orm';
import { users } from './user.js';

export const apiUsage = mysqlTable('api_usage', {
    id: int('id').primaryKey().autoincrement(),
    userId: int('user_id').references(() => users.id),
    apiProvider: varchar('api_provider', { length: 50 }),
    endpoint: varchar('endpoint', { length: 255 }),
    method: varchar('method', { length: 10 }),
    statusCode: int('status_code'),
    requestCount: int('request_count').default(1),
    responseTime: int('response_time'),
    date: date('date').default(sql`(CURRENT_DATE)`).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
});

export type ApiUsageSelect = typeof apiUsage.$inferSelect;
export type ApiUsageInsert = typeof apiUsage.$inferInsert;
