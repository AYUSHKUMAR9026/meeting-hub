import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { z } from 'zod';

const booleanString = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const positiveInt = z.coerce.number().int().positive();

const MiB = 1024 * 1024;
/** S3 limits for multipart parts (every part but the last must be at least 5 MiB). */
const MIN_PART_SIZE = 5 * MiB;
const MAX_PART_SIZE = 5 * 1024 * MiB;
const developmentFingerprints = new Set([
  'a8ae6e6ee929abea3afcfc5258c8ccd6f85273e0d4626d26c7279f3250f77c8e',
  '408f3f6c85f213ebd78673f68683cbf385b989f389b18507ced782664be10fd6',
]);

/** Parses "flag.a=true,flag.b=false" into a record. Throws a descriptive message on bad input. */
export function parseFlagOverrides(raw: string): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  const entries = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const entry of entries) {
    const match = /^([A-Za-z0-9._-]+)=(true|false)$/.exec(entry);
    if (!match) {
      throw new Error(`invalid entry "${entry}" (expected "<flag.key>=true|false")`);
    }
    result[match[1]!] = match[2] === 'true';
  }
  return result;
}

export const configSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    API_HOST: z.string().min(1).default('0.0.0.0'),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    WEB_ORIGIN: z.url(),
    SHUTDOWN_TIMEOUT_MS: positiveInt.default(10_000),
    ROOM_PROVIDER: z.enum(['livekit', 'fake']).default('fake'),
    MAX_CONCURRENT_ROOMS: positiveInt.max(100).default(1),
    MAX_PARTICIPANTS_PER_ROOM: positiveInt.max(100).default(4),
    HEAVY_JOB_CONCURRENCY: positiveInt.max(16).default(1),
    WORKSPACE_MONTHLY_MINUTES: positiveInt.default(600),
    SIGNUP_MODE: z.enum(['open', 'invite_only', 'closed']).default('invite_only'),
    EMAIL_DAILY_LIMIT: positiveInt.max(300).default(250),
    BODY_LIMIT_BYTES: positiveInt.default(1048576),
    OPS_ADMIN_USER_IDS: z.string().default(''),
    LIVEKIT_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:7880'),
    LIVEKIT_PUBLIC_URL: z.url({ protocol: /^wss?$/ }).default('ws://localhost:7880'),
    LIVEKIT_API_KEY: z.string().min(1).optional(),
    LIVEKIT_API_SECRET: z.string().min(32).optional(),
    ROOM_MAX_PARTICIPANTS: positiveInt.default(12),
    ROOM_MAX_MINUTES: positiveInt.default(60),
    ROOM_EMPTY_TIMEOUT_SECONDS: positiveInt.default(60),
    ROOM_WORKSPACE_LIMIT: positiveInt.default(3),
    LIVEKIT_EGRESS_S3_ENDPOINT: z.url().optional(),

    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/, error: 'must be a postgres:// URL' }),
    DATABASE_POOL_MAX: positiveInt.default(10),

    QUEUE_PREFIX: z
      .string()
      .regex(/^[a-zA-Z0-9_-]+$/)
      .default('bull'),
    REDIS_URL: z.url({ protocol: /^rediss?$/, error: 'must be a redis:// or rediss:// URL' }),

    S3_ENDPOINT: z.url().optional(),
    S3_REGION: z.string().min(1),
    S3_BUCKET: z.string().min(3),
    S3_ACCESS_KEY_ID: z.string().min(1),
    S3_SECRET_ACCESS_KEY: z.string().min(1),
    S3_FORCE_PATH_STYLE: booleanString.default(true),
    // Endpoint baked into presigned URLs; must be reachable from browsers (defaults to S3_ENDPOINT).
    S3_PUBLIC_ENDPOINT: z.url().optional(),

    // Direct-to-storage uploads (ADR 0003).
    UPLOAD_PART_SIZE_BYTES: positiveInt
      .min(MIN_PART_SIZE, 'must be at least 5 MiB (S3 minimum)')
      .max(MAX_PART_SIZE)
      .default(16 * MiB),
    UPLOAD_URL_TTL_SECONDS: positiveInt
      .min(60)
      .max(7 * 24 * 3600)
      .default(15 * 60),
    UPLOAD_URL_BATCH_SIZE: positiveInt.max(100).default(10),
    MAX_UPLOAD_BYTES: positiveInt.max(5 * 1024 ** 4).default(2 * 1024 * MiB),
    RECORDING_TEMP_TTL_HOURS: positiveInt.max(48).default(48),
    UPLOAD_STALE_AFTER_HOURS: positiveInt.max(24 * 30).default(24),
    DOWNLOAD_URL_TTL_SECONDS: positiveInt
      .min(10)
      .max(3600)
      .default(5 * 60),

    FEATURE_FLAGS_OVERRIDE: z
      .string()
      .default('')
      .transform((raw, ctx) => {
        try {
          return parseFlagOverrides(raw);
        } catch (err) {
          ctx.addIssue({ code: 'custom', message: (err as Error).message });
          return z.NEVER;
        }
      }),
    FEATURE_FLAGS_CACHE_TTL_MS: z.coerce.number().int().min(0).default(5_000),

    WORKER_CONCURRENCY: positiveInt.default(5),
    HEARTBEAT_INTERVAL_MS: positiveInt.default(60_000),

    // Processing pipeline and media preparation (ADR 0004).
    FFMPEG_PATH: z.string().min(1).default('ffmpeg'),
    FFPROBE_PATH: z.string().min(1).default('ffprobe'),
    FFMPEG_THREADS: positiveInt.max(64).default(2),
    MEDIA_CONCURRENCY: positiveInt.max(256).default(() => availableParallelism()),
    MEDIA_TMP_DIR: z
      .string()
      .min(1)
      .default(() => tmpdir()),
    DEBUG_KEEP_AUDIO_MINUTES: z.coerce.number().int().min(0).max(60).default(0),
    MAX_DURATION_SECONDS: positiveInt.max(24 * 3600).default(3 * 3600),
    MEDIA_URL_TTL_SECONDS: positiveInt
      .min(60)
      .max(12 * 3600)
      .default(15 * 60),
    OUTBOX_POLL_INTERVAL_MS: positiveInt.min(50).default(1_000),
    PUBLIC_WEB_URL: z
      .url({ protocol: /^https?$/ })
      .refine((url) => new URL(url).origin === url.replace(/\/$/, ''), 'Expected an HTTP(S) origin')
      .optional(),
    EXPORT_MAX_BYTES: positiveInt
      .min(1024)
      .max(25 * MiB)
      .default(8 * MiB),
    SHARE_MAX_DAYS: positiveInt.max(90).default(90),
    LLM_PROVIDER: z.enum(['gemini', 'groq', 'anthropic', 'fake']).default('fake'),
    ANALYSIS_MIN_WORDS: z.coerce.number().int().min(1).default(20),
    LLM_FALLBACK_PROVIDER: z.enum(['gemini', 'groq']).optional(),
    GROQ_API_KEY: z.string().trim().min(1).optional(),
    GEMINI_API_KEY: z.string().trim().min(1).optional(),
    GROQ_STT_MODEL: z
      .enum(['whisper-large-v3-turbo', 'whisper-large-v3'])
      .default('whisper-large-v3-turbo'),
    GEMINI_MODEL: z
      .string()
      .regex(/^[a-zA-Z0-9._-]+$/)
      .default('gemini-3.5-flash-lite'),
    GROQ_LLM_MODEL: z
      .string()
      .regex(/^[a-zA-Z0-9/._-]+$/)
      .default('openai/gpt-oss-20b'),
    GEMINI_RPM: positiveInt.default(1),
    GEMINI_RPD: positiveInt.default(20),
    GEMINI_TPM: positiveInt.min(4096).default(32000),
    GEMINI_CONTEXT_TOKENS: positiveInt.default(1048576),
    GROQ_LLM_RPM: positiveInt.default(30),
    GROQ_LLM_RPD: positiveInt.default(1000),
    GROQ_LLM_TPM: positiveInt.min(4096).default(8000),
    GROQ_LLM_TPD: positiveInt.default(200000),
    GROQ_LLM_CONTEXT_TOKENS: positiveInt.default(131072),
    TRANSCRIPTION_QUOTA_SECONDS_PER_HOUR: positiveInt.min(10).default(7200),
    TRANSCRIPTION_QUOTA_SECONDS_PER_DAY: positiveInt.min(10).default(28800),
    GROQ_STT_RPM: positiveInt.default(20),
    GROQ_STT_RPD: positiveInt.default(2000),
    ANTHROPIC_API_KEY: z.string().trim().min(1).optional(),
    LLM_MODEL: z.string().trim().min(1).max(200).default('claude-sonnet-4-6'),
    ANALYSIS_MAX_INPUT_TOKENS: positiveInt.min(1000).max(1000000).default(160000),
    TRANSCRIPTION_PROVIDER: z.enum(['groq', 'assemblyai', 'fake']).default('fake'),
    ASSEMBLYAI_API_KEY: z.string().trim().min(1).optional(),
    TRANSCRIPTION_MAX_DURATION_SECONDS: positiveInt.max(36_000).default(10_800),
    PROCESSING_SWEEP_INTERVAL_MS: positiveInt.min(1_000).default(60_000),
    SSE_HEARTBEAT_MS: positiveInt.min(100).default(15_000),

    BETTER_AUTH_SECRET: z.string().min(32, 'must be at least 32 characters'),
    // Public origin the browser uses: the web app, which proxies /api/auth/* to this API.
    BETTER_AUTH_URL: z.url(),
    GOOGLE_CLIENT_ID: z.string().min(1).optional(),
    GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),

    EMAIL_TRANSPORT: z.enum(['smtp', 'mailpit', 'log']).optional(),
    EMAIL_FROM: z.string().min(3).optional(),
    SMTP_PASS: z.string().min(1).optional(),
    SMTP_HOST: z.string().min(1).optional(),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_SECURE: booleanString.default(false),
    SMTP_USER: z.string().min(1).optional(),
    SMTP_PASSWORD: z.string().min(1).optional(),
    MAIL_FROM: z.string().min(3).default('Meeting Hub <no-reply@meeting-hub.local>'),

    RATE_LIMIT_ENABLED: booleanString.default(true),
    // Proxies in front of the API whose X-Forwarded-For entries we trust (the web app = 1).
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(1),
  })
  .superRefine((c, ctx) => {
    if (c.NODE_ENV === 'production') {
      const reject = (key: string, message: string) =>
        ctx.addIssue({ code: 'custom', path: [key], message });
      if (c.FEATURE_FLAGS_OVERRIDE['transcription.per_track_speakers'] !== true)
        reject(
          'FEATURE_FLAGS_OVERRIDE',
          'production requires transcription.per_track_speakers=true',
        );
      for (const key of [
        'BETTER_AUTH_SECRET',
        'LIVEKIT_API_SECRET',
        'S3_SECRET_ACCESS_KEY',
      ] as const) {
        const value = c[key] ?? '';
        if (
          value.length < 32 ||
          new Set(value).size < 12 ||
          /development|meeting.hub|change.?me|example|test.?secret/i.test(value) ||
          developmentFingerprints.has(createHash('sha256').update(value).digest('hex'))
        )
          reject(key, 'must be a strong generated production secret');
      }
      if (
        !c.LIVEKIT_API_KEY ||
        c.LIVEKIT_API_KEY.length < 16 ||
        /dev|meetinghub/i.test(c.LIVEKIT_API_KEY)
      )
        reject('LIVEKIT_API_KEY', 'must be a generated production key');
      for (const key of [
        'WEB_ORIGIN',
        'BETTER_AUTH_URL',
        'PUBLIC_WEB_URL',
        'LIVEKIT_PUBLIC_URL',
        'S3_PUBLIC_ENDPOINT',
      ] as const) {
        const value = c[key];
        if (
          !value ||
          !['https:', 'wss:'].includes(new URL(value).protocol) ||
          /localhost|127\.0\.0\.1|\[::1\]/i.test(new URL(value).hostname)
        )
          reject(key, 'must be a public HTTPS/WSS URL');
      }
      if (c.PUBLIC_WEB_URL !== c.WEB_ORIGIN || c.BETTER_AUTH_URL !== c.WEB_ORIGIN)
        reject('WEB_ORIGIN', 'public auth and web origins must match');
      if (
        c.ROOM_PROVIDER !== 'livekit' ||
        c.TRANSCRIPTION_PROVIDER !== 'groq' ||
        !['gemini', 'groq'].includes(c.LLM_PROVIDER)
      )
        reject('ROOM_PROVIDER', 'production requires LiveKit and free real AI providers');
      if (
        c.EMAIL_TRANSPORT !== 'smtp' ||
        !c.SMTP_USER ||
        !(c.SMTP_PASS || c.SMTP_PASSWORD) ||
        c.SMTP_HOST === 'smtp.gmail.com'
      )
        reject('EMAIL_TRANSPORT', 'production requires authenticated SMTP; Gmail is testing only');
      if (!c.RATE_LIMIT_ENABLED) reject('RATE_LIMIT_ENABLED', 'must be enabled in production');
      if (c.TRUST_PROXY_HOPS !== 1)
        reject('TRUST_PROXY_HOPS', 'production requires one trusted Caddy hop');
      for (const key of ['DATABASE_URL', 'REDIS_URL'] as const) {
        const password = decodeURIComponent(new URL(c[key]).password);
        if (password.length < 32 || new Set(password).size < 12)
          reject(key, 'requires a strong generated password');
      }
      if (c.S3_ACCESS_KEY_ID.length < 20 || /^GK0123456789abcdef/i.test(c.S3_ACCESS_KEY_ID))
        reject('S3_ACCESS_KEY_ID', 'requires a generated production access key');
      for (const [provider, key] of [
        ['groq', 'GROQ_API_KEY'],
        ['gemini', 'GEMINI_API_KEY'],
      ] as const) {
        if (
          [c.TRANSCRIPTION_PROVIDER, c.LLM_PROVIDER, c.LLM_FALLBACK_PROVIDER].includes(provider) &&
          (c[key]?.length ?? 0) < 20
        )
          reject(key, 'requires a production provider key');
      }
      if (!c.EMAIL_FROM || /@[^>\s]*\.local[>\s]*$/.test(c.EMAIL_FROM))
        reject('EMAIL_FROM', 'requires an approved production sender');
      for (const key of [
        'DATABASE_URL',
        'REDIS_URL',
        'LIVEKIT_URL',
        'S3_ENDPOINT',
        'LIVEKIT_EGRESS_S3_ENDPOINT',
      ] as const) {
        if (c[key] && /localhost|^127\.|^0\.0\.0\.0$|\[::1\]/i.test(new URL(c[key]).hostname))
          reject(key, 'localhost URLs are refused in production');
      }
    }
    if (c.EMAIL_TRANSPORT === 'smtp' && !c.SMTP_HOST)
      ctx.addIssue({
        code: 'custom',
        path: ['SMTP_HOST'],
        message: 'SMTP_HOST is required when EMAIL_TRANSPORT=smtp',
      });
    if (
      c.NODE_ENV === 'production' &&
      (c.EMAIL_TRANSPORT === 'mailpit' ||
        c.EMAIL_TRANSPORT === 'log' ||
        !c.SMTP_HOST ||
        ['localhost', '127.0.0.1'].includes(c.SMTP_HOST))
    )
      ctx.addIssue({
        code: 'custom',
        path: ['EMAIL_TRANSPORT'],
        message: 'Production requires SMTP',
      });
    if (c.NODE_ENV !== 'development' && c.DEBUG_KEEP_AUDIO_MINUTES > 0)
      ctx.addIssue({
        code: 'custom',
        path: ['DEBUG_KEEP_AUDIO_MINUTES'],
        message: 'local audio retention is allowed only in development',
      });
    const selected = [c.LLM_PROVIDER, c.LLM_FALLBACK_PROVIDER, c.TRANSCRIPTION_PROVIDER];
    for (const [provider, key] of [
      ['groq', 'GROQ_API_KEY'],
      ['gemini', 'GEMINI_API_KEY'],
    ] as const) {
      if (c.NODE_ENV !== 'development' && selected.includes(provider) && !c[key])
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: `required for the ${provider} provider`,
        });
    }
    if (c.LLM_FALLBACK_PROVIDER === c.LLM_PROVIDER)
      ctx.addIssue({
        code: 'custom',
        path: ['LLM_FALLBACK_PROVIDER'],
        message: 'must differ from the primary provider',
      });
    if (
      c.NODE_ENV !== 'development' &&
      c.ROOM_PROVIDER === 'livekit' &&
      (!c.LIVEKIT_API_KEY || !c.LIVEKIT_API_SECRET)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['ROOM_PROVIDER'],
        message: 'LiveKit credentials are required',
      });
    }
    if (c.LLM_PROVIDER === 'anthropic' && !c.ANTHROPIC_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['ANTHROPIC_API_KEY'],
        message: 'required for the Anthropic provider',
      });
    }
    if (c.TRANSCRIPTION_PROVIDER === 'assemblyai' && !c.ASSEMBLYAI_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['ASSEMBLYAI_API_KEY'],
        message: 'required for the AssemblyAI provider',
      });
    }
    if (Boolean(c.GOOGLE_CLIENT_ID) !== Boolean(c.GOOGLE_CLIENT_SECRET)) {
      ctx.addIssue({
        code: 'custom',
        path: ['GOOGLE_CLIENT_SECRET'],
        message: 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together',
      });
    }
  });

