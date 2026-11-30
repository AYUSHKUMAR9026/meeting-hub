import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  eq,
  meetings,
  recordings,
  processingRuns,
  processingSteps,
  transcripts,
  transcriptSpeakers,
  transcriptSegments,
  meetingDocuments,
  workspaceSettings,
} from '@meeting-hub/db';
import { createTestApp, createUser, createWorkspace, type TestApp } from './support/harness';
import {
  analyzeStep,
  FakeLlmProvider,
  GeminiLlmProvider,
  type LlmProvider,
} from '../src/modules/analysis';
import { GroqTranscriptionProvider } from '../src/modules/transcription';
import type { TranscriptSegment } from '../src/modules/transcription/provider';
import { mixSpeechAudio, prepareSpeechAudio, withJobDir } from '../src/modules/media';
import { ProcessingTx } from '../src/modules/processing/repository';
import { generationInfo } from '../src/lib/generation';

let t: TestApp;
let wid: string;
beforeAll(async () => {
  t = await createTestApp();
  const owner = await createUser(t, 'generation');
  wid = (await createWorkspace(t, owner, 'Generation fixtures')).id;
  await t.deps.db.db
    .update(workspaceSettings)
    .set({ externalAiEnabled: true })
    .where(eq(workspaceSettings.workspaceId, wid));
}, 120000);
afterAll(async () => {
  await t?.close();
});

async function extract(segments: TranscriptSegment[], provider: LlmProvider, sttProvider = 'groq') {
  const db = t.deps.db.db;
  const [meeting] = await db
    .insert(meetings)
    .values({ workspaceId: wid, title: 'Fixture', occurredAt: new Date() })
    .returning();
  const [recording] = await db
    .insert(recordings)
    .values({
      workspaceId: wid,
      meetingId: meeting!.id,
      kind: 'original',
      storageKey: 'fixture/' + randomUUID(),
      contentType: 'audio/wav',
      sizeBytes: 1,
      originalFilename: 'fixture.wav',
      status: 'uploaded',
    })
    .returning();
  const [run] = await db
    .insert(processingRuns)
    .values({
      workspaceId: wid,
      meetingId: meeting!.id,
      recordingId: recording!.id,
      trigger: 'upload',
      pipelineVersion: 3,
      status: 'analyzing',
    })
    .returning();
  const [transcript] = await db
    .insert(transcripts)
    .values({
      workspaceId: wid,
      meetingId: meeting!.id,
      processingRunId: run!.id,
      provider: sttProvider,
      providerJobId: 'fixture',
      durationMs: 10000,
      status: 'completed',
      isCurrent: true,
    })
    .returning();
  const [speaker] = await db
    .insert(transcriptSpeakers)
    .values({ workspaceId: wid, transcriptId: transcript!.id, label: 'Speaker' })
    .returning();
  if (segments.length)
    await db.insert(transcriptSegments).values(
      segments.map((segment, idx) => ({
        workspaceId: wid,
        transcriptId: transcript!.id,
        speakerId: speaker!.id,
        idx,
        startMs: segment.startMs,
        endMs: segment.endMs,
        text: segment.text,
        confidence: null,
      })),
    );
  await db.insert(processingSteps).values([
    {
      workspaceId: wid,
      runId: run!.id,
      name: 'transcribe',
      position: 1,
      status: 'succeeded',
      metadata: {
        provider: sttProvider,
        model: sttProvider === 'fake' ? 'fake-transcript/1' : 'whisper-large-v3-turbo',
        wordCount: segments.reduce(
          (n, s) => n + s.text.trim().split(/\s+/).filter(Boolean).length,
          0,
        ),
        segmentCount: segments.length,
        speechDurationMs: segments.length ? 1000 : 0,
        speechSecondsSent: segments.length ? 1 : 0,
      },
    },
    { workspaceId: wid, runId: run!.id, name: 'analyze', position: 2, status: 'running' },
  ]);
  const step = analyzeStep({ db, provider, queue: 'analysis', maxInputTokens: 100000 });
  const outcome = await step.execute({
    run: run!,
    attempt: 1,
    startedAt: new Date(),
    signal: new AbortController().signal,
    logger: t.deps.logger,
    progress: () => {},
    checkpoint: () => Promise.resolve(),
    setDeadline: () => Promise.resolve(),
  });
  await db.transaction((tx) => outcome.commit(new ProcessingTx(tx, new Date())));
  const [document] = await db
    .select()
    .from(meetingDocuments)
    .where(eq(meetingDocuments.processingRunId, run!.id));
  const generation = await generationInfo(db, wid, run!.id, document!.model);
  return { document: document!, generation, transcriptId: transcript!.id };
}
const cue = (text: string): TranscriptSegment => ({
  speaker: 'Speaker',
  startMs: 0,
  endMs: 1000,
  text,
  confidence: null,
});

