/** Read-only unless BOTH --delete-empty and --yes are supplied. No user identities or content logged. */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDb } from '@meeting-hub/db';
import { readDuplicatePlan } from '../src/modules/workspaces/duplicates';
import { deleteWorkspace } from '../src/modules/workspaces/lifecycle';
import { loadConfigOrExit } from '../src/lib/config';
import { ObjectStorage } from '../src/modules/media';
import { createS3Client } from '../src/lib/s3';

for (const filename of ['.env.local', '.env']) {
  const path = fileURLToPath(new URL(`../../../${filename}`, import.meta.url));
  if (existsSync(path)) process.loadEnvFile(path);
}
const args = process.argv.slice(2);
if (args.some((arg) => !['--delete-empty', '--yes', '--dry-run'].includes(arg)))
  throw new Error('Usage: pnpm workspaces:duplicates [--delete-empty [--yes]] [--dry-run]');
if (args.includes('--yes') && !args.includes('--delete-empty'))
  throw new Error('--yes requires --delete-empty');
const apply =
  args.includes('--delete-empty') && args.includes('--yes') && !args.includes('--dry-run');
const config = loadConfigOrExit();
const client = createDb({ connectionString: config.DATABASE_URL });
try {
  const plan = await readDuplicatePlan(client.db);
  process.stdout.write(
    JSON.stringify(
      {
        mode: apply ? 'delete-empty' : 'dry-run',
        groups: plan.map((group) =>
          group.map(
            ({ name, createdAt, memberCount, meetingCount, pdfCount, empty, wouldDelete }) => ({
              name,
              createdAt,
              memberCount,
              meetingCount,
              pdfCount,
              empty,
              wouldDelete,
            }),
          ),
        ),
      },
      null,
      2,
    ) + '\n',
  );
  if (apply) {
    const s3 = createS3Client(config);
    const storage = new ObjectStorage(s3, s3, config.S3_BUCKET);
    try {
      for (const row of new Map(
        plan
          .flat()
          .filter((r) => r.wouldDelete)
          .map((r) => [r.id, r]),
      ).values())
        await deleteWorkspace(
          client.db,
          storage,
          { workspaceId: row.id, userId: row.userId, role: 'owner' },
          row.name,
          true,
        );
    } finally {
      s3.destroy();
    }
  }
} finally {
  await client.close();
}
