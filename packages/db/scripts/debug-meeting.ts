import { Client } from 'pg';
import { loadRootEnv } from './load-env';

loadRootEnv();
const meetingId = process.argv[2];
if (!meetingId || !/^[0-9a-f-]{36}$/i.test(meetingId)) {
  process.stderr.write('Usage: pnpm debug:meeting <meetingId>\n');
  process.exit(2);
}
const url = process.env.DATABASE_URL;
if (!url) {
  process.stderr.write('DATABASE_URL is not set.\n');
  process.exit(2);
}
const client = new Client({ connectionString: url });
try {
  await client.connect();
  const [session, steps, tokens] = await Promise.all([
    client.query<{ audio_diagnostics: unknown }>(
      'SELECT audio_diagnostics FROM room_sessions WHERE meeting_id=$1 ORDER BY started_at DESC LIMIT 1',
      [meetingId],
    ),
    client.query<{ name: string; status: string; metadata: unknown }>(
      'SELECT s.name, s.status, s.metadata FROM processing_steps s JOIN processing_runs r ON r.id=s.run_id WHERE r.meeting_id=$1 ORDER BY r.created_at DESC, s.position',
      [meetingId],
    ),
    client.query<{ input_tokens: number | null; output_tokens: number | null; model: string }>(
      'SELECT input_tokens, output_tokens, model FROM meeting_documents WHERE meeting_id=$1 AND is_current=true ORDER BY created_at DESC LIMIT 1',
      [meetingId],
    ),
  ]);
  const metadata = steps.rows.map((row) => ({
    step: row.name,
    status: row.status,
    metrics: row.metadata,
  }));
  process.stdout.write(
    `${JSON.stringify(
      {
        meetingId,
        livekitAndBrowser: session.rows[0]?.audio_diagnostics ?? null,
        processing: metadata,
        llm: tokens.rows[0] ?? null,
      },
      null,
      2,
    )}\n`,
  );
} catch {
  process.stderr.write(
    'Could not read meeting diagnostics. Confirm migrations and database access.\n',
  );
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
