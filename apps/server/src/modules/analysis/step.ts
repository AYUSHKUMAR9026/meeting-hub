import { createHash } from 'node:crypto';

import {
  actionItems,
  and,
  asc,
  decisions,
  eq,
  evidence,
  lte,
  meetingDocuments,
  people,
  processingSteps,
  sql,
  transcriptSegments,
  transcriptSpeakers,
  transcripts,
  workspaceSettings,
  workspaceCategories,
  user,
} from '@meeting-hub/db';
import { z } from 'zod';

import type { Database, Transaction } from '../../lib/db';
import { speechAssessment } from '../../lib/generation';
import { PermanentError } from '../../lib/errors';
import { ProviderRetryError } from '../../lib/ai-quota';
import { assertExternalAiEnabled } from '../workspaces';
import type { RunRef, StepDefinition } from '../processing';
import {
  chunkByBudget,
  CONTEXT_BUDGET,
  extractionJsonSchema,
  extractionSchema,
  guardCitations,
  mergeItems,
  PROMPT_VERSION,
  promptFor,
  summaryJsonSchema,
  summarySchema,
  systemPrompt,
  repairExtraction,
  type Extraction,
  type Summary,
} from './extraction';
import type { LlmOptions, LlmProvider } from './provider';

type Document = typeof meetingDocuments.$inferSelect;
type Segment = typeof transcriptSegments.$inferSelect;
type Speaker = {
  id: string;
  label: string;
  name: string;
  displayName: string | null;
  personId: string | null;
};
type SavedResult = { key: string; value: unknown };

const MAX_TIMEOUT = 20 * 60_000;
const budgetError = () =>
  new PermanentError(
    'ANALYSIS_INPUT_LIMIT',
    'The transcript exceeds the analysis input token budget.',
  );
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

async function withoutContent<T>(work: () => PromiseLike<T>): Promise<T> {
  try {
    return await work();
  } catch {
    // Drizzle errors may contain SQL parameters holding extracted meeting content.
    throw new Error('Could not persist the meeting analysis.');
  }
}

async function publish(
  tx: Transaction,
  document: Document,
  result: Extraction,
  segments: Segment[],
  speakers: Speaker[],
  lowConfidence: boolean,
) {
  const { workspaceId, transcriptId, meetingId } = document;
  const documentId = document.id;
  const vocabulary = await tx
    .select({ key: workspaceCategories.key, name: workspaceCategories.name })
    .from(workspaceCategories)
    .where(eq(workspaceCategories.workspaceId, workspaceId));
  const indexes = new Map(segments.map(({ idx, id }) => [idx, id]));
  const addEvidence = async (
    itemType: 'decision' | 'action_item',
    rows: { id: string; idx: number }[],
    items: { segment_idx: number[] }[],
  ) => {
    const links = rows.flatMap(({ id, idx }) =>
      items[idx]!.segment_idx.map((segment) => ({
        workspaceId,
        documentId,
        transcriptId,
        itemType,
        itemId: id,
        segmentId: indexes.get(segment)!,
      })),
    );
    for (let i = 0; i < links.length; i += 1000)
      await tx.insert(evidence).values(links.slice(i, i + 1000));
  };
  await withoutContent(async () => {
    if (result.decisions.length) {
      const rows = await tx
        .insert(decisions)
        .values(
          result.decisions.map(({ title, description, rationale, category, segment_idx }, idx) => ({
            category: normalizeCategory(category, vocabulary.length ? vocabulary : undefined),
            statedBy: deriveStatedBy(segment_idx, segments, speakers),
            workspaceId,
            documentId,
            transcriptId,
            idx,
            title,
            description,
            rationale,
            lowConfidence,
          })),
        )
        .returning({ id: decisions.id, idx: decisions.idx });
      await addEvidence('decision', rows, result.decisions);
    }
    if (result.action_items.length) {
      const rows = await tx
        .insert(actionItems)
        .values(
          result.action_items.map(
            ({ title, description, owner_speaker, due_date, category, segment_idx }, idx) => {
              const matches =
                owner_speaker === null
                  ? []
                  : speakers.filter((speaker) =>
                      [speaker.label, speaker.name].some(
                        (name) => name.toLowerCase() === owner_speaker.trim().toLowerCase(),
                      ),
                    );
              const owner = matches.length === 1 ? matches[0] : undefined;
              return {
                category: normalizeCategory(category, vocabulary.length ? vocabulary : undefined),
                statedBy: deriveStatedBy(segment_idx, segments, speakers),
                workspaceId,
                documentId,
                transcriptId,
                idx,
                title,
                description,
                dueDate: due_date,
                lowConfidence,
                ownerSpeakerId: owner?.id ?? null,
                ownerPersonId: owner?.personId ?? null,
              };
            },
          ),
        )
        .returning({ id: actionItems.id, idx: actionItems.idx });
      await addEvidence('action_item', rows, result.action_items);
    }
    await tx
      .update(meetingDocuments)
      .set({ isCurrent: false })
      .where(
        and(
          eq(meetingDocuments.workspaceId, workspaceId),
          eq(meetingDocuments.meetingId, meetingId),
          eq(meetingDocuments.isCurrent, true),
        ),
      );
    await tx
      .update(meetingDocuments)
      .set({
        isCurrent: true,
        status: 'completed',
        summary: result.summary,
        checkpoints: [],
        lowConfidence,
      })
      .where(
        and(eq(meetingDocuments.workspaceId, workspaceId), eq(meetingDocuments.id, documentId)),
      );
  });
}

