import { and, eq, processingSteps } from '@meeting-hub/db';
import type { Database, Transaction } from './db';
import type { Config } from './config';

export function activeProviders(config: Config) {
  return {
    transcription: {
      provider: config.TRANSCRIPTION_PROVIDER,
      model:
        config.TRANSCRIPTION_PROVIDER === 'groq'
          ? config.GROQ_STT_MODEL
          : config.TRANSCRIPTION_PROVIDER === 'assemblyai'
            ? 'universal-2'
            : 'fake-transcript/1',
    },
    llm: {
      provider: config.LLM_PROVIDER,
      model:
        config.LLM_PROVIDER === 'gemini'
          ? config.GEMINI_MODEL
          : config.LLM_PROVIDER === 'groq'
            ? config.GROQ_LLM_MODEL
            : config.LLM_PROVIDER === 'anthropic'
              ? config.LLM_MODEL
              : 'fake-meeting-extraction/1',
    },
  };
}

export function speechAssessment(segments: readonly { text: string }[], minimumWords = 20) {
  const wordCount = segments.reduce(
    (n, segment) => n + segment.text.trim().split(/\s+/u).filter(Boolean).length,
    0,
  );
  return {
    wordCount,
    segmentCount: segments.length,
    status:
      wordCount === 0
        ? ('no_speech' as const)
        : wordCount < minimumWords
          ? ('insufficient_speech' as const)
          : ('summarized' as const),
  };
}

export async function generationInfo(
  db: Database | Transaction,
  workspaceId: string,
  runId: string,
  documentModel = 'unknown',
) {
  const rows = await db
    .select({ name: processingSteps.name, metadata: processingSteps.metadata })
    .from(processingSteps)
    .where(and(eq(processingSteps.runId, runId), eq(processingSteps.workspaceId, workspaceId)));
  const stt = rows.find((r) => r.name === 'transcribe')?.metadata ?? {};
  const llm = rows.find((r) => r.name === 'analyze')?.metadata ?? {};
  const name = (v: unknown) => (typeof v === 'string' ? v : 'unknown');
  const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  const provider = name(stt.provider);
  const inferred = documentModel.startsWith('fake-')
    ? 'fake'
    : documentModel.startsWith('gemini-')
      ? 'gemini'
      : 'unknown';
  const llmProvider = typeof llm.provider === 'string' ? llm.provider : inferred;
  return {
    transcription: { provider, model: name(stt.model) },
    llm: {
      provider: llmProvider,
      model: typeof llm.model === 'string' ? llm.model : documentModel,
      used: typeof llm.llmUsed === 'boolean' ? llm.llmUsed : null,
    },
    wordCount: count(stt.wordCount),
    segmentCount: count(stt.segmentCount),
    speechDurationMs: count(stt.speechDurationMs),
    speechSecondsSent: count(stt.speechSecondsSent),
    status: ['no_speech', 'insufficient_speech', 'summarized'].includes(name(llm.analysisStatus))
      ? (name(llm.analysisStatus) as 'no_speech' | 'insufficient_speech' | 'summarized')
      : ('legacy_unknown' as const),
    testData: provider === 'fake' || llmProvider === 'fake',
  };
}
