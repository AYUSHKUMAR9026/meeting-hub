import { createHash } from 'node:crypto';
import {
  and,
  auditLogs,
  eq,
  inArray,
  member,
  meetings,
  organization,
  people,
  recordings,
  sql,
  workspaceSettings,
  type Database,
} from '@meeting-hub/db';
import { normalizeTimezone } from '@meeting-hub/contracts';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../lib/errors';
import type { CurrentUser, WorkspaceActor } from '../auth';
import type { ObjectStorage } from '../media';

export const cleanWorkspaceName = (name: string) => name.trim().replace(/\s+/gu, ' ');
export const normalizedWorkspaceName = (name: string) => cleanWorkspaceName(name).toLowerCase();

// Shared by creation, rename and cleanup. The check and all writes use the same transaction.
export async function withWorkspaceNames<T>(db: Database, fn: (tx: Database) => Promise<T>) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('workspace-names', 0))`);
    return fn(tx);
  });
}

async function assertAvailable(
  db: Database,
  userIds: string[],
  name: string,
  excluding?: string,
  viewerUserId = userIds[0],
) {
  const rows = await db
    .select({
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      userId: member.userId,
    })
    .from(member)
    .innerJoin(organization, eq(member.organizationId, organization.id))
    .where(inArray(member.userId, userIds))
    .orderBy(organization.createdAt, organization.id);
  const conflicts = rows.filter(
    (r) =>
      userIds.includes(r.userId) &&
      r.id !== excluding &&
      normalizedWorkspaceName(r.name) === normalizedWorkspaceName(name),
  );
  const conflict = conflicts.find((r) => r.userId === viewerUserId) ?? conflicts[0];
  if (conflict && conflict.userId !== viewerUserId)
    throw new ConflictError(
      'WORKSPACE_NAME_TAKEN',
      'A member already belongs to a workspace with that name. Choose another name.',
    );
  if (conflict)
    throw new ConflictError(
      'WORKSPACE_NAME_TAKEN',
      `You already have a workspace called ${conflict.name}. Open it.`,
      { details: { workspaceUrl: `/w/${conflict.slug}` } },
    );
}

export async function createWorkspaceAtomic(
  db: Database,
  user: CurrentUser,
  input: {
    name: string;
    slug?: string | undefined;
    timezone?: string | undefined;
    onboarding?: boolean | undefined;
  },
  key: string | undefined,
  pickSlug: (tx: Database) => Promise<string>,
) {
  if (key !== undefined && (!key.trim() || key.length > 200))
    throw new BadRequestError('Idempotency-Key must contain between 1 and 200 characters.');
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify({
        name: normalizedWorkspaceName(input.name),
        slug: input.slug ?? null,
        timezone: normalizeTimezone(input.timezone ?? 'UTC'),
        onboarding: input.onboarding ?? false,
      }),
    )
    .digest('hex');
  return withWorkspaceNames(db, async (tx) => {
    if (key) {
      const { rows } = await tx.execute<{ workspace_id: string; fingerprint: string }>(sql`
        SELECT workspace_id, fingerprint FROM workspace_creation_keys
        WHERE user_id = ${user.id} AND key_hash = ${createHash('sha256').update(key).digest('hex')}`);
      if (rows[0]) {
        if (rows[0].fingerprint !== fingerprint)
          throw new ConflictError(
            'IDEMPOTENCY_KEY_REUSED',
            'This form was already submitted with different values. Reload to create another workspace.',
          );
        const [existing] = await tx
          .select()
          .from(organization)
          .where(eq(organization.id, rows[0].workspace_id));
        if (!existing) throw new NotFoundError('The workspace created by this form was deleted.');
        const [membership] = await tx
          .select()
          .from(member)
          .where(and(eq(member.organizationId, existing.id), eq(member.userId, user.id)));
        if (!membership) throw new NotFoundError('Workspace not found');
        return { workspace: existing, role: membership.role };
      }
    }
    if (input.onboarding) {
      const [existing] = await tx
        .select({ workspace: organization, role: member.role })
        .from(member)
        .innerJoin(organization, eq(member.organizationId, organization.id))
        .where(eq(member.userId, user.id))
        .orderBy(organization.createdAt, organization.id)
        .limit(1);
      if (existing) return existing;
    }
    await assertAvailable(tx, [user.id], input.name);
    const slug = await pickSlug(tx);
    const [workspace] = await tx
      .insert(organization)
      .values({ name: cleanWorkspaceName(input.name), slug })
      .returning();
    await tx
      .insert(member)
      .values({ organizationId: workspace!.id, userId: user.id, role: 'owner' });
    await tx
      .insert(workspaceSettings)
      .values({ workspaceId: workspace!.id, timezone: normalizeTimezone(input.timezone ?? 'UTC') });
    await tx.insert(people).values({
      workspaceId: workspace!.id,
      userId: user.id,
      displayName: user.name,
      email: user.email.toLowerCase(),
    });
    await tx.insert(auditLogs).values({
      workspaceId: workspace!.id,
      actorUserId: user.id,
      action: 'workspace.created',
      targetType: 'workspace',
      targetId: workspace!.id,
      metadata: {},
    });
    if (key)
      await tx.execute(sql`INSERT INTO workspace_creation_keys (user_id, key_hash, fingerprint, workspace_id)
      VALUES (${user.id}, ${createHash('sha256').update(key).digest('hex')}, ${fingerprint}, ${workspace!.id})`);
    return { workspace: workspace!, role: 'owner' };
  });
}

export async function renameWorkspace(db: Database, actor: WorkspaceActor, name: string) {
  return withWorkspaceNames(db, async (tx) => {
    const [current] = await tx
      .select()
      .from(organization)
      .where(eq(organization.id, actor.workspaceId));
    if (!current) throw new NotFoundError('Workspace not found');
    if (current.name === name) return;
    const members = await tx
      .select()
      .from(member)
      .where(eq(member.organizationId, actor.workspaceId));
    await assertAvailable(
      tx,
      members.map((m) => m.userId),
      name,
      actor.workspaceId,
      actor.userId,
    );
    await tx
      .update(organization)
      .set({ name: cleanWorkspaceName(name) })
      .where(eq(organization.id, actor.workspaceId));
  });
}

/** Storage is purged before the cascading delete. Failure rolls back DB writes and permits retry. */
export async function deleteWorkspace(
  db: Database,
  storage: ObjectStorage,
  actor: WorkspaceActor,
  confirmation: string,
  emptyOnly = false,
  beforeDeleteMeeting?: (meetingId: string) => Promise<void>,
) {
  return withWorkspaceNames(db, async (tx) => {
    const [workspace] = await tx
      .select()
      .from(organization)
      .where(eq(organization.id, actor.workspaceId))
      .for('update');
    if (!workspace) throw new NotFoundError('Workspace not found');
    const [membership] = await tx
      .select()
      .from(member)
      .where(and(eq(member.organizationId, actor.workspaceId), eq(member.userId, actor.userId)));
    if (membership?.role !== 'owner') throw new ForbiddenError();
    if (confirmation !== workspace.name)
      throw new BadRequestError('Type the exact workspace name to confirm deletion.');
    // Block new meetings/members via the parent row lock while checking and deleting.
    if (emptyOnly) {
      const { rows } = await tx.execute<{ eligible: boolean }>(sql`SELECT
        NOT EXISTS (SELECT 1 FROM meetings WHERE workspace_id = ${workspace.id}) AND
        NOT EXISTS (SELECT 1 FROM member WHERE organization_id = ${workspace.id} AND user_id <> ${actor.userId}) AS eligible`);
      if (!rows[0]?.eligible)
        throw new ConflictError('WORKSPACE_NOT_EMPTY', 'Workspace has meetings or other members.');
    }
    if (emptyOnly) {
      const owned = await tx
        .select({ id: organization.id, name: organization.name, createdAt: organization.createdAt })
        .from(member)
        .innerJoin(organization, eq(member.organizationId, organization.id))
        .where(eq(member.userId, actor.userId))
        .orderBy(organization.createdAt, organization.id);
      const group = owned.filter(
        (r) => normalizedWorkspaceName(r.name) === normalizedWorkspaceName(workspace.name),
      );
      if (group.length < 2 || group[0]!.id === workspace.id)
        throw new ConflictError(
          'KEEP_OLDEST',
          'Cleanup always keeps the oldest workspace in each duplicate group.',
        );
    }
    const workspaceMeetings = await tx
      .select({ id: meetings.id })
      .from(meetings)
      .where(eq(meetings.workspaceId, workspace.id));
    for (const meeting of workspaceMeetings) await beforeDeleteMeeting?.(meeting.id);
    const uploads = await tx
      .select()
      .from(recordings)
      .where(eq(recordings.workspaceId, workspace.id));
    for (const upload of uploads) {
      if (upload.s3UploadId && upload.status === 'uploading')
        await storage.abortMultipartUpload(upload.storageKey, upload.s3UploadId);
    }
    const { rows: stored } = await tx.execute<{ storage_key: string }>(sql`
      SELECT storage_key FROM recordings WHERE workspace_id = ${workspace.id}
      UNION SELECT peaks_storage_key FROM recordings WHERE workspace_id = ${workspace.id} AND peaks_storage_key IS NOT NULL
      UNION SELECT storage_key FROM document_files WHERE workspace_id = ${workspace.id}
      UNION SELECT storage_key FROM room_exports WHERE workspace_id = ${workspace.id}`);
    await storage.deleteObjects(stored.map((r) => r.storage_key).filter(Boolean));
    await storage.deletePrefix(`ws/${workspace.id}/`);
    await storage.deletePrefix(`temp/ws/${workspace.id}/`);
    await tx.insert(auditLogs).values({
      workspaceId: workspace.id,
      actorUserId: actor.userId,
      action: 'workspace.deleted',
      targetType: 'workspace',
      targetId: workspace.id,
      metadata: { source: emptyOnly ? 'duplicate-cleanup' : 'settings' },
    });
    await tx.execute(sql`DELETE FROM domain_events WHERE payload->>'workspaceId' = ${workspace.id}
      OR payload->>'meetingId' IN (SELECT id::text FROM meetings WHERE workspace_id = ${workspace.id})`);
    await tx.execute(
      sql`UPDATE session SET active_organization_id = NULL WHERE active_organization_id = ${workspace.id}`,
    );
    await tx.delete(organization).where(eq(organization.id, workspace.id));
  });
}

/** Retry late writes from already issued URLs or cancelled workers, using durable deletion audits. */
export async function sweepDeletedWorkspaceStorage(db: Database, storage: ObjectStorage) {
  const deleted = await db
    .select({ workspaceId: auditLogs.workspaceId })
    .from(auditLogs)
    .where(eq(auditLogs.action, 'workspace.deleted'));
  for (const row of deleted) {
    if (!row.workspaceId) continue;
    await storage.deletePrefix(`ws/${row.workspaceId}/`);
    await storage.deletePrefix(`temp/ws/${row.workspaceId}/`);
  }
}
