import { statfs } from 'node:fs/promises';
import { z } from 'zod';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import type { ApiDeps } from '../../deps';
import { currentUserOf, workspaceActorOf } from '../../modules/auth';
import { ForbiddenError } from '../../lib/errors';

export const operationsRoutes: FastifyPluginCallbackZod<{ deps: ApiDeps }> = (
  app,
  { deps },
  done,
) => {
  app.get(
    '/v1/operations',
    {
      config: { access: { kind: 'authenticated' } },
      schema: {
        response: {
          200: z.object({
            queues: z.record(z.string(), z.number()),
            activeRooms: z.number(),
            lastBackup: z.string().nullable(),
            diskFreeBytes: z.number(),
            emailTransport: z.string(),
            ai: z.object({
              geminiRpm: z.number(),
              geminiRpd: z.number(),
              groqAudioSecondsPerDay: z.number(),
              waitingJobs: z.number(),
            }),
          }),
        },
      },
    },
    async (req) => {
      if (!deps.config.OPS_ADMIN_USER_IDS.split(',').includes(currentUserOf(req).id))
        throw new ForbiddenError();
      const queues: Record<string, number> = {};
      for (const name of ['media', 'transcription', 'analysis', 'maintenance']) {
        const key = `${deps.config.QUEUE_PREFIX}:${name}`;
        queues[name] =
          (await deps.redis.llen(key + ':wait')) + (await deps.redis.zcard(key + ':delayed'));
      }
      const rooms = await deps.db.pool.query<{ count: number }>(
        'select count(*)::int as count from room_sessions where ended_at is null',
      );
      const disk = await statfs('/tmp');
      const quota = await deps.db.pool.query<{ count: number }>(
        "select count(*)::int as count from processing_steps where error_code='FREE_QUOTA_WAIT' and status='waiting_external'",
      );
      return {
        queues,
        activeRooms: rooms.rows[0]!.count,
        lastBackup: await deps.redis.get('meeting-hub:last-backup'),
        diskFreeBytes: disk.bavail * disk.bsize,
        emailTransport: deps.config.EMAIL_TRANSPORT ?? 'smtp',
        ai: {
          geminiRpm: deps.config.GEMINI_RPM,
          geminiRpd: deps.config.GEMINI_RPD,
          groqAudioSecondsPerDay: deps.config.TRANSCRIPTION_QUOTA_SECONDS_PER_DAY,
          waitingJobs: quota.rows[0]!.count,
        },
      };
    },
  );
  app.get(
    '/v1/workspaces/:wid/export',
    {
      config: { access: { kind: 'workspace', action: 'workspace.delete' } },
      schema: {
        params: z.object({ wid: z.uuid() }),
        response: { 200: z.any() },
      },
    },
    async (req, reply) => {
      const actor = workspaceActorOf(req);
      const results = await deps.db.pool.query(
        `select m.id, m.title, m.occurred_at, m.status,
      coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'url','/v1/meetings/'||m.id||'/pdf?fileId='||f.id)) from document_files f where f.meeting_id=m.id and f.workspace_id=m.workspace_id),'[]'::jsonb) as pdfs
      from meetings m where m.workspace_id=$1 and m.deleted_at is null order by m.id limit 10001`,
        [actor.workspaceId],
      );
      if (results.rows.length > 10000)
        throw new ForbiddenError(
          'Workspace export exceeds the synchronous limit; contact the operator for a database export',
        );
      const data: Record<string, unknown[]> = {};
      const client = await deps.db.pool.connect();
      try {
        await client.query('begin isolation level repeatable read read only');
        let bytes = 0;
        // Identifiers are a fixed allowlist, never request-controlled SQL.
        for (const table of [
          'workspace_settings',
          'people',
          'meeting_participants',
          'meeting_documents',
          'decisions',
          'action_items',
          'evidence',
          'transcripts',
          'transcript_segments',
          'transcript_speakers',
          'room_messages',
          'workspace_categories',
        ]) {
          const size = await client.query<{ bytes: string }>(
            `select coalesce(sum(octet_length(row_to_json(t)::text)),0)::text as bytes from ${table} t where workspace_id=$1`,
            [actor.workspaceId],
          );
          bytes += Number(size.rows[0]!.bytes);
          if (bytes > deps.config.EXPORT_MAX_BYTES)
            throw new ForbiddenError(
              'Workspace export exceeds the synchronous size limit; contact the operator for an offline export',
            );
          const rows = await client.query(`select * from ${table} where workspace_id=$1`, [
            actor.workspaceId,
          ]);
          data[table] = rows.rows;
        }
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
      return reply
        .header('Cache-Control', 'no-store')
        .header('Content-Disposition', 'attachment; filename="workspace-export.json"')
        .send({
          workspaceId: actor.workspaceId,
          exportedAt: new Date().toISOString(),
          meetings: results.rows,
          data,
        });
    },
  );
  done();
};
