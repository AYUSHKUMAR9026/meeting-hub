import { sql } from 'drizzle-orm';
import { pgTable, text, uuid, date, jsonb, unique, index } from 'drizzle-orm/pg-core';
import { organization } from './auth';
import { id, timestamptz } from './columns';

export const workspaceCategories = pgTable(
  'workspace_categories',
  {
    id: id(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    name: text('name').notNull(),
    color: text('color').notNull(),
  },
  (t) => [unique('workspace_categories_key').on(t.workspaceId, t.key)],
);

export const weeklySummaries = pgTable(
  'weekly_summaries',
  {
    id: id(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    week: date('week').notNull(),
    inputsHash: text('inputs_hash').notNull(),
    model: text('model').notNull(),
    bullets: jsonb('bullets')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    generatedAt: timestamptz('generated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('weekly_summaries_week').on(t.workspaceId, t.week),
    index('weekly_summaries_workspace').on(t.workspaceId),
  ],
);
