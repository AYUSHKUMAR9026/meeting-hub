import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig, ConfigError } from '../src/lib/config';
const secret = () => randomBytes(32).toString('hex');
const valid = () => ({
  FEATURE_FLAGS_OVERRIDE: 'transcription.per_track_speakers=true',
  NODE_ENV: 'production',
  ROOM_PROVIDER: 'livekit',
  TRANSCRIPTION_PROVIDER: 'groq',
  LLM_PROVIDER: 'gemini',
  GROQ_API_KEY: secret(),
  GEMINI_API_KEY: secret(),
  LIVEKIT_API_KEY: secret(),
  LIVEKIT_API_SECRET: secret(),
  LIVEKIT_URL: 'http://livekit-server:7880',
  LIVEKIT_PUBLIC_URL: 'wss://rooms.example.test',
  WEB_ORIGIN: 'https://app.example.test',
  BETTER_AUTH_URL: 'https://app.example.test',
  PUBLIC_WEB_URL: 'https://app.example.test',
  BETTER_AUTH_SECRET: secret(),
  DATABASE_URL: `postgres://app:${secret()}@postgres/app`,
  REDIS_URL: `redis://:${secret()}@redis:6379`,
  S3_REGION: 'garage',
  S3_BUCKET: 'test-production',
  S3_ACCESS_KEY_ID: secret(),
  S3_SECRET_ACCESS_KEY: secret(),
  S3_ENDPOINT: 'http://garage:3900',
  S3_PUBLIC_ENDPOINT: 'https://storage.example.test',
  EMAIL_TRANSPORT: 'smtp',
  EMAIL_FROM: 'fixture@example.test',
  SMTP_HOST: 'smtp.example.test',
  SMTP_USER: 'fixture',
  SMTP_PASSWORD: secret(),
});
describe('production boundary', () => {
  it('uses the approved configurable defaults', () => {
    expect(loadConfig(valid())).toMatchObject({
      MAX_CONCURRENT_ROOMS: 1,
      MAX_PARTICIPANTS_PER_ROOM: 4,
      HEAVY_JOB_CONCURRENCY: 1,
      SIGNUP_MODE: 'invite_only',
    });
    expect(
      loadConfig({ ...valid(), MAX_CONCURRENT_ROOMS: '2', HEAVY_JOB_CONCURRENCY: '2' })
        .MAX_CONCURRENT_ROOMS,
    ).toBe(2);
  });
  it.each([
    ['BETTER_AUTH_SECRET', 'x'.repeat(64)],
    ['LIVEKIT_API_KEY', 'meetinghubdev'],
    ['LIVEKIT_API_SECRET', 'meeting-hub-livekit-development-secret-only'],
    ['S3_SECRET_ACCESS_KEY', 'secret'],
    ['S3_SECRET_ACCESS_KEY', '0123456789abcdef'.repeat(4)],
    ['TRANSCRIPTION_PROVIDER', 'fake'],
    ['ROOM_PROVIDER', 'fake'],
    ['LLM_PROVIDER', 'fake'],
    ['EMAIL_TRANSPORT', 'mailpit'],
    ['EMAIL_TRANSPORT', 'log'],
    ['SMTP_HOST', 'smtp.gmail.com'],
    ['WEB_ORIGIN', 'http://localhost:3000'],
    ['LIVEKIT_PUBLIC_URL', 'ws://localhost:7880'],
    ['RATE_LIMIT_ENABLED', 'false'],
    ['SIGNUP_MODE', 'typo'],
    ['MAX_CONCURRENT_ROOMS', '0'],
  ])('rejects unsafe %s configuration without echoing the value', (key, value) => {
    expect(() => loadConfig({ ...valid(), [key]: value })).toThrow(ConfigError);
  });
});
