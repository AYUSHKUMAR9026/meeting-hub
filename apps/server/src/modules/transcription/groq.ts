import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { QuotaLimiter } from '../../lib/ai-quota';
import { providerError, ProviderRetryError, speechBuckets } from '../../lib/ai-quota';
import { PermanentError } from '../../lib/errors';
import {
  originalTime,
  planSpeechChunks,
  renderSpeechChunk,
  type SpeechAudio,
  type SpeechTools,
} from '../media';
import type {
  CompletedTranscript,
  DirectTranscriptionOptions,
  TranscriptionProvider,
  TranscriptSegment,
} from './provider';
import { deduplicateOverlap } from './timeline';

const word = z.object({
  word: z.string().max(1000),
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
});
const segment = z.object({
  text: z.string().max(10000),
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  no_speech_prob: z.number().min(0).max(1).optional(),
  avg_logprob: z.number().optional(),
});
const resultSchema = z.object({
  language: z.string().optional(),
  words: z.array(word).max(100000).optional(),
  segments: z.array(segment).max(20000).optional(),
});
export function glossaryHint(terms: readonly string[]) {
  let hint = '';
  for (const term of terms) {
    const next = hint ? `${hint}, ${term}` : term;
    if (Buffer.byteLength(next) > 224) break;
    hint = next;
  }
  return hint;
}

const knownHallucinations = new Set([
  'thank you for watching',
  'thanks for watching',
  'please subscribe',
]);
export function filterGroqSegments(rows: readonly z.infer<typeof segment>[]) {
  const filtered = rows.filter((row) => {
    const text = row.text
      .trim()
      .toLowerCase()
      .replace(/[.!?]+$/g, '');
    return (
      (row.no_speech_prob ?? 0) <= 0.6 &&
      (row.avg_logprob ?? 0) >= -1.0 &&
      !knownHallucinations.has(text)
    );
  });
  const stats = (values: number[]) =>
    values.length
      ? {
          min: Math.min(...values),
          max: Math.max(...values),
          mean: values.reduce((a, b) => a + b, 0) / values.length,
        }
      : { min: null, max: null, mean: null };
  const noSpeech = stats(
    rows.flatMap((row) => (row.no_speech_prob === undefined ? [] : [row.no_speech_prob])),
  );
  const logprob = stats(
    rows.flatMap((row) => (row.avg_logprob === undefined ? [] : [row.avg_logprob])),
  );
  return {
    rows: filtered,
    summary: {
      minNoSpeechProb: noSpeech.min,
      maxNoSpeechProb: noSpeech.max,
      meanNoSpeechProb: noSpeech.mean,
      minAvgLogprob: logprob.min,
      maxAvgLogprob: logprob.max,
      meanAvgLogprob: logprob.mean,
      filteredSegments: rows.length - filtered.length,
    },
  };
}

export class GroqTranscriptionProvider implements TranscriptionProvider {
  readonly name = 'groq' as const;
  get model() {
    return this.options.model;
  }
  constructor(
    private readonly options: {
      key: string;
      model: string;
      tools: SpeechTools;
      limiter: QuotaLimiter;
      hourSeconds: number;
      daySeconds: number;
      rpm: number;
      rpd: number;
    },
    private readonly request: typeof fetch = fetch,
  ) {}
  submit(): Promise<string> {
    return Promise.reject(
      new PermanentError('TRANSCRIPTION_DIRECT_ONLY', 'This provider requires prepared audio.'),
    );
  }
  getResult(): Promise<CompletedTranscript> {
    return Promise.reject(
      new PermanentError(
        'TRANSCRIPTION_DIRECT_ONLY',
        'This provider does not use remote job polling.',
      ),
    );
  }

