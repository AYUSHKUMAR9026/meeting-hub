import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { PermanentError } from '../../lib/errors';
import { mixSpeechArgs, speechPcmArgs, speechChunkArgs, volumeDetectArgs } from './ffmpeg/args';
import { runProcess } from './ffmpeg/process';

export interface SpeechRange {
  startMs: number;
  endMs: number;
  trimmedStartMs: number;
}
export interface EnergyFrame {
  startMs: number;
  rms: number;
}
export interface SpeechAudio {
  path: string;
  durationMs: number;
  ranges: SpeechRange[];
  frames: EnergyFrame[];
  trimFallback?: boolean;
  speechSecondsRemoved?: number;
  sourceVolume?: { meanVolumeDb: number | null; maxVolumeDb: number | null; isSilent: boolean };
}
export interface SpeechTools {
  ffmpegPath: string;
  threads: number;
  maxDurationSeconds: number;
}

export async function mixSpeechAudio(
  tracks: { path: string; offsetMs: number }[],
  dir: string,
  tools: SpeechTools,
  signal: AbortSignal,
) {
  const path = join(dir, 'quota-fallback.wav');
  const mixed = await runProcess(
    tools.ffmpegPath,
    mixSpeechArgs({
      tracks,
      outputPath: path,
      threads: tools.threads,
      maxSeconds: tools.maxDurationSeconds,
    }),
    { signal, timeoutMs: 600000 },
  );
  if (mixed.exitCode !== 0)
    throw new PermanentError(
      'TRANSCRIPTION_MIX_FAILED',
      'Could not prepare fallback meeting audio.',
    );
  return prepareSpeechAudio(path, dir, tools, signal);
}

export function speechRanges(
  frames: readonly EnergyFrame[],
  durationMs: number,
  threshold?: number,
  paddingMs = 150,
): SpeechRange[] {
  const sorted = frames.map((frame) => frame.rms).sort((a, b) => a - b);
  const noiseFloor = sorted[Math.floor(sorted.length * 0.2)] ?? 0;
  // Adapt to quiet microphones while keeping a small absolute floor for encoder noise.
  const activeThreshold = threshold ?? Math.min(0.02, Math.max(0.002, noiseFloor * 2.5));
  const spans: { startMs: number; endMs: number }[] = [];
  for (const frame of frames) {
    if (frame.rms < activeThreshold) continue;
    const startMs = Math.max(0, frame.startMs - paddingMs);
    const endMs = Math.min(durationMs, frame.startMs + 20 + paddingMs);
    const previous = spans.at(-1);
    if (previous && startMs <= previous.endMs) previous.endMs = endMs;
    else spans.push({ startMs, endMs });
  }
  let trimmed = 0;
  return spans.map((span) => {
    const result = { ...span, trimmedStartMs: trimmed };
    trimmed += span.endMs - span.startMs;
    return result;
  });
}

export function speechTrimPlan(frames: readonly EnergyFrame[], durationMs: number) {
  let ranges = speechRanges(frames, durationMs);
  const keptMs = ranges.reduce((sum, range) => sum + range.endMs - range.startMs, 0);
  const trimFallback = keptMs < durationMs * 0.05 && frames.some((frame) => frame.rms > 0);
  if (trimFallback)
    ranges = durationMs > 0 ? [{ startMs: 0, endMs: durationMs, trimmedStartMs: 0 }] : [];
  return {
    ranges,
    trimFallback,
    speechSecondsRemoved: trimFallback ? 0 : Math.max(0, (durationMs - keptMs) / 1000),
  };
}

export function originalTime(
  ranges: readonly SpeechRange[],
  trimmedMs: number,
  end = false,
): number {
  const range =
    ranges.find((r) =>
      end
        ? trimmedMs <= r.trimmedStartMs + r.endMs - r.startMs
        : trimmedMs < r.trimmedStartMs + r.endMs - r.startMs,
    ) ?? ranges.at(-1);
  if (!range) return 0;
  return Math.round(
    Math.min(range.endMs, range.startMs + Math.max(0, trimmedMs - range.trimmedStartMs)),
  );
}

export interface SpeechChunk {
  startMs: number;
  endMs: number;
  ranges: { startMs: number; endMs: number }[];
}
export function planSpeechChunks(
  ranges: readonly SpeechRange[],
  maxMs = 300000,
  overlapMs = 1000,
): SpeechChunk[] {
  if (maxMs <= overlapMs || overlapMs < 0) throw new Error('Invalid speech chunk overlap');
  const total = ranges.reduce((sum, r) => sum + r.endMs - r.startMs, 0);
  const chunks: SpeechChunk[] = [];
  for (let start = 0; start < total;) {
    let end = Math.min(total, start + maxMs);
    const intersecting = ranges.filter(
      (r) => r.trimmedStartMs + r.endMs - r.startMs > start && r.trimmedStartMs < end,
    );
    if (intersecting.length > 100)
      end = intersecting[99]!.trimmedStartMs + intersecting[99]!.endMs - intersecting[99]!.startMs;
    const selected = intersecting.slice(0, 100).map((r) => ({
      startMs: r.startMs + Math.max(0, start - r.trimmedStartMs),
      endMs: r.endMs - Math.max(0, r.trimmedStartMs + r.endMs - r.startMs - end),
    }));
    chunks.push({ startMs: start, endMs: end, ranges: selected });
    if (end >= total) break;
    start = Math.max(start + 1, end - Math.min(overlapMs, (end - start) / 2));
  }
  return chunks;
}

