import { sql, type Database } from '@meeting-hub/db';
import { normalizedWorkspaceName } from './lifecycle';

export interface DuplicateRow extends Record<string, unknown> {
  id: string;
  name: string;
  createdAt: Date;
  userId: string;
  role: string;
  memberCount: number;
  meetingCount: number;
  pdfCount: number;
  creationOrder?: number;
}

export function duplicatePlan(rows: DuplicateRow[]) {
  const groups = new Map<string, DuplicateRow[]>();
  for (const row of rows) {
    const key = `${row.userId}:${normalizedWorkspaceName(row.name)}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const duplicates = [...groups.values()]
    .filter((group) => group.length > 1)
    .map((group) =>
      group.sort(
        (a, b) =>
          (a.creationOrder ?? a.createdAt.getTime()) - (b.creationOrder ?? b.createdAt.getTime()) ||
          a.id.localeCompare(b.id),
      ),
    );
  const oldest = new Set(duplicates.map((group) => group[0]!.id));
  return duplicates.map((group) =>
    group.map((row) => ({
      ...row,
      empty: row.meetingCount === 0 && row.memberCount === 1,
      wouldDelete:
        !oldest.has(row.id) &&
        row.role === 'owner' &&
        row.meetingCount === 0 &&
        row.memberCount === 1,
    })),
  );
}

export async function readDuplicatePlan(db: Database) {
  const { rows } = await db.execute<DuplicateRow>(sql`SELECT o.id, o.name,
    dense_rank() OVER (ORDER BY o.created_at, o.id)::int AS "creationOrder",
    o.created_at AS "createdAt", m.user_id AS "userId", m.role,
    (SELECT count(*)::int FROM member WHERE organization_id = o.id) AS "memberCount",
    (SELECT count(*)::int FROM meetings WHERE workspace_id = o.id) AS "meetingCount",
    (SELECT count(*)::int FROM document_files WHERE workspace_id = o.id AND kind = 'pdf') AS "pdfCount"
    FROM organization o JOIN member m ON m.organization_id = o.id`);
  return duplicatePlan(rows.map((row) => ({ ...row, createdAt: new Date(row.createdAt) })));
}