export type Config = z.infer<typeof configSchema>;

export class ConfigError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid configuration:\n${issues.map((i) => `  - ${i}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

/**
 * Validates the environment and returns a typed, frozen config.
 * Empty strings are treated as unset so `FOO=` in .env falls back to the default.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Readonly<Config> {
  const cleaned = Object.fromEntries(
    Object.entries(env).filter(([, v]) => v !== undefined && v !== ''),
  );
  const selectionIssues: string[] = [];
  if (cleaned.NODE_ENV !== 'test') {
    if (!cleaned.TRANSCRIPTION_PROVIDER) {
      if (cleaned.GROQ_API_KEY) cleaned.TRANSCRIPTION_PROVIDER = 'groq';
      else if (cleaned.ASSEMBLYAI_API_KEY) cleaned.TRANSCRIPTION_PROVIDER = 'assemblyai';
      else
        selectionIssues.push(
          'TRANSCRIPTION_PROVIDER: select a real provider or explicitly set fake for test data',
        );
    }
    if (!cleaned.LLM_PROVIDER) {
      if (cleaned.GEMINI_API_KEY) cleaned.LLM_PROVIDER = 'gemini';
      else if (cleaned.GROQ_API_KEY) cleaned.LLM_PROVIDER = 'groq';
      else if (cleaned.ANTHROPIC_API_KEY) cleaned.LLM_PROVIDER = 'anthropic';
      else
        selectionIssues.push(
          'LLM_PROVIDER: select a real provider or explicitly set fake for test data',
        );
    }
  }
  if (cleaned.LLM_FALLBACK_PROVIDER === 'fake')
    selectionIssues.push('LLM_FALLBACK_PROVIDER: fake cannot be an automatic fallback');
  const result = configSchema.safeParse(cleaned);
  if (!result.success) {
    throw new ConfigError([
      ...selectionIssues,
      ...result.error.issues.map((issue) => {
        const key = issue.path.join('.') || '(root)';
        const missing = issue.code === 'invalid_type' && cleaned[key] === undefined;
        return `${key}: ${missing ? 'is required' : issue.message}`;
      }),
    ]);
  }
  if (selectionIssues.length) throw new ConfigError(selectionIssues);
  return Object.freeze(result.data);
}

/**
 * In non-production, loads the repo-root .env (found by walking up to pnpm-workspace.yaml).
 * Variables already present in the environment are never overwritten.
 */
export function loadDotEnv(startDir: string = process.cwd()): void {
  if (process.env.NODE_ENV === 'production') return;
  let dir = startDir;
  for (;;) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) {
      const envFile = join(dir, existsSync(join(dir, '.env.local')) ? '.env.local' : '.env');
      if (existsSync(envFile)) process.loadEnvFile(envFile);
      return;
    }
    const parent = dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}

/** Loads .env + validates. On failure prints a readable error and exits (fail fast). */
export function loadConfigOrExit(): Readonly<Config> {
  loadDotEnv();
  try {
    return loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`\n${err.message}\n\nSee .env.example for documentation.\n\n`);
      process.exit(1);
    }
    throw err;
  }
}
