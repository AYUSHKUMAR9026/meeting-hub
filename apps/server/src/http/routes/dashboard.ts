import {
  workspaceParamsSchema,
  progressQuerySchema,
  dashboardSchema,
  weeklySummarySchema,
  categoriesSchema,
  categorySchema,
  categoryInputSchema,
  categoryParamsSchema,
} from '@meeting-hub/contracts';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { ApiDeps } from '../../deps';
import { workspaceActorOf } from '../../modules/auth';
import { problems, WORKSPACE_ERRORS } from './problems';

const access = { kind: 'workspace', action: 'workspace.read' } as const;
const manage = { kind: 'workspace', action: 'workspace.update' } as const;
const errors = problems(...WORKSPACE_ERRORS);
export const dashboardRoutes: FastifyPluginCallbackZod<{ deps: ApiDeps }> = (
  app,
  { deps },
  done,
) => {
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
  });
  app.get(
    '/v1/workspaces/:wid/dashboard',
    {
      config: { access },
      schema: {
        tags: ['progress'],
        params: workspaceParamsSchema,
        querystring: progressQuerySchema,
        response: { 200: dashboardSchema, ...errors },
      },
    },
    (req) => deps.dashboard.read(workspaceActorOf(req), req.query),
  );
  app.post(
    '/v1/workspaces/:wid/dashboard/summary/refresh',
    {
      config: { access, rateLimit: { max: 3, timeWindow: '1 minute' } },
      schema: {
        tags: ['progress'],
        params: workspaceParamsSchema,
        response: { 200: weeklySummarySchema, ...errors },
      },
    },
    async (req) =>
      (await deps.dashboard.read(workspaceActorOf(req), progressQuerySchema.parse({}), true))
        .summary,
  );
  app.get(
    '/v1/workspaces/:wid/categories',
    {
      config: { access },
      schema: {
        tags: ['progress'],
        params: workspaceParamsSchema,
        response: { 200: categoriesSchema, ...errors },
      },
    },
    (req) => deps.categories.list(workspaceActorOf(req)),
  );
  app.post(
    '/v1/workspaces/:wid/categories',
    {
      config: { access: manage },
      schema: {
        tags: ['progress'],
        params: workspaceParamsSchema,
        body: categoryInputSchema,
        response: { 201: categorySchema, ...errors },
      },
    },
    async (req, reply) =>
      reply.code(201).send(await deps.categories.save(workspaceActorOf(req), req.body)),
  );
  app.patch(
    '/v1/workspaces/:wid/categories/:key',
    {
      config: { access: manage },
      schema: {
        tags: ['progress'],
        params: categoryParamsSchema,
        body: categoryInputSchema,
        response: { 200: categorySchema, ...errors },
      },
    },
    (req) => deps.categories.save(workspaceActorOf(req), req.body, req.params.key),
  );
  app.delete(
    '/v1/workspaces/:wid/categories/:key',
    {
      config: { access: manage },
      schema: {
        tags: ['progress'],
        params: categoryParamsSchema,
        response: { 204: z.null(), ...errors },
      },
    },
    async (req, reply) => {
      await deps.categories.remove(workspaceActorOf(req), req.params.key);
      return reply.code(204).send(null);
    },
  );
  done();
};