export function analyzeStep({
  db,
  provider,
  queue,
  maxInputTokens,
  minimumWords = 20,
}: {
  db: Database;
  provider: LlmProvider;
  queue: string;
  maxInputTokens: number;
  minimumWords?: number;
}): StepDefinition {
  const find = async (run: RunRef) => {
    const [document] = await db
      .select()
      .from(meetingDocuments)
      .where(
        and(
          eq(meetingDocuments.processingRunId, run.id),
          eq(meetingDocuments.workspaceId, run.workspaceId),
        ),
      );
    return document;
  };
  return {
    name: 'analyze',
    queue,
    runStatus: 'analyzing',
    maxAttempts: 4,
    timeoutMs: MAX_TIMEOUT,
    backoffMs: 2000,
    weight: 2,
    external: true,
    isAlreadyDone: async (run) => (await find(run))?.status === 'completed',
    async execute(ctx) {
      const { workspaceId, meetingId } = ctx.run;
      const contextBudget = provider.contextBudget ?? CONTEXT_BUDGET;
      const previous = await find(ctx.run);
      const [transcript] = await db
        .select({ id: transcripts.id })
        .from(transcripts)
        .where(
          and(
            eq(transcripts.workspaceId, workspaceId),
            eq(transcripts.meetingId, meetingId),
            previous ? eq(transcripts.id, previous.transcriptId) : eq(transcripts.isCurrent, true),
            eq(transcripts.status, 'completed'),
          ),
        );
      if (!transcript)
        throw new PermanentError(
          'ANALYSIS_TRANSCRIPT_MISSING',
          'There is no transcript to analyze.',
        );
      const transcriptId = transcript.id;
      const [segments, roster, [settings]] = await Promise.all([
        db
          .select()
          .from(transcriptSegments)
          .where(
            and(
              eq(transcriptSegments.workspaceId, workspaceId),
              eq(transcriptSegments.transcriptId, transcriptId),
            ),
          )
          .orderBy(asc(transcriptSegments.idx)),
        db
          .select({
            id: transcriptSpeakers.id,
            label: transcriptSpeakers.label,
            displayName: transcriptSpeakers.displayName,
            personId: transcriptSpeakers.personId,
            personName: people.displayName,
            userName: user.name,
          })
          .from(transcriptSpeakers)
          .leftJoin(user, eq(user.id, transcriptSpeakers.userId))
          .leftJoin(
            people,
            and(eq(people.id, transcriptSpeakers.personId), eq(people.workspaceId, workspaceId)),
          )
          .where(
            and(
              eq(transcriptSpeakers.workspaceId, workspaceId),
              eq(transcriptSpeakers.transcriptId, transcriptId),
            ),
          ),
        db
          .select({ glossary: workspaceSettings.glossary })
          .from(workspaceSettings)
          .where(eq(workspaceSettings.workspaceId, workspaceId)),
      ]);
      const speakers = roster.map(({ id, label, displayName, personId, personName, userName }) => ({
        id,
        label,
        name: displayName ?? personName ?? label,
        displayName: personName ?? userName ?? displayName,
        personId,
      }));
      const bySpeaker = new Map(speakers.map((speaker) => [speaker.id, speaker]));
      const sources = segments.map((segment) => {
        const speaker = bySpeaker.get(segment.speakerId)!;
        return { idx: segment.idx, speaker: speaker.label, name: speaker.name, text: segment.text };
      });
      const categories = await db
        .select({ key: workspaceCategories.key, name: workspaceCategories.name })
        .from(workspaceCategories)
        .where(eq(workspaceCategories.workspaceId, workspaceId));
      const rawBytes = sources.reduce((sum, row) => sum + Buffer.byteLength(row.text), 0);
      const deadlineAt = new Date(
        ctx.startedAt.getTime() + Math.min(MAX_TIMEOUT, 90_000 + rawBytes * 8),
      );
      const timeLeft = deadlineAt.getTime() - Date.now();
      const timedOut = new PermanentError(
        'STEP_TIMED_OUT',
        'Meeting analysis took too long and was stopped.',
      );
      if (timeLeft <= 0) throw timedOut;
      await ctx.setDeadline(deadlineAt);
      const timer = AbortSignal.timeout(timeLeft);
      const signal = AbortSignal.any([ctx.signal, timer]);
      if (rawBytes > maxInputTokens) throw budgetError();

      const document =
        previous ??
        (
          await db
            .insert(meetingDocuments)
            .values({
              workspaceId,
              meetingId,
              transcriptId,
              processingRunId: ctx.run.id,
              model: provider.model,
              promptVersion: PROMPT_VERSION,
            })
            .returning()
        )[0]!;
      if (document.model !== provider.model || document.promptVersion !== PROMPT_VERSION)
        throw new PermanentError(
          'ANALYSIS_CONFIGURATION_CHANGED',
          'Analysis settings changed. Start a new analysis run.',
        );
      const documentScope = and(
        eq(meetingDocuments.workspaceId, workspaceId),
        eq(meetingDocuments.id, document.id),
        eq(meetingDocuments.status, 'pending'),
      );
      const assessment = speechAssessment(sources, minimumWords);
      const identity = {
        provider: provider.name ?? (provider.external === false ? 'fake' : 'unknown'),
        model: provider.model,
        analysisStatus: assessment.status,
        llmUsed: false,
      };
      const stepScope = and(
        eq(processingSteps.runId, ctx.run.id),
        eq(processingSteps.workspaceId, workspaceId),
        eq(processingSteps.name, 'analyze'),
      );
      await db
        .update(processingSteps)
        .set({ metadata: sql`${processingSteps.metadata} || ${JSON.stringify(identity)}::jsonb` })
        .where(stepScope);
      if (assessment.status !== 'summarized') {
        const result = {
          summary: {
            paragraph:
              assessment.status === 'no_speech'
                ? 'No speech detected.'
                : 'Too little speech to summarize.',
            bullets: [],
          },
          decisions: [],
          action_items: [],
        };
        return {
          commit: ({ tx }) => publish(tx, document, result, segments, speakers, false),
          discard: () => Promise.resolve(),
        };
      }
      if (provider.external !== false) await assertExternalAiEnabled(db, workspaceId);
      const glossary = (settings?.glossary ?? []).slice(0, 60);
      const overhead =
        Buffer.byteLength(promptFor('extract', { glossary, segments: [] }) + systemPrompt) + 2000;
      const chunkBudget = contextBudget - overhead;
      const chunks = chunkByBudget(sources, chunkBudget);
      const saved = new Map(
        (document.checkpoints as SavedResult[]).map(({ key, value }) => [key, value]),
      );
      let lowConfidence = document.lowConfidence;
      const markRepaired = async () => {
        lowConfidence = true;
        await db.update(meetingDocuments).set({ lowConfidence: true }).where(documentScope);
      };

      async function generate<T>(
        prompt: string,
        shape: z.ZodType<T>,
        jsonSchema: Record<string, unknown>,
        options: Omit<LlmOptions, 'signal'>,
      ): Promise<T> {
        const key = hash(prompt);
        const previousResult = shape.safeParse(saved.get(key));
        if (previousResult.success) return previousResult.data;
        const validationKey = key + '.validation';
        const priorIssues = z.array(z.string()).safeParse(saved.get(validationKey));
        const correctedPrompt = (issues: string[]) =>
          `${prompt}\nCorrect these schema validation errors: ${issues.join(', ')}. Return only matching JSON.`;
        let currentPrompt = priorIssues.success ? correctedPrompt(priorIssues.data) : prompt;
        for (let attempt = priorIssues.success ? 1 : 0; attempt < 2; attempt++) {
          await ctx.checkpoint();
          signal.throwIfAborted();
          const estimate =
            Buffer.byteLength(currentPrompt + systemPrompt + JSON.stringify(jsonSchema)) + 512;
          if (estimate > contextBudget)
            throw new PermanentError(
              'ANALYSIS_CONTEXT_LIMIT',
              'Analysis input exceeds the per-request context budget.',
            );
          const [reserved] = await db
            .update(meetingDocuments)
            .set({ budgetTokens: sql`${meetingDocuments.budgetTokens} + ${estimate}` })
            .where(
              and(documentScope, lte(meetingDocuments.budgetTokens, maxInputTokens - estimate)),
            )
            .returning({ budgetTokens: meetingDocuments.budgetTokens });
          if (!reserved) {
            await ctx.checkpoint();
            throw budgetError();
          }
          let usage;
          try {
            usage = await provider.generateStructured(currentPrompt, jsonSchema, {
              ...options,
              signal,
              beforeRequest: async () => {
                await ctx.checkpoint();
                if (provider.external !== false) await assertExternalAiEnabled(db, workspaceId);
              },
            });
          } catch (error) {
            if (error instanceof ProviderRetryError && error.quota)
              await db
                .update(meetingDocuments)
                .set({ budgetTokens: sql`${meetingDocuments.budgetTokens} - ${estimate}` })
                .where(documentScope);
            throw error;
          }
          let validated = shape.safeParse(usage.result);
          const actual = {
            provider: usage.provider ?? identity.provider,
            model: usage.model ?? provider.model,
            llmUsed: true,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
          };
          await db
            .update(processingSteps)
            .set({ metadata: sql`${processingSteps.metadata} || ${JSON.stringify(actual)}::jsonb` })
            .where(stepScope);
          if (!validated.success && attempt === 1 && options.task === 'extract') {
            const repaired = repairExtraction(usage.result);
            if (repaired) {
              validated = shape.safeParse(repaired);
              if (validated.success) await markRepaired();
            }
          }
          if (attempt > 0 && validated.success) await markRepaired();
          const overrun = Math.max(0, usage.inputTokens - estimate);
          const checkpoint = validated.success ? [{ key, value: validated.data }] : [];
          const [charged] = await withoutContent(() =>
            db
              .update(meetingDocuments)
              .set({
                inputTokens: sql`${meetingDocuments.inputTokens} + ${usage.inputTokens}`,
                outputTokens: sql`${meetingDocuments.outputTokens} + ${usage.outputTokens}`,
                budgetTokens: sql`${meetingDocuments.budgetTokens} + ${overrun}`,
                checkpoints: sql`${meetingDocuments.checkpoints} || ${JSON.stringify(checkpoint)}::jsonb`,
              })
              .where(documentScope)
              .returning({ budgetTokens: meetingDocuments.budgetTokens }),
          );
          if (!charged || charged.budgetTokens > maxInputTokens) throw budgetError();
          if (validated.success) return validated.data;
          const issues = validated.error.issues
            .slice(0, 8)
            .map(({ path, code }) => `${path.map(String).join('.') || 'root'} (${code})`);
          await withoutContent(() =>
            db
              .update(meetingDocuments)
              .set({
                checkpoints: sql`${meetingDocuments.checkpoints} || ${JSON.stringify([{ key: validationKey, value: issues }])}::jsonb`,
              })
              .where(documentScope),
          );
          saved.set(validationKey, issues);
          currentPrompt = correctedPrompt(issues);
        }
        throw new PermanentError(
          'ANALYSIS_INVALID_OUTPUT',
          'The provider returned invalid meeting analysis twice.',
        );
      }

      try {
        const partials: Extraction[] = [];
        for (const [index, batch] of chunks.entries()) {
          ctx.progress(index / (chunks.length + 1), 'extracting meeting details');
          const segmentIndexes = batch.map(({ idx }) => idx);
          const partial = await generate(
            promptFor('extract', { glossary, categories, segments: batch }),
            extractionSchema,
            extractionJsonSchema,
            { task: 'extract', segmentIndexes },
          );
          const guarded = guardCitations(partial, new Set(segmentIndexes));
          if (JSON.stringify(guarded) !== JSON.stringify(partial)) await markRepaired();
          partials.push(guarded);
        }

        let summaries = partials.map(({ summary }) => summary);
        while (summaries.length > 1) {
          ctx.progress(0.9, 'combining meeting summaries');
          const groups = chunkByBudget(summaries, contextBudget - 4000);
          if (groups.length === summaries.length)
            throw new PermanentError(
              'ANALYSIS_CONTEXT_LIMIT',
              'The partial summaries are too large to combine.',
            );
          const next: Summary[] = [];
          for (const group of groups) {
            next.push(
              group.length === 1
                ? group[0]!
                : await generate(promptFor('summarize', group), summarySchema, summaryJsonSchema, {
                    task: 'summarize',
                    segmentIndexes: [],
                  }),
            );
          }
          summaries = next;
        }

        const result = {
          summary: summaries[0] ?? {
            paragraph: 'No speech was detected in this recording.',
            bullets: [],
          },
          decisions: mergeItems(partials.flatMap((partial) => partial.decisions)).slice(0, 200),
          action_items: mergeItems(partials.flatMap((partial) => partial.action_items)).slice(
            0,
            200,
          ),
        };
        return {
          commit: ({ tx }) => publish(tx, document, result, segments, speakers, lowConfidence),
          discard: () => Promise.resolve(),
        };
      } catch (error) {
        if (timer.aborted) throw timedOut;
        throw error;
      }
    },
  };
}
import { deriveStatedBy, normalizeCategory } from '@meeting-hub/contracts';
