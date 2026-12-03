import { recordEmailFailure } from '../../lib/mailer';
import {
  account,
  and,
  eq,
  gt,
  invitation,
  member,
  organization as organizationTable,
  session,
  user,
  verification,
} from '@meeting-hub/db';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware, getSessionFromCtx, isAPIError } from 'better-auth/api';
import { organization } from 'better-auth/plugins';

import type { Config } from '../../lib/config';
import type { Database } from '../../lib/db';
import type { Logger } from '../../lib/logger';
import type { Mailer, MailMessage } from '../../lib/mailer';
import type { Redis } from '../../lib/redis';
import type { AuditService } from '../audit';
import { accessControl, accessControlRoles } from './authorization/access-control';
import { invitationEmail, passwordResetEmail, verificationEmail } from './emails';

export const AUTH_BASE_PATH = '/api/auth';
const INVITATION_TTL_SECONDS = 7 * 24 * 60 * 60;

export interface AuthDeps {
  config: Pick<
    Config,
    | 'NODE_ENV'
    | 'WEB_ORIGIN'
    | 'PUBLIC_WEB_URL'
    | 'BETTER_AUTH_SECRET'
    | 'BETTER_AUTH_URL'
    | 'GOOGLE_CLIENT_ID'
    | 'GOOGLE_CLIENT_SECRET'
    | 'RATE_LIMIT_ENABLED'
    | 'SIGNUP_MODE'
    | 'EMAIL_DAILY_LIMIT'
  >;
  db: Database;
  redis: Redis;
  mailer: Mailer;
  audit: AuditService;
  logger: Logger;
}

/** Better Auth rate-limit storage on Redis: one atomic INCR + EXPIRE per request, fails open. */
function redisRateLimitStorage(redis: Redis, logger: Logger) {
  return {
    async consume(key: string, rule: { window: number; max: number }) {
      try {
        const redisKey = `rl:auth:${key}`;
        const result = await redis
          .multi()
          .incr(redisKey)
          .expire(redisKey, rule.window, 'NX')
          .ttl(redisKey)
          .exec();
        const count = Number(result?.[0]?.[1] ?? 0);
        const ttl = Number(result?.[2]?.[1] ?? rule.window);
        return count <= rule.max
          ? { allowed: true, retryAfter: null }
          : { allowed: false, retryAfter: Math.max(ttl, 1) };
      } catch (err) {
        logger.warn({ err }, 'auth rate-limit storage unavailable; allowing request');
        return { allowed: true, retryAfter: null };
      }
    },
  };
}

