import { mysqlTable, int, varchar, boolean, timestamp, mysqlEnum, text, date } from 'drizzle-orm/mysql-core';
import { users } from './user.js';
import { locations } from './location.js';

export const groups = mysqlTable('groups', {
    id: int('id').primaryKey().autoincrement(),
    ownerId: int('owner_id').notNull().references(() => users.id),
    groupName: varchar('group_name', { length: 100 }).notNull(),
    description: text('description'),
    isDeleted: boolean('is_deleted').default(false).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
});

export const groupMembers = mysqlTable('group_members', {
    id: int('id').primaryKey().autoincrement(),
    groupId: int('group_id').notNull().references(() => groups.id),
    userId: int('user_id').notNull().references(() => users.id),
    role: mysqlEnum('role', ['owner', 'admin', 'member']).default('member').notNull(),
    joinedAt: timestamp('joined_at').defaultNow().notNull(),
});

export type GroupSelect = typeof groups.$inferSelect;
export type GroupMemberSelect = typeof groupMembers.$inferSelect;
