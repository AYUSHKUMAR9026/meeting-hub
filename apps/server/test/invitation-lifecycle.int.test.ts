import { randomUUID } from 'node:crypto';
import {
  and,
  eq,
  invitation,
  meetings,
  member,
  meetingParticipants,
  people,
  user,
} from '@meeting-hub/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  call,
  createTestApp,
  createUser,
  createWorkspace,
  linkFromEmail,
  signUp,
  signIn,
  verifyEmail,
  uniqueEmail,
  type Session,
  type TestApp,
} from './support/harness';

describe('recipient invitation lifecycle', () => {
  let t: TestApp;
  let owner: Session;
  let workspace: { id: string; slug: string };
  beforeAll(async () => {
    t = await createTestApp({
      ROOM_PROVIDER: 'fake',
      FEATURE_FLAGS_OVERRIDE:
        'workspaces.invitations=true,people.directory=true,meetings.upload=true,pipeline.media=true,rooms.enabled=true',
    });
    owner = await createUser(t, 'invitation-owner');
    workspace = await createWorkspace(t, owner, 'Invitation regression');
  });
  afterAll(() => t?.close());

  async function invite(email: string, meetingIds?: string[]) {
    const res = await call(t, owner, {
      method: 'POST',
      url: `/v1/workspaces/${workspace.id}/invitations`,
      payload: { email, role: 'member', meetingIds },
    });
    expect(res.statusCode).toBe(201);
    return res.json<{ id: string; expiresAt: string }>();
  }
  const row = async (id: string) =>
    (await t.deps.db.db.select().from(invitation).where(eq(invitation.id, id)))[0]!;

  it('accepts the emailed ID after registration and verification, creates membership and meeting access', async () => {
    const email = uniqueEmail('new-recipient');
    const [meeting] = await t.deps.db.db
      .insert(meetings)
      .values({
        workspaceId: workspace.id,
        title: 'Invited meeting',
        occurredAt: new Date(),
        createdBy: owner.userId,
      })
      .returning();
    const created = await invite(email, [meeting!.id]);
    // The first email is the workspace invitation; the second contains meeting details.
    const mail = t.mailer.sent.find((m) => m.to === email && m.subject.includes('invited you'));
    expect(mail?.text).toContain(`/accept-invitation/${created.id}`);
    expect(await row(created.id)).toMatchObject({ email, status: 'pending' });
    expect(new Date(created.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(
      (await call(t, null, { method: 'GET', url: `/v1/invitations/${created.id}` })).statusCode,
    ).toBe(401);
    await signUp(t, email, 'New recipient');
    await verifyEmail(t, email);
    const cookie = await signIn(t, email);
    const me = await call(t, { cookie } as Session, { method: 'GET', url: '/v1/me' });
    const recipient = {
      cookie,
      email,
      name: 'New recipient',
      userId: me.json<{ user: { id: string } }>().user.id,
    };
    expect(
      (await call(t, recipient, { method: 'GET', url: `/v1/invitations/${created.id}` }))
        .statusCode,
    ).toBe(200);
    const accepted = await call(t, recipient, {
      method: 'POST',
      url: `/v1/invitations/${created.id}/accept`,
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({ workspace: { id: workspace.id, role: 'member' } });
    expect((await row(created.id)).status).toBe('accepted');
    expect(
      await t.deps.db.db
        .select()
        .from(member)
        .where(and(eq(member.organizationId, workspace.id), eq(member.userId, recipient.userId))),
    ).toHaveLength(1);
    const [person] = await t.deps.db.db
      .select()
      .from(people)
      .where(and(eq(people.workspaceId, workspace.id), eq(people.userId, recipient.userId)));
    expect(
      await t.deps.db.db
        .select()
        .from(meetingParticipants)
        .where(
          and(
            eq(meetingParticipants.meetingId, meeting!.id),
            eq(meetingParticipants.personId, person!.id),
          ),
        ),
    ).toHaveLength(1);
    const actor = { workspaceId: workspace.id, userId: owner.userId, role: 'owner' as const };
    await t.deps.rooms.start(actor, meeting!.id, false);
    expect(
      (
        await call(t, recipient, {
          method: 'POST',
          url: `/v1/meetings/${meeting!.id}/room/join`,
          payload: { consentAcknowledged: false },
        })
      ).statusCode,
    ).toBe(200);
    await t.deps.rooms.end(actor, meeting!.id);
  });

  it('rotates a pending invitation link, then accepts as an existing user', async () => {
    const recipient = await createUser(t, 'existing-recipient');
    const first = await invite(recipient.email.toUpperCase());
    const resent = await invite(recipient.email);
    expect(resent.id === first.id).toBe(false);
    expect((await row(first.id)).status).toBe('canceled');
    for (const [method, suffix] of [
      ['GET', ''],
      ['POST', '/accept'],
      ['POST', '/decline'],
    ] as const) {
      const old = await call(t, recipient, { method, url: `/v1/invitations/${first.id}${suffix}` });
      expect(old.statusCode).toBe(409);
      expect(old.json<{ code: string }>().code).toBe('INVITATION_REVOKED');
    }
    expect(
      (await linkFromEmail(t, recipient.email)).pathname === `/accept-invitation/${resent.id}`,
    ).toBe(true);
    expect(
      (await call(t, recipient, { method: 'POST', url: `/v1/invitations/${resent.id}/accept` }))
        .statusCode,
    ).toBe(200);
    expect((await row(resent.id)).status).toBe('accepted');
    for (const [method, suffix] of [
      ['GET', ''],
      ['POST', '/accept'],
      ['POST', '/decline'],
    ] as const) {
      const res = await call(t, recipient, {
        method,
        url: `/v1/invitations/${resent.id}${suffix}`,
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ code: 'INVITATION_ACCEPTED' });
    }
  });

  it.each(['expired', 'revoked', 'declined'] as const)(
    'explains an %s link only to its recipient and never creates membership',
    async (state) => {
      const recipient = await createUser(t, `recipient-${state}`);
      const created = await invite(recipient.email);
      if (state === 'expired')
        await t.deps.db.db
          .update(invitation)
          .set({ expiresAt: new Date(Date.now() - 1000) })
          .where(eq(invitation.id, created.id));
      if (state === 'revoked')
        expect(
          (
            await call(t, owner, {
              method: 'DELETE',
              url: `/v1/workspaces/${workspace.id}/invitations/${created.id}`,
            })
          ).statusCode,
        ).toBe(204);
      if (state === 'declined')
        expect(
          (
            await call(t, recipient, {
              method: 'POST',
              url: `/v1/invitations/${created.id}/decline`,
            })
          ).statusCode,
        ).toBe(204);
      const code = {
        expired: 'INVITATION_EXPIRED',
        revoked: 'INVITATION_REVOKED',
        declined: 'INVITATION_DECLINED',
      }[state];
      for (const [method, suffix] of [
        ['GET', ''],
        ['POST', '/accept'],
        ['POST', '/decline'],
      ] as const) {
        const res = await call(t, recipient, {
          method,
          url: `/v1/invitations/${created.id}${suffix}`,
        });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toMatchObject({ code });
        const wrongAccount = await call(t, owner, {
          method,
          url: `/v1/invitations/${created.id}${suffix}`,
        });
        expect(wrongAccount.statusCode).toBe(404);
        expect(wrongAccount.json()).toMatchObject({
          code: 'NOT_FOUND',
          detail: 'Invitation not found',
        });
      }
      expect(
        await t.deps.db.db
          .select()
          .from(member)
          .where(and(eq(member.organizationId, workspace.id), eq(member.userId, recipient.userId))),
      ).toHaveLength(0);
      const replacement = await invite(recipient.email);
      expect(replacement.id).not.toBe(created.id);
      expect(
        (
          await call(t, recipient, {
            method: 'POST',
            url: `/v1/invitations/${replacement.id}/accept`,
          })
        ).statusCode,
      ).toBe(200);
    },
  );

  it('does not distinguish missing from wrong-account pending links or expose the ID in backend logs', async () => {
    const created = await invite(uniqueEmail('wrong-account'));
    const start = t.logLines.length;
    for (const id of [created.id, randomUUID()]) {
      for (const [method, suffix] of [
        ['GET', ''],
        ['POST', '/accept'],
      ] as const) {
        const res = await call(t, owner, { method, url: `/v1/invitations/${id}${suffix}` });
        expect(res.statusCode).toBe(404);
        expect(res.json()).toMatchObject({
          code: 'NOT_FOUND',
          detail: 'Invitation not found',
          instance: '/v1/invitations/:id',
        });
      }
    }
    expect(JSON.stringify(t.logLines.slice(start))).not.toContain(created.id);
    expect(t.logLines.slice(start)).toContainEqual(
      expect.objectContaining({ msg: 'request rejected', status: 404, code: 'NOT_FOUND' }),
    );
    expect((await row(created.id)).status).toBe('pending');
  });

  it('still requires a verified email and a valid session for lookup, acceptance and decline', async () => {
    const recipient = await createUser(t, 'unverified-recipient');
    const created = await invite(recipient.email);
    // Simulate an existing session whose address is no longer verified.
    await t.deps.db.db
      .update(user)
      .set({ emailVerified: false })
      .where(eq(user.id, recipient.userId));
    for (const [method, suffix] of [
      ['GET', ''],
      ['POST', '/accept'],
      ['POST', '/decline'],
    ] as const) {
      const res = await call(t, recipient, {
        method,
        url: `/v1/invitations/${created.id}${suffix}`,
      });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: 'EMAIL_NOT_VERIFIED' });
      expect(
        (await call(t, null, { method, url: `/v1/invitations/${created.id}${suffix}` })).statusCode,
      ).toBe(401);
    }
    expect((await row(created.id)).status).toBe('pending');
    expect(
      await t.deps.db.db
        .select()
        .from(member)
        .where(and(eq(member.organizationId, workspace.id), eq(member.userId, recipient.userId))),
    ).toHaveLength(0);
  });
});