it.each([0, 19])(
  'skips the LLM for %s words and retains provenance after transcript purge',
  async (words) => {
    const generate = vi.fn().mockRejectedValue(new Error('LLM must not be called'));
    const result = await extract(words ? [cue('word '.repeat(words))] : [], {
      name: 'gemini',
      model: 'gemini-fixture',
      generateStructured: generate,
    });
    expect(generate.mock.calls.length).toBe(0);
    expect(result.generation.status).toBe(words ? 'insufficient_speech' : 'no_speech');
    expect(result.document.inputTokens + result.document.outputTokens).toBe(0);
    expect(
      result.document.summary?.paragraph ===
        (words ? 'Too little speech to summarize.' : 'No speech detected.'),
    ).toBe(true);
    await t.deps.db.db.delete(transcripts).where(eq(transcripts.id, result.transcriptId));
    expect(
      (
        await generationInfo(
          t.deps.db.db,
          wid,
          result.document.processingRunId,
          result.document.model,
        )
      ).wordCount,
    ).toBe(words);
  },
);

it('marks fake output and its provider/model explicitly', async () => {
  const result = await extract([cue('word '.repeat(25))], new FakeLlmProvider(), 'fake');
  expect(result.generation.testData).toBe(true);
  expect(result.generation.llm.provider).toBe('fake');
});

it('keeps unavailable historical metrics distinct from measured silence', async () => {
  const result = await extract([cue('word '.repeat(25))], new FakeLlmProvider(), 'fake');
  await t.deps.db.db
    .update(processingSteps)
    .set({ metadata: {} })
    .where(eq(processingSteps.runId, result.document.processingRunId));
  const historical = await generationInfo(
    t.deps.db.db,
    wid,
    result.document.processingRunId,
    result.document.model,
  );
  expect(historical.wordCount).toBeNull();
  expect(historical.speechDurationMs).toBeNull();
  expect(historical.llm.used).toBeNull();
  expect(historical.testData).toBe(true);
});

it('passes different mocked Groq transcripts through Gemini HTTP to different stored summaries', async () => {
  const limiter = { reserve: () => Promise.resolve(), available: () => Promise.resolve(true) };
  let calls = 0;
  const groqHttp = vi.fn<typeof fetch>((_url, options) => {
    const form = options?.body as FormData;
    const audioFile = form.get('file') as Blob;
    expect(audioFile.size).toBeGreaterThan(100);
    return Promise.resolve(
      Response.json({
        language: 'en',
        segments: [
          {
            text: `${calls++ ? 'beta' : 'alpha'} `.repeat(25),
            start: 0,
            end: 1,
            no_speech_prob: 0.1,
            avg_logprob: -0.2,
          },
        ],
      }),
    );
  });
  const geminiHttp = vi.fn<typeof fetch>((_url, options) => {
    if (typeof options?.body !== 'string') throw new Error('Expected a JSON request body');
    const body = JSON.parse(options.body) as { contents: { parts: { text: string }[] }[] };
    const sourceIsFirst = body.contents[0]!.parts[0]!.text.includes('alpha');
    return Promise.resolve(
      Response.json({
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    summary: { paragraph: sourceIsFirst ? 'Result A' : 'Result B', bullets: [] },
                    decisions: [],
                    action_items: [],
                  }),
                },
              ],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 },
      }),
    );
  });
  const groq = new GroqTranscriptionProvider(
    {
      key: 'fixture',
      model: 'whisper-large-v3-turbo',
      tools: { ffmpegPath: 'ffmpeg', threads: 1, maxDurationSeconds: 10 },
      limiter,
      hourSeconds: 1000,
      daySeconds: 10000,
      rpm: 100,
      rpd: 1000,
    },
    groqHttp,
  );
  const gemini = new GeminiLlmProvider(
    {
      key: 'fixture',
      model: 'gemini-fixture',
      limiter,
      rpm: 100,
      rpd: 1000,
      tpm: 100000,
      context: 100000,
    },
    geminiHttp,
  );
  await withJobDir(t.deps.config.MEDIA_TMP_DIR, async (dir) => {
    const fixture = fileURLToPath(
      new URL('../../web/e2e/fixtures/royalty-free-speech.wav', import.meta.url),
    );
    const tools = {
      ffmpegPath: t.deps.config.FFMPEG_PATH,
      threads: 1,
      maxDurationSeconds: 60,
    };
    const signal = new AbortController().signal;
    const source = await prepareSpeechAudio(fixture, dir, tools, signal);
    const audio = await mixSpeechAudio([{ path: source.path, offsetMs: 300 }], dir, tools, signal);
    expect(audio.sourceVolume?.isSilent).toBe(false);
    const options = {
      durationMs: audio.durationMs,
      language: null,
      glossary: [],
      signal: new AbortController().signal,
      beforeRequest: () => Promise.resolve(),
    };
    const a = await extract((await groq.transcribe(audio, options)).segments, gemini);
    const b = await extract((await groq.transcribe(audio, options)).segments, gemini);
    expect(a.document.summary?.paragraph !== b.document.summary?.paragraph).toBe(true);
    expect(groqHttp.mock.calls.length).toBe(2);
    expect(geminiHttp.mock.calls.length).toBe(2);
    expect(a.generation.llm.provider).toBe('gemini');
  });
}, 30000);