  async transcribe(
    audio: SpeechAudio,
    options: DirectTranscriptionOptions,
  ): Promise<CompletedTranscript> {
    if (!this.options.key)
      throw new PermanentError(
        'AI_NOT_CONFIGURED',
        'Configure the transcription provider key in System readiness.',
      );
    const combined: TranscriptSegment[] = [];
    const confidence: ReturnType<typeof filterGroqSegments>['summary'][] = [];
    let language = options.language;
    for (const [index, chunk] of planSpeechChunks(
      audio.ranges,
      Math.min(300000, this.options.hourSeconds * 1000, this.options.daySeconds * 1000),
    ).entries()) {
      options.signal.throwIfAborted();
      const cacheKey = `${this.options.model}:${index}:${chunk.startMs}:${chunk.endMs}`;
      let completed = await options.cache?.load(cacheKey);
      if (!completed) {
        const path = join(dirname(audio.path), `chunk-${index}.m4a`);
        await renderSpeechChunk(audio, chunk, path, this.options.tools, options.signal);
        const bytes = await readFile(path);
        if (bytes.length >= 24000000)
          throw new PermanentError(
            'TRANSCRIPTION_CHUNK_TOO_LARGE',
            'The prepared audio exceeds the free transcription file limit.',
          );
        const form = new FormData();
        form.set('file', new Blob([new Uint8Array(bytes)], { type: 'audio/mp4' }), 'speech.m4a');
        form.set('model', this.options.model);
        form.set('response_format', 'verbose_json');
        form.append('timestamp_granularities[]', 'word');
        form.append('timestamp_granularities[]', 'segment');
        form.set('temperature', '0');
        const hint = glossaryHint(options.glossary);
        if (hint) form.set('prompt', hint);
        if (options.language) form.set('language', options.language.split(/[-_]/)[0]!);
        await this.options.limiter.reserve([
          ...speechBuckets(
            Math.max(10, Math.ceil((chunk.endMs - chunk.startMs) / 1000)),
            this.options.hourSeconds,
            this.options.daySeconds,
          ),
          { name: 'stt-rpm', capacity: this.options.rpm, windowMs: 60000, cost: 1 },
          { name: 'stt-rpd', capacity: this.options.rpd, windowMs: 86400000, cost: 1 },
        ]);
        await options.beforeRequest();
        let response: Response;
        try {
          response = await this.request('https://api.groq.com/openai/v1/audio/transcriptions', {
            method: 'POST',
            redirect: 'error',
            signal: options.signal,
            headers: { authorization: `Bearer ${this.options.key}` },
            body: form,
          });
        } catch {
          options.signal.throwIfAborted();
          throw new ProviderRetryError(5000, false);
        }
        if (!response.ok) await providerError(response);
        const parsed = resultSchema.safeParse(await response.json().catch(() => null));
        if (!parsed.success) throw new ProviderRetryError(5000, false);
        const rawRows = parsed.data.segments ?? [];
        const filtered = filterGroqSegments(rawRows);
        confidence.push(filtered.summary);
        const rows = rawRows.length
          ? filtered.rows
          : (parsed.data.words ?? []).map((v) => ({ ...v, text: v.word }));
        completed = {
          status: 'completed',
          language: parsed.data.language ?? language,
          segments: rows
            .map((row) => ({
              speaker: 'Speaker',
              startMs: originalTime(audio.ranges, chunk.startMs + Math.round(row.start * 1000)),
              endMs: originalTime(
                audio.ranges,
                Math.min(chunk.endMs, chunk.startMs + Math.round(row.end * 1000)),
                true,
              ),
              text: row.text.trim(),
              confidence: null,
            }))
            .filter((row) => row.text && row.endMs > row.startMs),
        };
        await options.cache?.save(cacheKey, completed);
      }
      combined.push(...completed.segments);
      language = completed.language ?? language;
    }
    return {
      status: 'completed',
      language,
      segments: deduplicateOverlap(combined),
      telemetry: {
        speechDurationMs: audio.ranges.reduce((n, r) => n + r.endMs - r.startMs, 0),
        speechSecondsSent: planSpeechChunks(
          audio.ranges,
          Math.min(300000, this.options.hourSeconds * 1000, this.options.daySeconds * 1000),
        ).reduce((n, c) => n + (c.endMs - c.startMs) / 1000, 0),
        peakRms: audio.frames.reduce((peak, f) => Math.max(peak, f.rms), 0),
        speechSecondsRemoved: audio.speechSecondsRemoved,
        trimFallback: audio.trimFallback,
        groqConfidence: confidence.length
          ? {
              minNoSpeechProb: min(confidence.map((c) => c.minNoSpeechProb)),
              maxNoSpeechProb: max(confidence.map((c) => c.maxNoSpeechProb)),
              meanNoSpeechProb: mean(confidence.map((c) => c.meanNoSpeechProb)),
              minAvgLogprob: min(confidence.map((c) => c.minAvgLogprob)),
              maxAvgLogprob: max(confidence.map((c) => c.maxAvgLogprob)),
              meanAvgLogprob: mean(confidence.map((c) => c.meanAvgLogprob)),
              filteredSegments: confidence.reduce((n, c) => n + c.filteredSegments, 0),
            }
          : undefined,
      },
    };
  }
}

const min = (values: (number | null)[]) => {
  const v = values.filter((x): x is number => x !== null);
  return v.length ? Math.min(...v) : null;
};
const max = (values: (number | null)[]) => {
  const v = values.filter((x): x is number => x !== null);
  return v.length ? Math.max(...v) : null;
};
const mean = (values: (number | null)[]) => {
  const v = values.filter((x): x is number => x !== null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
