import { readinessSchema, workspaceParamsSchema } from '@meeting-hub/contracts';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import type { ApiDeps } from '../../deps';
import { workspaceActorOf } from '../../modules/auth';
import { problems, WORKSPACE_ERRORS } from './problems';
import { activeEmailTransport } from '../../lib/mailer';
import { activeProviders } from '../../lib/generation';

export const readinessRoutes: FastifyPluginCallbackZod<{ deps: ApiDeps }> = (
  app,
  { deps },
  done,
) => {
  app.get(
    '/v1/workspaces/:wid/readiness',
    {
      config: { access: { kind: 'workspace', action: 'workspace.update' } },
      schema: {
        tags: ['system'],
        params: workspaceParamsSchema,
        response: { 200: readinessSchema, ...problems(...WORKSPACE_ERRORS) },
      },
    },
    async (req) => {
      const workspace = await deps.workspaces.get(workspaceActorOf(req));
      const config = deps.config;
      const selected = activeProviders(config);
      const rawWorker = await deps.redis.get('meeting-hub:active-providers');
      let worker: ReturnType<typeof activeProviders> | null = null;
      try {
        worker = rawWorker ? (JSON.parse(rawWorker) as ReturnType<typeof activeProviders>) : null;
      } catch {
        /* Expired or invalid heartbeat: report unavailable. */
      }
      const checks = [
        ['Rooms', 'rooms.enabled'],
        ['Transcription', 'transcription.enabled'],
        ['Analysis', 'analysis.enabled'],
        ['Exports', 'exports.enabled'],
        ['Review', 'review.enabled'],
        ['Progress', 'progress.enabled'],
        ['Invitations', 'workspaces.invitations'],
        ['Processing', 'pipeline.media'],
      ] as const;
      const [roomReachable, smtpReachable] = await Promise.allSettled([
        config.ROOM_PROVIDER === 'fake'
          ? Promise.resolve()
          : fetch(config.LIVEKIT_URL, { signal: AbortSignal.timeout(2000) }).then((r) => {
              if (!r.ok) throw new Error('unreachable');
            }),
        deps.mailer.verify?.() ?? Promise.resolve(),
      ]);
      const features = await Promise.all(
        checks.map(async ([name, flag]) => {
          let reason = '';
          let fix: 'settings' | 'environment' = 'environment';
          if (!(await deps.flags.isEnabled(flag, { workspaceId: workspace.id })))
            return { name, state: 'off' as const, reason: `Feature flag ${flag} is off.`, fix };
          if (name === 'Rooms') {
            if (
              config.ROOM_PROVIDER === 'livekit' &&
              (!config.LIVEKIT_API_KEY || !config.LIVEKIT_API_SECRET)
            )
              reason = 'LiveKit credentials are missing.';
            else if (roomReachable.status === 'rejected') reason = 'LiveKit is unreachable.';
          }
          if (name === 'Invitations' && smtpReachable.status === 'rejected')
            reason = 'Mailpit / SMTP is unreachable.';
          const provider =
            name === 'Transcription'
              ? config.TRANSCRIPTION_PROVIDER
              : name === 'Analysis'
                ? config.LLM_PROVIDER
                : null;
          if (provider && worker) {
            const apiProvider = name === 'Transcription' ? selected.transcription : selected.llm;
            const workerProvider = name === 'Transcription' ? worker.transcription : worker.llm;
            if (
              apiProvider.provider !== workerProvider.provider ||
              apiProvider.model !== workerProvider.model
            )
              reason =
                'API and worker provider settings differ. Restart both with the same environment.';
          }
          if (provider && provider !== 'fake') {
            if (provider === 'groq' && !config.GROQ_API_KEY) reason = 'GROQ_API_KEY is missing.';
            else if (provider === 'gemini' && !config.GEMINI_API_KEY)
              reason = 'GEMINI_API_KEY is missing.';
            else if (!workspace.settings.externalAiEnabled) {
              reason = 'Allow external AI processing is off.';
              fix = 'settings';
            }
          }
          return {
            name,
            state: reason ? ('misconfigured' as const) : ('ready' as const),
            reason:
              (provider
                ? `${name === 'Transcription' ? selected.transcription.provider + ' (' + selected.transcription.model + ')' : selected.llm.provider + ' (' + selected.llm.model + ')'}; worker: ${worker ? (name === 'Transcription' ? worker.transcription.provider + ' (' + worker.transcription.model + ')' : worker.llm.provider + ' (' + worker.llm.model + ')') : 'unavailable'}. `
                : '') +
              (reason ||
                (provider === 'fake'
                  ? 'TEST DATA (fake provider); no external requests.'
                  : 'Configured and reachable.')),
            fix: reason ? fix : null,
          };
        }),
      );
      const publicUrl = new URL(config.PUBLIC_WEB_URL ?? config.WEB_ORIGIN);
      const transport = activeEmailTransport(config);
      const email = {
        name: 'Email',
        state:
          smtpReachable.status === 'rejected' || transport !== 'smtp'
            ? ('misconfigured' as const)
            : ('ready' as const),
        reason:
          `Transport: ${transport}. Sender: ${config.EMAIL_FROM ?? config.MAIL_FROM}.` +
          (transport === 'mailpit'
            ? ' Captured by local Mailpit; not delivered to a real inbox.'
            : transport === 'log'
              ? ' Logging transport does not deliver email.'
              : '') +
          (['localhost', '127.0.0.1', '[::1]'].includes(publicUrl.hostname)
            ? ' Invitation links only open on this computer.'
            : ''),
        fix:
          smtpReachable.status === 'rejected' || transport !== 'smtp'
            ? ('environment' as const)
            : null,
      };
      return { features: [...features, email] };
    },
  );
  done();
};