export function createAuth(deps: AuthDeps) {
  const { config, mailer, audit } = deps;
  const logger = deps.logger.child({ module: 'auth' });
  const isProduction = config.NODE_ENV === 'production';
  const ensureSignupAllowed = async (email: string) => {
    const mode = config.SIGNUP_MODE;
    if (mode === 'closed')
      throw new APIError('FORBIDDEN', { message: 'Account registration is closed' });
    if (mode === 'invite_only') {
      const [invited] = await deps.db
        .select({ id: invitation.id })
        .from(invitation)
        .where(
          and(
            eq(invitation.email, email.toLowerCase()),
            eq(invitation.status, 'pending'),
            gt(invitation.expiresAt, new Date()),
          ),
        )
        .limit(1);
      if (!invited)
        throw new APIError('FORBIDDEN', {
          message: 'An invitation is required to create an account',
        });
    }
  };
  const webUrl = (path: string) =>
    new URL(path, config.PUBLIC_WEB_URL ?? config.WEB_ORIGIN).toString();

  // Await delivery so callers never claim that a failed message was sent.
  const sendEmail = async (message: MailMessage, _kind: string): Promise<void> => {
    try {
      if (config.RATE_LIMIT_ENABLED) {
        const day = new Date().toISOString().slice(0, 10);
        const count = await deps.redis.incr('meeting-hub:email:' + day);
        await deps.redis.expire('meeting-hub:email:' + day, 172800, 'NX');
        if (count > config.EMAIL_DAILY_LIMIT) throw new Error('Daily email limit reached');
      }
      await mailer.send(message);
    } catch {
      recordEmailFailure();
      throw new APIError('SERVICE_UNAVAILABLE', { message: 'Email could not be sent' });
    }
  };

  const googleConfigured = Boolean(config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET);

  const options = {
    appName: 'Meeting Hub',
    baseURL: config.BETTER_AUTH_URL,
    basePath: AUTH_BASE_PATH,
    secret: config.BETTER_AUTH_SECRET,
    trustedOrigins: [
      ...new Set([
        config.WEB_ORIGIN,
        new URL(config.BETTER_AUTH_URL).origin,
        ...(config.PUBLIC_WEB_URL ? [config.PUBLIC_WEB_URL] : []),
      ]),
    ],
    telemetry: { enabled: false },
    logger: {
      level: isProduction ? 'warn' : 'info',
      log: (level, message, ...args) => {
        logger[level]({ args: args.length ? args : undefined }, message);
      },
    },
    database: drizzleAdapter(deps.db, {
      provider: 'pg',
      schema: {
        user,
        session,
        account,
        verification,
        organization: organizationTable,
        member,
        invitation,
      },
    }),
    advanced: {
      // Better Auth omits the id on insert; Postgres fills it with uuidv7() (ADR 0002).
      database: { generateId: 'uuid' },
      cookiePrefix: 'mh',
      useSecureCookies: isProduction,
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax', secure: isProduction },
      // The API is only reachable through the web app's proxy, which sets X-Forwarded-For.
      ipAddress: { ipAddressHeaders: ['x-forwarded-for'] },
    },
    session: {
      // Read the session from Postgres on every request so revocation is immediate.
      cookieCache: { enabled: false },
    },
    user: {
      deleteUser: {
        enabled: true,
        beforeDelete: async (candidate) => {
          const [owned] = await deps.db
            .select({ id: member.id })
            .from(member)
            .where(and(eq(member.userId, candidate.id), eq(member.role, 'owner')))
            .limit(1);
          if (owned)
            throw new APIError('FORBIDDEN', {
              message: 'Transfer ownership or delete your workspaces before deleting your account',
            });
        },
      },
    },
    rateLimit: {
      enabled: config.RATE_LIMIT_ENABLED,
      window: 60,
      max: 100,
      customRules: {
        '/send-verification-email': { window: 60, max: 3 },
        '/request-password-reset': { window: 60, max: 3 },
        '/sign-up/email': { window: 60, max: 3 },
      },
      customStorage: redisRateLimitStorage(deps.redis, logger),
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: ({ user: u, url }) =>
        sendEmail(passwordResetEmail(u.email, url), 'password_reset'),
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: ({ user: u, url }) =>
        sendEmail(verificationEmail(u.email, url), 'verification'),
    },
    socialProviders: googleConfigured
      ? {
          google: {
            clientId: config.GOOGLE_CLIENT_ID!,
            clientSecret: config.GOOGLE_CLIENT_SECRET!,
          },
        }
      : {},
    plugins: [
      organization({
        ac: accessControl,
        roles: accessControlRoles,
        creatorRole: 'owner',
        teams: { enabled: false },
        invitationExpiresIn: INVITATION_TTL_SECONDS,
        cancelPendingInvitationsOnReInvite: true,
        requireEmailVerificationOnInvitation: true,
        sendInvitationEmail: (data) =>
          sendEmail(
            invitationEmail(data.email, webUrl(`/accept-invitation/${data.id}`), {
              workspaceName: data.organization.name,
              inviterName: data.inviter.user.name,
              role: data.role,
            }),
            'invitation',
          ),
      }),
    ],
    databaseHooks: {
      user: {
        create: {
          before: async (candidate) => {
            const mode = config.SIGNUP_MODE ?? (isProduction ? 'invite_only' : 'open');
            if (mode === 'closed')
              throw new APIError('FORBIDDEN', { message: 'Account registration is closed' });
            if (mode === 'invite_only') {
              const [invited] = await deps.db
                .select({ id: invitation.id })
                .from(invitation)
                .where(
                  and(
                    eq(invitation.email, candidate.email.toLowerCase()),
                    eq(invitation.status, 'pending'),
                    gt(invitation.expiresAt, new Date()),
                  ),
                )
                .limit(1);
              if (!invited)
                throw new APIError('FORBIDDEN', {
                  message: 'An invitation is required to create an account',
                });
            }
            return { data: candidate };
          },
        },
      },
      session: {
        create: {
          // Every sign-in method (password, email verification, OAuth) ends in a new session.
          after: async (s, ctx) => {
            await audit.record({
              action: 'auth.sign_in',
              actorUserId: s.userId,
              target: { type: 'user', id: s.userId },
              metadata: { via: ctx?.path ?? 'unknown' },
              origin: { ip: s.ipAddress ?? null, userAgent: s.userAgent ?? null },
            });
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const signupBody = ctx.body as { email?: unknown } | undefined;
        if (ctx.path === '/sign-up/email' && typeof signupBody?.email === 'string')
          await ensureSignupAllowed(signupBody.email);
        if (ctx.path !== '/sign-out') return;
        const current = await getSessionFromCtx(ctx);
        if (!current) return;
        await audit.record({
          action: 'auth.sign_out',
          actorUserId: current.user.id,
          target: { type: 'user', id: current.user.id },
          origin: { ip: current.session.ipAddress, userAgent: current.session.userAgent },
        });
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/sign-in/email') return;
        const returned = ctx.context.returned;
        if (!isAPIError(returned)) return;
        const body = ctx.body as { email?: unknown } | undefined;
        await audit.record({
          action: 'auth.sign_in_failed',
          metadata: {
            email: typeof body?.email === 'string' ? body.email.toLowerCase() : null,
            reason: (returned.body as { code?: string } | undefined)?.code ?? returned.status,
          },
          origin: {
            ip: ctx.request?.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null,
            userAgent: ctx.request?.headers.get('user-agent') ?? null,
          },
        });
      }),
    },
  } satisfies BetterAuthOptions;

  return betterAuth(options);
}

export type Auth = ReturnType<typeof createAuth>;
