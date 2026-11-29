import { describe, expect, it } from 'vitest';
import type { GenerationInfo, MeetingDocumentResponse } from '@meeting-hub/contracts';
import { activeProviders, speechAssessment } from '../src/lib/generation';
import { ConfigError, loadConfig } from '../src/lib/config';
import { assemblePdf } from '../src/modules/results/assemble';
import { configuredLlm } from '../src/modules/analysis';
import type { Redis } from '../src/lib/redis';

const env = {
  NODE_ENV: 'test',
  WEB_ORIGIN: 'http://localhost:3000',
  DATABASE_URL: 'postgres://u:p@localhost/db',
  REDIS_URL: 'redis://localhost',
  S3_REGION: 'garage',
  S3_BUCKET: 'test-bucket',
  S3_ACCESS_KEY_ID: 'test',
  S3_SECRET_ACCESS_KEY: 'test',
  BETTER_AUTH_SECRET: 'x'.repeat(32),
  BETTER_AUTH_URL: 'http://localhost:3000',
  SMTP_HOST: 'localhost',
};
describe('generation safeguards', () => {
  it('fails an unconfigured real provider instead of returning fake output', async () => {
    const config = loadConfig({
      ...env,
      NODE_ENV: 'development',
      TRANSCRIPTION_PROVIDER: 'fake',
      LLM_PROVIDER: 'gemini',
    });
    const llm = configuredLlm(config, {} as Redis);
    expect(llm.external).toBe(true);
    await expect(
      llm.generateStructured(
        '',
        {},
        { signal: new AbortController().signal, task: 'extract', segmentIndexes: [] },
      ),
    ).rejects.toMatchObject({ code: 'AI_NOT_CONFIGURED' });
  });
  it('distinguishes silence, short speech, and the configurable word boundary', () => {
    expect(speechAssessment([]).status).toBe('no_speech');
    expect(speechAssessment([{ text: 'word '.repeat(19) }]).status).toBe('insufficient_speech');
    expect(speechAssessment([{ text: 'word '.repeat(20) }]).status).toBe('summarized');
    expect(speechAssessment([{ text: 'word '.repeat(20) }], 21).status).toBe('insufficient_speech');
  });
  it('selects real providers from keys, requires explicit fake, and rejects fake fallback', () => {
    const real = loadConfig({
      ...env,
      NODE_ENV: 'development',
      GROQ_API_KEY: 'test',
      GEMINI_API_KEY: 'test',
    });
    expect(activeProviders(real).transcription.provider).toBe('groq');
    expect(activeProviders(real).llm.provider).toBe('gemini');
    expect(real.ANALYSIS_MIN_WORDS).toBe(20);
    expect(() => loadConfig({ ...env, NODE_ENV: 'development' })).toThrow(ConfigError);
    expect(
      loadConfig({
        ...env,
        NODE_ENV: 'development',
        TRANSCRIPTION_PROVIDER: 'fake',
        LLM_PROVIDER: 'fake',
      }).LLM_PROVIDER,
    ).toBe('fake');
    expect(() => loadConfig({ ...env, LLM_FALLBACK_PROVIDER: 'fake' })).toThrow(ConfigError);
  });
  it('labels fake results in red in the PDF footer and avoids empty item headings', () => {
    const generation: GenerationInfo = {
      transcription: { provider: 'fake', model: 'fake-transcript/1' },
      llm: { provider: 'fake', model: 'fake-meeting-extraction/1', used: false },
      wordCount: 0,
      segmentCount: 0,
      speechDurationMs: 0,
      speechSecondsSent: 0,
      status: 'no_speech',
      testData: true,
    };
    const document = {
      summary: { paragraph: 'No speech detected.', bullets: [] },
      decisions: [],
      actionItems: [],
    } as unknown as NonNullable<MeetingDocumentResponse['document']>;
    const blocks = assemblePdf({
      projectName: 'Fixture',
      title: 'Fixture',
      date: new Date(0),
      timezone: 'UTC',
      durationMs: 0,
      participants: [],
      document,
      generation,
    });
    expect(
      blocks.some(
        (b) => b.footer && b.color === '#b91c1c' && b.text === 'TEST DATA (fake provider)',
      ),
    ).toBe(true);
    expect(blocks.some((b) => b.text === 'No decisions or action items were identified.')).toBe(
      true,
    );
    expect(blocks.filter((b) => b.text === 'Decisions' || b.text === 'Action items')).toHaveLength(
      0,
    );
  });
});
