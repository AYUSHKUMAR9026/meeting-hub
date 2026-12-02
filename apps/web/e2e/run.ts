/** Every browser run owns a disposable database; never run E2E against the development database. */
import { createDb, runMigrations, sql } from '@meeting-hub/db';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

for (const filename of ['.env.local', '.env']) {
  const path = fileURLToPath(new URL(`../../../${filename}`, import.meta.url));
  if (existsSync(path)) process.loadEnvFile(path);
}
if (process.env.E2E_REUSE_FULL === '1')
  throw new Error(
    'E2E requires its own API and worker with a disposable database. Stop dev:full or use separate E2E ports.',
  );
const source = process.env.DATABASE_URL;
if (!source) throw new Error('DATABASE_URL is required to provision the E2E database.');
const database = `meeting_hub_e2e_${randomUUID().replaceAll('-', '')}`;
const url = new URL(source);
url.pathname = `/${database}`;
const admin = createDb({ connectionString: source });
let created = false;
try {
  // The identifier is generated above, never taken from input.
  await admin.db.execute(sql.raw(`CREATE DATABASE "${database}"`));
  created = true;
  await runMigrations(url.toString());
  const exitCode = await new Promise<number>((resolve, reject) => {
    const pnpm = process.env.npm_execpath!;
    const isJavaScript = /\.(?:c|m)?js$/i.test(pnpm);
    const executable = isJavaScript ? process.execPath : pnpm;
    const child = spawn(
      executable,
      [
        ...(isJavaScript ? [pnpm] : []),
        '--filter',
        '@meeting-hub/web',
        'exec',
        'playwright',
        'test',
        ...process.argv.slice(2),
      ],
      {
        cwd: fileURLToPath(new URL('../../../', import.meta.url)),
        stdio: 'inherit',
        env: {
          ...process.env,
          DATABASE_URL: url.toString(),
          E2E_DATABASE_URL: url.toString(),
          QUEUE_PREFIX: database,
        },
      },
    );
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
  });
  process.exitCode = exitCode;
} finally {
  if (created) await admin.db.execute(sql.raw(`DROP DATABASE "${database}" WITH (FORCE)`));
  await admin.close();
}
