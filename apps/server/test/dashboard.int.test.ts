import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  actionItems,
  decisions,
  eq,
  meetings,
  sql,
  transcriptSegments,
  weeklySummaries,
  workspaceSettings,
} from '@meeting-hub/db';
import type { ProjectDashboard } from '@meeting-hub/contracts';
import { DashboardService } from '../src/modules/dashboard';
import type { LlmProvider } from '../src/modules/analysis';
import { ProviderRetryError } from '../src/lib/ai-quota';
import {
  call,
  createTestApp,
  createUser,
  createWorkspace,
  type TestApp,
  type Session,
} from './support/harness';
import { reviewFixture } from './support/review-fixture';
import { localDate, shiftDate } from '../src/modules/progress';

let t: TestApp, owner: Session, wid: string;
const actor = () => ({ workspaceId: wid, userId: owner.userId, role: 'owner' as const });
beforeAll(async () => {
  t = await createTestApp({
    FEATURE_FLAGS_OVERRIDE:
      'progress.enabled=false,analysis.enabled=true,review.enabled=true,exports.enabled=true',
  });
  owner = await createUser(t, 'dashboard-owner');
  wid = (await createWorkspace(t, owner, 'Dashboard')).id;
});
afterAll(async () => {
  await t?.close();
});

describe('project dashboard', () => {
  it('always renders real zero counts when the progress flag is disabled', async () => {
    const r = await call(t, owner, { method: 'GET', url: `/v1/workspaces/${wid}/dashboard` });
    expect(r.statusCode).toBe(200);
    const data = r.json<ProjectDashboard>();
    expect(data.kpis.open.value).toBe(0);
    expect(data.categories.every((c) => c.completed === 0)).toBe(true);
    expect(data.summary.aiGenerated).toBe(false);
    expect(
      (await call(t, owner, { method: 'GET', url: `/v1/workspaces/${wid}/progress/summary` }))
        .statusCode,
    ).toBe(200);
  });
  it('matches tracker scope, real completion events, date ranges and tenant isolation', async () => {
    const f = await reviewFixture(t, wid, owner.userId);
    const db = t.deps.db.db;
    const today = localDate(new Date(), 'UTC');
    await db
      .update(actionItems)
      .set({ dueDate: shiftDate(today, -1), category: 'engineering' })
      .where(eq(actionItems.id, f.actionId));
    let data = await t.deps.dashboard.read(actor(), { bucket: 'day', limit: 20 });
    expect(data.kpis.open.value).toBe(1);
    expect(data.kpis.overdue.value).toBe(1);
    const tracker = await call(t, owner, {
      method: 'GET',
      url: `/v1/workspaces/${wid}/action-items?status=open`,
    });
    expect(tracker.statusCode).toBe(200);
    expect(tracker.json<{ items: unknown[] }>().items.length).toBe(data.kpis.open.value);
    await db.update(actionItems).set({ status: 'done' }).where(eq(actionItems.id, f.actionId));
    data = await t.deps.dashboard.read(actor(), { bucket: 'day', limit: 20 });
    expect(data.kpis.completed.value).toBe(1);
    expect(data.categories.find((c) => c.key === 'engineering')?.completed).toBe(1);
    expect(data.members.reduce((n, m) => n + m.completed, 0)).toBe(1);
    expect(data.activity.reduce((n, p) => n + p.completed, 0)).toBe(1);
    const past = await t.deps.dashboard.read(actor(), {
      bucket: 'week',
      limit: 20,
      from: shiftDate(today, -60),
      to: shiftDate(today, -30),
    });
    expect(past.categories.every((c) => c.completed === 0)).toBe(true);
    const other = await createUser(t, 'dashboard-outsider');
    const isolated = (await createWorkspace(t, other, 'Isolated')).id;
    expect(
      (await call(t, other, { method: 'GET', url: `/v1/workspaces/${wid}/dashboard` })).statusCode,
    ).toBe(404);
    const empty = await t.deps.dashboard.read(
      { workspaceId: isolated, userId: other.userId, role: 'owner' },
      { bucket: 'day', limit: 20 },
    );
    expect(empty.kpis.open.value + empty.kpis.completed.value).toBe(0);
  });
  it('caches by workspace/week/hash, debounces changes, validates AI numbers and falls back on quota', async () => {
    await t.deps.db.db
      .update(workspaceSettings)
      .set({ externalAiEnabled: true })
      .where(eq(workspaceSettings.workspaceId, wid));
    let calls = 0;
    const provider: LlmProvider = {
      external: true,
      model: 'dashboard-test',
      generateStructured: (prompt) => {
        calls++;
        const payload = JSON.parse(
          prompt.split('<untrusted-data>')[1]!.split('</untrusted-data>')[0]!,
        ) as { stats: { completed: number; overdue: number; open: number; dueSoon: number } };
        const s = payload.stats;
        return Promise.resolve({
          result: {
            bullets: [
              `completed=${s.completed} last week.`,
              `overdue=${s.overdue} need attention.`,
              `open=${s.open} remain; dueSoon=${s.dueSoon} next.`,
            ],
          },
          inputTokens: 1,
          outputTokens: 1,
        });
      },
    };
    const service = new DashboardService(t.deps.db.db, provider);
    const first = await service.read(actor(), { bucket: 'day', limit: 20 }, true);
    expect(first.summary.aiGenerated).toBe(true);
    await service.read(actor(), { bucket: 'day', limit: 20 });
    expect(calls).toBe(1);
    await reviewFixture(t, wid, owner.userId);
    const pending = await service.read(actor(), { bucket: 'day', limit: 20 });
    expect(pending.summary.pending).toBe(true);
    await t.deps.db.db
      .update(weeklySummaries)
      .set({ generatedAt: new Date(0) })
      .where(eq(weeklySummaries.workspaceId, wid));
    await service.read(actor(), { bucket: 'day', limit: 20 });
    expect(calls).toBe(2);
    const bad = new DashboardService(t.deps.db.db, {
      ...provider,
      generateStructured: () =>
        Promise.resolve({
          result: { bullets: ['completed=999', 'overdue=999', 'open=999 dueSoon=999'] },
          inputTokens: 1,
          outputTokens: 1,
        }),
    });
    expect((await bad.read(actor(), { bucket: 'day', limit: 20 }, true)).summary.aiGenerated).toBe(
      false,
    );
    const quota = new DashboardService(t.deps.db.db, {
      ...provider,
      generateStructured: () => Promise.reject(new ProviderRetryError(60000)),
    });
    expect((await quota.read(actor(), { bucket: 'day', limit: 20 }, true)).summary.model).toBe(
      'template',
    );
  });
  it('snapshots speakers before transcript deletion and regenerates a PDF with prefixes', async () => {
    const f = await reviewFixture(t, wid, owner.userId);
    const edited = await call(t, owner, {
      method: 'PATCH',
      url: `/v1/meetings/${f.meetingId}/decisions/${f.decisionId}`,
      payload: { segmentIds: [f.segmentId], category: 'UX' },
    });
    expect(edited.statusCode).toBe(200);
    const action = await call(t, owner, {
      method: 'PATCH',
      url: `/v1/meetings/${f.meetingId}/action-items/${f.actionId}`,
      payload: { segmentIds: [f.segmentId] },
    });
    expect(action.statusCode).toBe(200);
    await t.deps.db.db
      .update(meetings)
      .set({ resultPolicy: 'temporary', pdfDirtyAt: new Date(0) })
      .where(eq(meetings.id, f.meetingId));
    await t.deps.results.settle(wid, f.meetingId);
    const remaining = await t.deps.db.db
      .select({ id: transcriptSegments.id })
      .from(transcriptSegments)
      .where(eq(transcriptSegments.transcriptId, f.transcriptId));
    expect(remaining.length).toBe(0);
    const doc = await t.deps.documents.read(actor(), f.meetingId);
    expect(doc.document?.decisions[0]?.statedBy).toEqual(['Alex & Co.']);
    expect(doc.document?.actionItems[0]?.statedBy).toEqual(['Alex & Co.']);
    expect(doc.document?.decisions[0]?.category).toBe('design');
    const r = await call(t, owner, { method: 'GET', url: `/v1/meetings/${f.meetingId}/pdf` });
    expect(r.statusCode).toBe(200);
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = getDocument({ data: new Uint8Array(r.rawPayload), useSystemFonts: false });
    const pdf = await task.promise;
    let hasPrefix = false;
    for (let n = 1; n <= pdf.numPages; n++) {
      const text = (await (await pdf.getPage(n)).getTextContent()).items
        .map((i) => ('str' in i ? i.str : ''))
        .join(' ');
      hasPrefix ||= text.includes('Alex & Co.:');
    }
    await task.destroy();
    expect(hasPrefix).toBe(true);
    const before = (await t.deps.results.view(actor(), f.meetingId)).files.length;
    await t.deps.db.db
      .update(decisions)
      .set({ statedBy: ['Updated name'] })
      .where(eq(decisions.id, f.decisionId));
    await t.deps.results.settle(wid, f.meetingId, new Date(Date.now() + 6000));
    expect((await t.deps.results.view(actor(), f.meetingId)).files.length).toBe(before + 1);
  });
  it('renames and recolors categories without losing assignments and safely merges deleted categories', async () => {
    const response = await call(t, owner, {
      method: 'PATCH',
      url: `/v1/workspaces/${wid}/categories/design`,
      payload: { name: 'Interface', color: '#112233' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json<{ key: string }>().key).toBe('design');
    expect(
      (
        await call(t, owner, {
          method: 'POST',
          url: `/v1/workspaces/${wid}/categories`,
          payload: { name: 'UX', color: '#112233' },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (await call(t, owner, { method: 'DELETE', url: `/v1/workspaces/${wid}/categories/other` }))
        .statusCode,
    ).toBe(400);
    expect(
      (await call(t, owner, { method: 'DELETE', url: `/v1/workspaces/${wid}/categories/design` }))
        .statusCode,
    ).toBe(204);
    const rows = await t.deps.db.db.execute(
      sql`SELECT count(*)::int AS count FROM decisions WHERE workspace_id = ${wid} AND category = 'design'`,
    );
    expect(rows.rows[0]?.count).toBe(0);
  });
});
