import {
  createDb,
  and,
  eq,
  people,
  meetingParticipants,
  transcriptSpeakers,
  transcriptSegments,
} from '@meeting-hub/db';
import type { TranscriptPage } from '@meeting-hub/contracts';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Supply attendance-backed track identities for the fake provider's two existing segments.
 * Anonymous uploads intentionally collapse speaker labels; ingestion is covered by smoke.spec.
 * The browser test then exercises real analysis publication, PDF generation and the dashboard.
 * This helper is test-only and never reads or logs segment/summary content.
 */
export async function attendanceFixture(
  workspaceId: string,
  meetingId: string,
  source: TranscriptPage,
) {
  if (!process.env.DATABASE_URL) {
    const local = fileURLToPath(new URL('../../../.env.local', import.meta.url));
    process.loadEnvFile(
      existsSync(local) ? local : fileURLToPath(new URL('../../../.env', import.meta.url)),
    );
  }
  if (!process.env.DATABASE_URL || !source.transcript || source.segments.length < 2)
    throw new Error('Two-segment test fixture unavailable');
  const client = createDb({ connectionString: process.env.DATABASE_URL });
  try {
    await client.db.transaction(async (tx) => {
      const persons = await tx
        .insert(people)
        .values([
          { workspaceId, displayName: 'Ayush' },
          { workspaceId, displayName: 'Priya' },
        ])
        .returning({ id: people.id });
      await tx
        .insert(meetingParticipants)
        .values(persons.map((person) => ({ workspaceId, meetingId, personId: person.id })));
      const first = source.segments[0]!;
      await tx
        .update(transcriptSpeakers)
        .set({ personId: persons[0]!.id })
        .where(
          and(
            eq(transcriptSpeakers.workspaceId, workspaceId),
            eq(transcriptSpeakers.transcriptId, source.transcript!.id),
            eq(transcriptSpeakers.id, first.speakerId),
          ),
        );
      const [second] = await tx
        .insert(transcriptSpeakers)
        .values({
          workspaceId,
          transcriptId: source.transcript!.id,
          label: 'Attendance track Priya',
          personId: persons[1]!.id,
        })
        .returning({ id: transcriptSpeakers.id });
      await tx
        .update(transcriptSegments)
        .set({ speakerId: second!.id })
        .where(
          and(
            eq(transcriptSegments.workspaceId, workspaceId),
            eq(transcriptSegments.transcriptId, source.transcript!.id),
            eq(transcriptSegments.id, source.segments.at(-1)!.id),
          ),
        );
    });
  } catch {
    // Drizzle failures can contain content-bearing parameters; never propagate them to a reporter.
    throw new Error('Could not prepare the attendance-backed browser fixture');
  } finally {
    await client.close();
  }
}
