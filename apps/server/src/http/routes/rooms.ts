import { z } from 'zod';
import {
  meetingParamsSchema,
  roomMessageRequestSchema,
  roomMessageListSchema,
  roomStartSchema,
  roomJoinSchema,
  roomTokenSchema,
  roomViewSchema,
  roomAudioDiagnosticSchema,
} from '@meeting-hub/contracts';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { workspaceActorOf } from '../../modules/auth';
import type { ApiDeps } from '../../deps';
import { ForbiddenError } from '../../lib/errors';
import { problems, WORKSPACE_ERRORS } from './problems';

export const roomRoutes: FastifyPluginCallbackZod<{ deps: ApiDeps }> = (app, { deps }, done) => {
  app.addHook('onSend', (_req, reply, payload, sent) => {
    if (_req.url === '/v1/rooms/webhook')
      deps.logger.info({ statusCode: reply.statusCode }, 'LiveKit webhook response');
    reply.header('Cache-Control', 'no-store');
    sent(null, payload);
  });
  const config = {
    access: {
      kind: 'workspace',
      action: 'meeting.read',
      workspaceFrom: 'meeting',
      flag: 'rooms.enabled',
    },
  } as const;
  const schema = {
    params: meetingParamsSchema,
    response: { 200: roomViewSchema, ...problems(...WORKSPACE_ERRORS, 409) },
  };
  app.get('/v1/meetings/:id/room', { config, schema }, (req) =>
    deps.rooms.view(workspaceActorOf(req), req.params.id),
  );
  app.post(
    '/v1/meetings/:id/room/start',
    { config, schema: { ...schema, body: roomStartSchema } },
    (req) => deps.rooms.start(workspaceActorOf(req), req.params.id, req.body.recordingEnabled),
  );
  app.post(
    '/v1/meetings/:id/room/wait',
    {
      config: { ...config, access: { ...config.access, action: 'meeting.update' } },
      schema: {
        params: meetingParamsSchema,
        response: { 200: z.object({ waiting: z.boolean() }) },
      },
    },
    async (req) => {
      const actor = workspaceActorOf(req);
      const view = await deps.rooms.view(actor, req.params.id);
      if (!view.canHost) throw new ForbiddenError('Only the host can request a room');
      await deps.redis.set(
        `meeting-hub:room-wait:${req.params.id}:${actor.userId}`,
        '1',
        'EX',
        1800,
      );
      return { waiting: true };
    },
  );
  app.get(
    '/v1/meetings/:id/capacity',
    {
      config: {
        access: {
          kind: 'workspace',
          action: 'meeting.read',
          workspaceFrom: 'meeting',
        },
      },
      schema: {
        params: meetingParamsSchema,
        response: {
          200: z.object({
            live: z.boolean(),
            busy: z.boolean(),
            waiting: z.boolean(),
            maxRooms: z.number(),
            maxParticipants: z.number(),
            monthlyMinutes: z.number(),
            maxUploadBytes: z.number(),
          }),
        },
      },
    },
    async (req) => {
      const actor = workspaceActorOf(req);
      const live = await deps.db.pool.query<{ count: number }>(
        'select count(*)::int as count from room_sessions where ended_at is null',
      );
      return {
        live: live.rows[0]!.count > 0,
        busy: live.rows[0]!.count >= deps.config.MAX_CONCURRENT_ROOMS,
        waiting: !!(await deps.redis.get(`meeting-hub:room-wait:${req.params.id}:${actor.userId}`)),
        maxRooms: deps.config.MAX_CONCURRENT_ROOMS,
        maxParticipants: deps.config.MAX_PARTICIPANTS_PER_ROOM,
        monthlyMinutes: deps.config.WORKSPACE_MONTHLY_MINUTES,
        maxUploadBytes: deps.config.MAX_UPLOAD_BYTES,
      };
    },
  );
  app.post(
    '/v1/meetings/:id/room/join',
    {
      config,
      schema: {
        ...schema,
        body: roomJoinSchema,
        response: { 200: roomTokenSchema, ...problems(...WORKSPACE_ERRORS, 409) },
      },
    },
    (req) => deps.rooms.join(workspaceActorOf(req), req.params.id, req.body.consentAcknowledged),
  );
  app.post('/v1/meetings/:id/room/end', { config, schema }, (req) =>
    deps.rooms.end(workspaceActorOf(req), req.params.id),
  );
  app.post(
    '/v1/meetings/:id/room/audio-diagnostics',
    {
      config,
      schema: {
        params: meetingParamsSchema,
        body: roomAudioDiagnosticSchema,
        response: { 204: z.null(), ...problems(...WORKSPACE_ERRORS) },
      },
    },
    async (req, reply) => {
      await deps.rooms.reportAudioDiagnostics(workspaceActorOf(req), req.params.id, req.body);
      return reply.code(204).send(null);
    },
  );
  app.get(
    '/v1/meetings/:id/room/chat',
    {
      config,
      schema: {
        params: meetingParamsSchema,
        response: { 200: roomMessageListSchema, ...problems(...WORKSPACE_ERRORS) },
      },
    },
    (req) => deps.rooms.messages(workspaceActorOf(req), req.params.id),
  );
  app.post(
    '/v1/meetings/:id/room/chat',
    {
      config,
      schema: {
        params: meetingParamsSchema,
        body: roomMessageRequestSchema,
        response: { 204: z.null(), ...problems(...WORKSPACE_ERRORS) },
      },
    },
    async (req, reply) => {
      await deps.rooms.saveMessage(workspaceActorOf(req), req.params.id, req.body);
      return reply.code(204).send(null);
    },
  );
  app.register((webhook, _options, registered) => {
    webhook.addContentTypeParser(
      'application/webhook+json',
      { parseAs: 'string' },
      (_req, body, cb) => cb(null, body),
    );
    webhook.post(
      '/v1/rooms/webhook',
      { config: { access: { kind: 'public' } }, logLevel: 'silent' },
      async (req, reply) => {
        await deps.rooms.webhook(
          typeof req.body === 'string' ? req.body : '',
          req.headers.authorization ?? '',
          (workspaceId) => deps.flags.isEnabled('rooms.enabled', { workspaceId }),
        );
        deps.logger.info({ signatureVerified: true, statusCode: 200 }, 'LiveKit webhook accepted');
        return reply.status(200).send();
      },
    );
    registered();
  });
  done();
};
