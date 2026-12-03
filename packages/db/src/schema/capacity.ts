import { integer, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { organization } from './auth';
/** Admission reservations remain charged after meeting deletion to prevent quota bypass. */
export const minuteReservations = pgTable(
  'minute_reservations',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    meetingId: uuid('meeting_id').notNull(),
    month: text('month').notNull(),
    minutes: integer('minutes').notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.meetingId, t.month] })],
);