export function windowRms(frames: readonly EnergyFrame[], startMs: number, endMs: number) {
  let sum = 0;
  let count = 0;
  let low = 0;
  let high = frames.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (frames[mid]!.startMs < startMs) low = mid + 1;
    else high = mid;
  }
  for (let i = low; i < frames.length && frames[i]!.startMs < endMs; i++) {
    const frame = frames[i]!;
    sum += frame.rms ** 2;
    count++;
  }
  return count ? Math.sqrt(sum / count) : 0;
}

export async function prepareSpeechAudio(
  input: string,
  dir: string,
  tools: SpeechTools,
  signal: AbortSignal,
): Promise<SpeechAudio> {
  const measured = await runProcess(tools.ffmpegPath, volumeDetectArgs(input, tools.threads), {
    signal,
    timeoutMs: 600_000,
  });
  const volume = (key: string) => {
    const match = measured.stderr.match(
      new RegExp(`${key}:\\s*(-?(?:\\d+(?:\\.\\d+)?|inf))\\s*dB`, 'i'),
    );
    if (!match || match[1]?.toLowerCase() === '-inf') return null;
    const value = Number(match[1]);
    return Number.isFinite(value) ? value : null;
  };
  const path = join(dir, 'speech.pcm');
  const decoded = await runProcess(
    tools.ffmpegPath,
    speechPcmArgs({
      inputPath: input,
      outputPath: path,
      threads: tools.threads,
      maxSeconds: tools.maxDurationSeconds,
    }),
    { signal, timeoutMs: 600000 },
  );
  if (decoded.exitCode !== 0)
    throw new PermanentError(
      'TRANSCRIPTION_AUDIO_REJECTED',
      'The recording could not be decoded for transcription.',
    );
  const frames: EnergyFrame[] = [];
  let pending = Buffer.alloc(0);
  let sample = 0;
  for await (const chunk of createReadStream(path, { signal })) {
    const bytes = Buffer.concat([pending, chunk as Buffer]);
    let offset = 0;
    for (; offset + 640 <= bytes.length; offset += 640) {
      let square = 0;
      for (let j = 0; j < 640; j += 2) square += (bytes.readInt16LE(offset + j) / 32768) ** 2;
      frames.push({ startMs: sample / 16, rms: Math.sqrt(square / 320) });
      sample += 320;
    }
    pending = bytes.subarray(offset);
  }
  if (pending.length >= 2) {
    let square = 0;
    for (let j = 0; j + 1 < pending.length; j += 2) square += (pending.readInt16LE(j) / 32768) ** 2;
    frames.push({ startMs: sample / 16, rms: Math.sqrt(square / Math.floor(pending.length / 2)) });
  }
  const durationMs = Math.floor((await stat(path)).size / 32);
  // A sparse or unusually quiet source must reach Whisper untrimmed, where its no-speech
  // confidence can be assessed. Never turn a real microphone recording into an empty request.
  const plan = speechTrimPlan(frames, durationMs);
  return {
    path,
    durationMs,
    frames,
    ...plan,
    sourceVolume: {
      meanVolumeDb: volume('mean_volume'),
      maxVolumeDb: volume('max_volume'),
      isSilent: volume('mean_volume') === null && volume('max_volume') === null,
    },
  };
}

export async function renderSpeechChunk(
  audio: SpeechAudio,
  chunk: SpeechChunk,
  output: string,
  tools: SpeechTools,
  signal: AbortSignal,
) {
  const result = await runProcess(
    tools.ffmpegPath,
    speechChunkArgs({
      inputPath: audio.path,
      outputPath: output,
      ranges: chunk.ranges,
      threads: tools.threads,
    }),
    { signal, timeoutMs: 120000 },
  );
  if (result.exitCode !== 0)
    throw new PermanentError(
      'TRANSCRIPTION_AUDIO_REJECTED',
      'Speech could not be prepared for transcription.',
    );
  if ((await stat(output)).size >= 24000000)
    throw new PermanentError(
      'TRANSCRIPTION_CHUNK_TOO_LARGE',
      'The prepared audio exceeds the free transcription file limit.',
    );
}
