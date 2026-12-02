import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end smoke tests against the real stack: web (:3000) → API (:4000) + worker → Postgres/Redis/Garage,
 * with email read from Mailpit and recordings uploaded from the browser straight to Garage.
 * Needs `pnpm infra:up && pnpm db:migrate` first.
 * Owns the API and worker to guarantee the fake provider. Locally it can reuse the web server.
 */
const localEnv = fileURLToPath(new URL('../../.env.local', import.meta.url));
if (existsSync(localEnv)) process.loadEnvFile(localEnv);
if (
  !process.env.E2E_DATABASE_URL ||
  process.env.E2E_DATABASE_URL !== process.env.DATABASE_URL ||
  !new URL(process.env.E2E_DATABASE_URL).pathname.startsWith('/meeting_hub_e2e_')
)
  throw new Error('Run pnpm test:e2e to provision a disposable E2E database.');
const reuseFull = process.env.E2E_REUSE_FULL === '1';
const isCI = Boolean(process.env.CI);
if (
  reuseFull &&
  process.env.SMTP_HOST &&
  !['localhost', '127.0.0.1'].includes(process.env.SMTP_HOST) &&
  process.env.EMAIL_TRANSPORT !== 'mailpit'
)
  throw new Error(
    'Automated browser tests require Mailpit; restart dev:full with EMAIL_TRANSPORT=mailpit.',
  );
const repoRoot = '../..';
const testBase = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const testApiPort = process.env.E2E_API_PORT ?? '4000';
const transcriptionEnv = {
  NODE_ENV: 'development',
  DATABASE_URL: process.env.E2E_DATABASE_URL,
  QUEUE_PREFIX: process.env.QUEUE_PREFIX ?? 'meeting-hub-e2e',
  API_PORT: testApiPort,
  WEB_ORIGIN: testBase,
  BETTER_AUTH_URL: testBase,
  EMAIL_TRANSPORT: 'mailpit',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: process.env.MAILPIT_SMTP_PORT ?? '1025',
  SMTP_SECURE: 'false',
  SMTP_USER: '',
  SMTP_PASS: '',
  SMTP_PASSWORD: '',
  // Repeated local runs share Redis; abuse limits are covered by integration tests.
  RATE_LIMIT_ENABLED: 'false',
  ROOM_PROVIDER: process.env.E2E_ROOMS === '1' ? 'livekit' : 'fake',
  ...(process.env.E2E_ROOMS === '1'
    ? {
        LIVEKIT_API_KEY: 'meetinghubdev',
        LIVEKIT_API_SECRET: 'meeting-hub-livekit-development-secret-only',
        LIVEKIT_URL: 'http://127.0.0.1:7880',
        LIVEKIT_PUBLIC_URL: 'ws://127.0.0.1:7880',
        LIVEKIT_EGRESS_S3_ENDPOINT: 'http://garage:3900',
        ROOM_EMPTY_TIMEOUT_SECONDS: '300',
      }
    : {}),
  TRANSCRIPTION_PROVIDER: 'fake',
  LLM_PROVIDER: 'fake',
  // The fake transcript is a short fixture; real-AI runs reuse the configured stack.
  ANALYSIS_MIN_WORDS: '1',
  PUBLIC_WEB_URL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
  FEATURE_FLAGS_OVERRIDE:
    'transcription.enabled=true,analysis.enabled=true,exports.enabled=true,sharing.enabled=true,review.enabled=true,progress.enabled=true' +
    (process.env.E2E_ROOMS === '1' && process.env.E2E_MIXED_AUDIO !== '1'
      ? ',rooms.enabled=true,transcription.per_track_speakers=true'
      : process.env.E2E_ROOMS === '1'
        ? ',rooms.enabled=true'
        : ''),
};

export default defineConfig({
  testDir: './e2e',
  timeout: 180_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: reuseFull
    ? []
    : [
        {
          command: 'pnpm --filter @meeting-hub/server exec tsx src/api.ts',
          cwd: repoRoot,
          // The smoke test uploads ~11 MiB; 5 MiB parts (the S3 minimum) make that a 3-part upload.
          env: { ...transcriptionEnv, UPLOAD_PART_SIZE_BYTES: String(5 * 1024 * 1024) },
          url: `http://localhost:${testApiPort}/health`,
          reuseExistingServer: false,
          timeout: 120_000,
        },
        {
          // Processes uploads (outbox → prepare_media with ffmpeg); needs ffmpeg on PATH.
          command: 'pnpm --filter @meeting-hub/server exec tsx src/worker.ts',
          cwd: repoRoot,
          env: transcriptionEnv,
          wait: { stdout: /processing worker started/ },
          timeout: 120_000,
        },
        {
          command: isCI
            ? `pnpm --filter @meeting-hub/web build && pnpm --filter @meeting-hub/web start --port ${new URL(testBase).port || '3000'}`
            : `pnpm --filter @meeting-hub/web exec next dev --port ${new URL(testBase).port || '3000'}`,
          env: {
            NODE_ENV: isCI ? 'production' : 'development',
            API_INTERNAL_URL: `http://localhost:${testApiPort}`,
            E2E_DIST_DIR: '.next-e2e',
          },
          cwd: repoRoot,
          url: `${testBase}/sign-in`,
          reuseExistingServer: !isCI,
          timeout: 300_000,
        },
      ],
});
