import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  auditLogs,
  eq,
  meetings,
  organization,
  people,
  documentFiles,
  invitation,
  shareLinks,
  progressSnapshots,
  meetingDocuments,
} from '@meeting-hub/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reviewFixture } from './support/review-fixture';
import { readDuplicatePlan } from '../src/modules/workspaces/duplicates';
import { deleteWorkspace } from '../src/modules/workspaces/lifecycle';
import {
  call,
  createTestApp,
  createUser,
  createWorkspace,
  testEnv,
  addMember,
  type TestApp,
} from './support/harness';

describe('workspace lifecycle safeguards', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t?.close());

  it('rejects case/whitespace variants and returns an existing workspace link', async () => {
    const owner = await createUser(t, 'lifecycle');
    const workspace = await createWorkspace(t, owner, 'ABCD Project');
    for (const name of [' abcd project ', 'ABCD   Project', 'abcd\tProject']) {
      const response = await call(t, owner, {
        method: 'POST',
        url: '/v1/workspaces',
        payload: { name },
      });
      expect(response.statusCode).toBe(409);
      expect(response.headers['content-type']).toContain('application/problem+json');
      expect(response.json()).toMatchObject({
        code: 'WORKSPACE_NAME_TAKEN',
        workspaceUrl: `/w/${workspace.slug}`,
      });
    }
    const other = await createUser(t, 'lifecycle');
    expect(
      (
        await call(t, other, {
          method: 'POST',
          url: '/v1/workspaces',
          payload: { name: 'abcd project' },
        })
      ).statusCode,
    ).toBe(201);
    await addMember(t, workspace.id, owner, other, 'member');
    expect(
      (
        await call(t, other, {
          method: 'POST',
          url: '/v1/workspaces',
          payload: { name: 'ABCD Project' },
        })
      ).statusCode,
    ).toBe(409);
  });

  it('serializes concurrent creates and persists idempotent retries', async () => {
    const owner = await createUser(t, 'lifecycle');
    const request = {
      method: 'POST' as const,
      url: '/v1/workspaces',
      payload: { name: 'Concurrent' },
    };
    const results = await Promise.all([call(t, owner, request), call(t, owner, request)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    const retry = {
      ...request,
      payload: { name: 'Retry' },
      headers: { 'idempotency-key': randomUUID() },
    };
    const same = await Promise.all([call(t, owner, retry), call(t, owner, retry)]);
    expect(same.map((r) => r.statusCode)).toEqual([201, 201]);
    expect(same[0].json()).toEqual(same[1].json());
    expect((await call(t, owner, retry)).json()).toEqual(same[0].json());
    expect((await call(t, owner, { ...retry, payload: { name: 'Changed' } })).statusCode).toBe(409);
    const audit = await t.deps.db.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.workspaceId, same[0].json<{ id: string }>().id));
    expect(audit.filter((r) => r.action === 'workspace.created')).toHaveLength(1);
  });

  it('onboarding returns the existing workspace even when submitted again with a different name', async () => {
    const owner = await createUser(t, 'onboarding');
    const existing = await createWorkspace(t, owner, 'Existing onboarding');
    const response = await call(t, owner, {
      method: 'POST',
      url: '/v1/workspaces',
      payload: { name: 'Accidental repeat', onboarding: true },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ id: existing.id });
    const list = await call(t, owner, { method: 'GET', url: '/v1/workspaces' });
    expect(list.json<{ workspaces: unknown[] }>().workspaces).toHaveLength(1);
  });

  it('running the demo seed twice retains the fixed workspace', async () => {
    const seed = () =>
      new Promise<number | null>((resolve, reject) => {
        const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/seed-demo.ts'], {
          env: {
            ...process.env,
            ...testEnv({
              NODE_ENV: 'development',
              TRANSCRIPTION_PROVIDER: 'fake',
              LLM_PROVIDER: 'fake',
            }),
          },
          stdio: 'ignore',
          windowsHide: true,
        });
        child.once('error', reject);
        child.once('exit', resolve);
      });
    expect(await seed()).toBe(0);
    const before = await t.deps.db.db
      .select()
      .from(organization)
      .where(eq(organization.slug, 'demo-project'));
    expect(before).toHaveLength(1);
    expect(await seed()).toBe(0);
    const after = await t.deps.db.db
      .select()
      .from(organization)
      .where(eq(organization.slug, 'demo-project'));
    expect(after).toEqual(before);
  });

  it('checks renames for every member, including case and whitespace', async () => {
    const owner = await createUser(t, 'lifecycle');
    await createWorkspace(t, owner, 'First Project');
    const second = await createWorkspace(t, owner, 'Second');
    const response = await call(t, owner, {
      method: 'PATCH',
      url: `/v1/workspaces/${second.id}`,
      payload: { name: ' first  PROJECT ' },
    });
    expect(response.statusCode).toBe(409);
    expect(
      (
        await call(t, owner, {
          method: 'PATCH',
          url: `/v1/workspaces/${second.id}`,
          payload: { name: 'Renamed' },
        })
      ).statusCode,
    ).toBe(200);
  });

  it("rename does not disclose another member's private workspace", async () => {
    const owner = await createUser(t, 'rename-owner');
    const colleague = await createUser(t, 'rename-colleague');
    const shared = await createWorkspace(t, owner, 'Shared rename');
    const privateWorkspace = await createWorkspace(t, colleague, 'Private rename');
    await addMember(t, shared.id, owner, colleague, 'member');
    const response = await call(t, owner, {
      method: 'PATCH',
      url: `/v1/workspaces/${shared.id}`,
      payload: { name: privateWorkspace.name },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).not.toHaveProperty('workspaceUrl');
    expect(response.json<{ detail: string }>().detail).not.toContain(privateWorkspace.name);
  });

  it('requires owner and exact confirmation; purges storage and cascading data with a durable audit', async () => {
    const owner = await createUser(t, 'lifecycle');
    const workspace = await createWorkspace(t, owner, 'Delete me');
    const admin = await createUser(t, 'lifecycle');
    await addMember(t, workspace.id, owner, admin, 'admin');
    const request = {
      method: 'DELETE' as const,
      url: `/v1/workspaces/${workspace.id}`,
      payload: { confirmation: workspace.name },
    };
    expect((await call(t, admin, request)).statusCode).toBe(403);
    expect(
      (await call(t, owner, { ...request, payload: { confirmation: 'delete me' } })).statusCode,
    ).toBe(400);
    await t.deps.db.db.insert(meetings).values({
      workspaceId: workspace.id,
      title: 'Disposable',
      occurredAt: new Date(),
      createdBy: owner.userId,
    });
    const keys = [`ws/${workspace.id}/pdf/example`, `temp/ws/${workspace.id}/original/example`];
    for (const key of keys)
      await t.deps.storage.uploadBuffer(key, Buffer.from('fixture'), {
        contentType: 'application/octet-stream',
      });
    expect((await call(t, owner, request)).statusCode).toBe(204);
    expect(
      await t.deps.db.db.select().from(organization).where(eq(organization.id, workspace.id)),
    ).toEqual([]);
    expect(
      await t.deps.db.db.select().from(meetings).where(eq(meetings.workspaceId, workspace.id)),
    ).toEqual([]);
    expect(
      await t.deps.db.db.select().from(people).where(eq(people.workspaceId, workspace.id)),
    ).toEqual([]);
    expect(await t.deps.storage.listKeys(`ws/${workspace.id}/`)).toEqual([]);
    expect(await t.deps.storage.listKeys(`temp/ws/${workspace.id}/`)).toEqual([]);
    expect(
      (
        await t.deps.db.db.select().from(auditLogs).where(eq(auditLogs.workspaceId, workspace.id))
      ).map((r) => r.action),
    ).toContain('workspace.deleted');
  });

  it('purges related PDFs, invitations, share links, documents and snapshots', async () => {
    const owner = await createUser(t, 'purge-related');
    const workspace = await createWorkspace(t, owner, 'Purge related');
    const fixture = await reviewFixture(t, workspace.id, owner.userId);
    const key = `ws/${workspace.id}/meetings/${fixture.meetingId}/pdf/fixture`;
    await t.deps.storage.uploadBuffer(key, Buffer.from('pdf fixture'), {
      contentType: 'application/pdf',
    });
    await t.deps.db.db.insert(documentFiles).values({
      workspaceId: workspace.id,
      meetingId: fixture.meetingId,
      revisionId: fixture.documentId,
      storageKey: key,
      size: 11,
      meetingDateTime: new Date().toISOString(),
    });
    await t.deps.db.db.insert(shareLinks).values({
      workspaceId: workspace.id,
      meetingId: fixture.meetingId,
      createdBy: owner.userId,
      tokenHash: 'b'.repeat(64),
      scope: 'document',
      expiresAt: new Date(Date.now() + 3600000),
    });
    expect(
      (
        await call(t, owner, {
          method: 'POST',
          url: `/v1/workspaces/${workspace.id}/invitations`,
          payload: { email: 'purge-invitation@example.test', role: 'member' },
        })
      ).statusCode,
    ).toBe(201);
    await t.deps.progress.snapshot(workspace.id);
    expect(
      await t.deps.db.db
        .select()
        .from(progressSnapshots)
        .where(eq(progressSnapshots.workspaceId, workspace.id)),
    ).toHaveLength(1);
    expect(
      (
        await call(t, owner, {
          method: 'DELETE',
          url: `/v1/workspaces/${workspace.id}`,
          payload: { confirmation: workspace.name },
        })
      ).statusCode,
    ).toBe(204);
    for (const table of [documentFiles, shareLinks, progressSnapshots, meetingDocuments]) {
      expect(
        await t.deps.db.db.select().from(table).where(eq(table.workspaceId, workspace.id)),
      ).toEqual([]);
    }
    expect(
      await t.deps.db.db
        .select()
        .from(invitation)
        .where(eq(invitation.organizationId, workspace.id)),
    ).toEqual([]);
    expect(await t.deps.storage.headObject(key)).toBeNull();
  });

  it('cleanup dry run keeps oldest and deletion rechecks emptiness and oldest', async () => {
    const owner = await createUser(t, 'lifecycle');
    const oldest = await createWorkspace(t, owner, 'Legacy duplicate');
    const newer = await createWorkspace(t, owner, 'Legacy second');
    // Historical rows predate name validation.
    await t.deps.db.db
      .update(organization)
      .set({ name: 'LEGACY  duplicate' })
      .where(eq(organization.id, newer.id));
    const plan = (await readDuplicatePlan(t.deps.db.db)).find((group) =>
      group.some((r) => r.id === oldest.id),
    )!;
    expect(plan.find((r) => r.id === oldest.id)?.wouldDelete).toBe(false);
    expect(plan.find((r) => r.id === newer.id)?.wouldDelete).toBe(true);
    const actor = { workspaceId: oldest.id, userId: owner.userId, role: 'owner' as const };
    await expect(
      deleteWorkspace(t.deps.db.db, t.deps.storage, actor, oldest.name, true),
    ).rejects.toMatchObject({ code: 'KEEP_OLDEST' });
    await t.deps.db.db
      .insert(meetings)
      .values({ workspaceId: newer.id, title: 'Protected', occurredAt: new Date() });
    await expect(
      deleteWorkspace(
        t.deps.db.db,
        t.deps.storage,
        { ...actor, workspaceId: newer.id },
        'LEGACY  duplicate',
        true,
      ),
    ).rejects.toMatchObject({ code: 'WORKSPACE_NOT_EMPTY' });
  });
});
