import type { Database } from '../../lib/db';
import type { ObjectStorage } from '../media';
import { createWorkspaceAtomic, renameWorkspace, deleteWorkspace } from './lifecycle';
import { type Mailer, withEmailDelivery } from '../../lib/mailer';
import { randomBytes } from 'node:crypto';

import { AppError, ConflictError, ForbiddenError, NotFoundError } from '../../lib/errors';
import type { AuditService, RequestOrigin } from '../audit';
import {
  assertNoViolation,
  assertCanModifyMeeting,
  type Auth,
  authorize,
  callAuth,
  checkMembershipChange,
  type CurrentUser,
  permissionsFor,
  type WorkspaceActor,
  type WorkspaceRole,
} from '../auth';
import type { PeopleService } from '../people';
import { clientVisibleFlags, type FeatureFlagService } from '../platform';
import { WorkspaceRepository } from './workspace-repository';
import type {
  InvitationView,
  MemberView,
  WorkspaceSettings,
  WorkspaceSummary,
} from './workspace-repository';

export interface WorkspaceView {
  id: string;
  name: string;
  slug: string;
  createdAt: Date;
  role: WorkspaceRole;
  permissions: string[];
  /** Client-visible feature flags that are on for this workspace. */
  features: string[];
  settings: WorkspaceSettings;
  aiProviders: string[];
}

export interface InvitationDetails {
  id: string;
  email: string;
  role: WorkspaceRole;
  status: string;
  expiresAt: Date;
  workspaceName: string;
  inviterEmail: string;
  meetings: { id: string; title: string; dateTime: string; joinUrl: string }[];
}

/** The caller's identity for Better Auth calls (it re-reads the session from these headers). */
export interface CallerContext {
  headers: Headers;
  origin: RequestOrigin;
}

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function slugify(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return base.length >= 3 ? base : `workspace${base ? `-${base}` : ''}`;
}

export const isValidSlug = (slug: string) =>
  SLUG_PATTERN.test(slug) && slug.length >= 3 && slug.length <= 48;

const notFound = () => new NotFoundError('Workspace not found');

/**
 * Workspace use cases. Creation and rename use one database transaction for name checks and writes.
 * Better Auth manages invitation and membership changes after our authorization checks.
 */
export class WorkspaceService {
  constructor(
    private readonly deps: {
      db: Database;
      storage: ObjectStorage;
      beforeDeleteMeeting?: (meetingId: string) => Promise<void>;
      mailer?: Mailer;
      emailTransport?: 'smtp' | 'mailpit' | 'log';
      webOrigin?: string;
      auth: Auth;
      repo: WorkspaceRepository;
      people: PeopleService;
      audit: AuditService;
      flags: FeatureFlagService;
      aiProviders?: string[];
    },
  ) {}

  /** The caller's role in a workspace, or null if they can't see it. Used by requireWorkspace. */
  findRole(workspaceId: string, userId: string): Promise<WorkspaceRole | null> {
    return this.deps.repo.findRole(workspaceId, userId);
  }

  listMine(userId: string): Promise<WorkspaceSummary[]> {
    return this.deps.repo.listForUser(userId);
  }

  async create(
    user: CurrentUser,
    input: {
      name: string;
      slug?: string | undefined;
      timezone?: string | undefined;
      onboarding?: boolean | undefined;
    },
    caller: CallerContext,
  ): Promise<WorkspaceView> {
    const result = await createWorkspaceAtomic(
      this.deps.db,
      user,
      input,
      caller.headers.get('idempotency-key') ?? undefined,
      (tx) => this.pickSlug(input.name, input.slug, new WorkspaceRepository(tx)),
    );
    return this.get({
      userId: user.id,
      workspaceId: result.workspace.id,
      role: result.role as WorkspaceRole,
    });
  }

  async delete(actor: WorkspaceActor, confirmation: string): Promise<void> {
    authorize(actor, 'workspace.delete');
    await deleteWorkspace(
      this.deps.db,
      this.deps.storage,
      actor,
      confirmation,
      false,
      this.deps.beforeDeleteMeeting,
    );
  }

  async get(actor: WorkspaceActor): Promise<WorkspaceView> {
    authorize(actor, 'workspace.read');
    const workspace = await this.deps.repo.get(actor.workspaceId);
    if (!workspace) throw notFound();
    return {
      ...workspace,
      role: actor.role,
      permissions: permissionsFor(actor.role),
      features: await this.enabledFeatures(actor.workspaceId),
      settings: await this.deps.repo.getSettings(actor.workspaceId),
      aiProviders: this.deps.aiProviders ?? [],
    };
  }

  private async enabledFeatures(workspaceId: string): Promise<string[]> {
    const keys = clientVisibleFlags();
    const on = await Promise.all(
      keys.map((key) => this.deps.flags.isEnabled(key, { workspaceId })),
    );
    return keys.filter((_, i) => on[i]);
  }

  async update(
    actor: WorkspaceActor,
    patch: { name?: string | undefined; settings?: Partial<WorkspaceSettings> | undefined },
    caller: CallerContext,
  ): Promise<WorkspaceView> {
    authorize(actor, 'workspace.update');
    const { repo, audit } = this.deps;
    if (patch.name !== undefined) {
      await renameWorkspace(this.deps.db, actor, patch.name);
    }
    const settings = Object.fromEntries(
      Object.entries(patch.settings ?? {}).filter(([, v]) => v !== undefined),
    ) as Partial<WorkspaceSettings>;
    const previousSettings =
      settings.externalAiEnabled === undefined && settings.contentRetention === undefined
        ? null
        : await repo.getSettings(actor.workspaceId);
    if (Object.keys(settings).length > 0) await repo.updateSettings(actor.workspaceId, settings);
    if (
      previousSettings &&
      settings.externalAiEnabled !== undefined &&
      previousSettings.externalAiEnabled !== settings.externalAiEnabled
    )
      await audit.record({
        action: 'workspace.external_ai_toggled',
        workspaceId: actor.workspaceId,
        actorUserId: actor.userId,
        target: { type: 'workspace', id: actor.workspaceId },
        metadata: { enabled: settings.externalAiEnabled },
        origin: caller.origin,
      });

    if (
      previousSettings &&
      settings.contentRetention !== undefined &&
      previousSettings.contentRetention !== settings.contentRetention
    )
      await audit.record({
        action: 'workspace.content_retention_changed',
        workspaceId: actor.workspaceId,
        actorUserId: actor.userId,
        metadata: { from: previousSettings.contentRetention, to: settings.contentRetention },
        origin: caller.origin,
      });

    // Field names only: glossary terms may come from meeting content.
    const fields = [
      ...(patch.name !== undefined ? ['name'] : []),
      ...Object.keys(settings).map((k) => `settings.${k}`),
    ];
    if (fields.length > 0) {
      await audit.record({
        action: 'workspace.updated',
        workspaceId: actor.workspaceId,
        actorUserId: actor.userId,
        target: { type: 'workspace', id: actor.workspaceId },
        metadata: { fields },
        origin: caller.origin,
      });
    }
    return this.get(actor);
  }

  listMembers(actor: WorkspaceActor): Promise<MemberView[]> {
    authorize(actor, 'member.read');
    return this.deps.repo.listMembers(actor.workspaceId);
  }

  async changeRole(
    actor: WorkspaceActor,
    targetUserId: string,
    newRole: WorkspaceRole,
    caller: CallerContext,
  ): Promise<MemberView> {
    authorize(actor, 'member.update');
    const { auth, repo, audit } = this.deps;
    const previousRole = await this.serialized(actor.workspaceId, async () => {
      const target = await repo.findMember(actor.workspaceId, targetUserId);
      if (!target) throw new NotFoundError('Member not found');
      if (target.role === newRole) return null;
      assertNoViolation(
        checkMembershipChange({
          actor,
          target,
          change: { kind: 'change_role', newRole },
          ownerCount: await repo.countOwners(actor.workspaceId),
        }),
      );
      await callAuth(() =>
        auth.api.updateMemberRole({
          body: { organizationId: actor.workspaceId, memberId: target.memberId, role: newRole },
          headers: caller.headers,
        }),
      );
      return target.role;
    });
    if (previousRole) {
      await audit.record({
        action: 'member.role_changed',
        workspaceId: actor.workspaceId,
        actorUserId: actor.userId,
        target: { type: 'user', id: targetUserId },
        metadata: { from: previousRole, to: newRole },
        origin: caller.origin,
      });
    }
    const members = await repo.listMembers(actor.workspaceId);
    return members.find((m) => m.userId === targetUserId)!;
  }

  /** Removes a member, or leaves the workspace when the target is the caller. */
  async removeMember(
    actor: WorkspaceActor,
    targetUserId: string,
    caller: CallerContext,
  ): Promise<void> {
    const { auth, repo, audit } = this.deps;
    const isSelf = targetUserId === actor.userId;
    if (!isSelf) authorize(actor, 'member.remove');

    const target = await this.serialized(actor.workspaceId, async () => {
      const found = await repo.findMember(actor.workspaceId, targetUserId);
      if (!found) throw new NotFoundError('Member not found');
      assertNoViolation(
        checkMembershipChange({
          actor,
          target: found,
          change: { kind: 'remove' },
          ownerCount: await repo.countOwners(actor.workspaceId),
        }),
      );
      if (isSelf) {
        await callAuth(() =>
          auth.api.leaveOrganization({
            body: { organizationId: actor.workspaceId },
            headers: caller.headers,
          }),
        );
      } else {
        await callAuth(() =>
          auth.api.removeMember({
            body: { organizationId: actor.workspaceId, memberIdOrEmail: found.memberId },
            headers: caller.headers,
          }),
        );
      }
      return found;
    });
    await audit.record({
      action: 'member.removed',
      workspaceId: actor.workspaceId,
      actorUserId: actor.userId,
      target: { type: 'user', id: targetUserId },
      metadata: { role: target.role, left: isSelf },
      origin: caller.origin,
    });
  }

  async invite(
    actor: WorkspaceActor,
    input: { email: string; role: WorkspaceRole; meetingIds?: string[] | undefined },
    caller: CallerContext,
  ): Promise<InvitationView> {
    authorize(actor, 'invitation.create');
    await this.assertInvitationsEnabled(actor.workspaceId);
    assertNoViolation(
      checkMembershipChange({
        actor,
        change: { kind: 'invite', role: input.role },
        ownerCount: 0,
      }),
    );
    const { auth, audit, repo } = this.deps;
    const meetingIds = [...new Set(input.meetingIds ?? [])];
    const invited = await repo.invitedMeetings(actor.workspaceId, meetingIds);
    if (invited.length !== meetingIds.length) throw new NotFoundError('Meeting not found');
    for (const meeting of invited) assertCanModifyMeeting(actor, 'meeting.update', meeting);
    const email = input.email.trim().toLowerCase();
    // Rotate the identifier, retaining meeting associations from earlier attempts.
    const previous = (await repo.listPendingInvitations(actor.workspaceId)).find(
      (i) => i.status === 'pending' && i.email.toLowerCase() === email,
    );
    if (previous) {
      const linked = await repo.meetingsForInvitation(actor.workspaceId, previous.id);
      for (const meeting of linked)
        if (!meetingIds.includes(meeting.id)) meetingIds.push(meeting.id);
      await callAuth(() =>
        auth.api.cancelInvitation({ body: { invitationId: previous.id }, headers: caller.headers }),
      );
    }
    let deliveryStatus: InvitationView['deliveryStatus'] =
      this.deps.emailTransport === 'smtp'
        ? 'smtp'
        : this.deps.emailTransport === 'mailpit'
          ? 'mailpit'
          : 'not_sent';
    let created: {
      id: string;
      email: string;
      status: string;
      expiresAt: Date | string;
      createdAt: Date | string;
      inviterId: string;
    };
    try {
      created = await callAuth(() =>
        withEmailDelivery(async () => {
          const result = await auth.api.createInvitation({
            body: { organizationId: actor.workspaceId, email, role: input.role, resend: true },
            headers: caller.headers,
          });
          await repo.linkMeetingInvitations(actor.workspaceId, result.id, meetingIds);
          return result;
        }),
      );
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'EMAIL_SEND_FAILED') throw error;
      const persisted = (await repo.listPendingInvitations(actor.workspaceId))
        .filter((row) => row.email.toLowerCase() === email)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
      if (!persisted) throw error;
      created = persisted;
      deliveryStatus = 'not_sent';
    }
    await repo.setInvitationDeliveryStatus(actor.workspaceId, created.id, deliveryStatus);
    if (invited.length && this.deps.mailer) {
      const workspace = await this.get(actor);
      const when = new Intl.DateTimeFormat('en-GB', {
        timeZone: workspace.settings.timezone,
        dateStyle: 'full',
        timeStyle: 'long',
      });
      try {
        await this.deps.mailer.send({
          to: email,
          subject: 'Meeting invitation: ' + invited.map((m) => m.title).join(', '),
          text:
            invited
              .map(
                (m) => `${m.title}
${when.format(m.occurredAt)} (${workspace.settings.timezone})
Join: ${this.deps.webOrigin}/w/${workspace.slug}/m/${m.id}/room`,
              )
              .join('\n\n') +
            `

Accept project invitation: ${this.deps.webOrigin}/accept-invitation/${created.id}`,
        });
      } catch {
        // The optional meeting detail email must not make a delivered invitation look unsent.
      }
    }
    await audit.record({
      action: 'member.invited',
      workspaceId: actor.workspaceId,
      actorUserId: actor.userId,
      target: { type: 'invitation', id: created.id },
      metadata: { email, role: input.role },
      origin: caller.origin,
    });
    return {
      id: created.id,
      email: created.email,
      role: input.role,
      status: created.status,
      expiresAt: new Date(created.expiresAt),
      createdAt: new Date(created.createdAt),
      inviterId: created.inviterId,
      deliveryStatus,
    };
  }

  async listInvitations(actor: WorkspaceActor): Promise<InvitationView[]> {
    authorize(actor, 'invitation.read');
    await this.assertInvitationsEnabled(actor.workspaceId);
    return this.deps.repo.listPendingInvitations(actor.workspaceId);
  }

  async cancelInvitation(
    actor: WorkspaceActor,
    invitationId: string,
    caller: CallerContext,
  ): Promise<void> {
    authorize(actor, 'invitation.cancel');
    await this.assertInvitationsEnabled(actor.workspaceId);
    const { auth, repo, audit } = this.deps;
    const found = await repo.findInvitation(actor.workspaceId, invitationId);
    if (!found || found.status !== 'pending') throw new NotFoundError('Invitation not found');
    await callAuth(() =>
      auth.api.cancelInvitation({ body: { invitationId }, headers: caller.headers }),
    );
    await audit.record({
      action: 'invitation.revoked',
      workspaceId: actor.workspaceId,
      actorUserId: actor.userId,
      target: { type: 'invitation', id: invitationId },
      metadata: { email: found.email },
      origin: caller.origin,
    });
  }

  /** Invitation details for its recipient only (anyone else gets 404). */
  async getInvitationForRecipient(
    user: CurrentUser,
    invitationId: string,
    caller: CallerContext,
  ): Promise<InvitationDetails> {
    const found = await this.pendingInvitation(user, invitationId, caller);
    await this.assertInvitationsEnabled(found.organizationId);
    const settings = await this.deps.repo.getSettings(found.organizationId);
    const project = await this.deps.repo.get(found.organizationId);
    const linkedMeetings = await this.deps.repo.meetingsForInvitation(
      found.organizationId,
      invitationId,
    );
    return {
      meetings: linkedMeetings.map((m) => ({
        id: m.id,
        title: m.title,
        dateTime:
          new Intl.DateTimeFormat('en-GB', {
            timeZone: settings.timezone,
            dateStyle: 'full',
            timeStyle: 'long',
          }).format(m.occurredAt) +
          ' (' +
          settings.timezone +
          ')',
        joinUrl: `/w/${project!.slug}/m/${m.id}/room`,
      })),
      id: found.id,
      email: found.email,
      role: found.role ?? 'member',
      status: found.status,
      expiresAt: new Date(found.expiresAt),
      workspaceName: found.organizationName,
      inviterEmail: found.inviterEmail,
    };
  }

  async declineInvitation(user: CurrentUser, invitationId: string, caller: CallerContext) {
    const details = await this.pendingInvitation(user, invitationId, caller);
    await this.assertInvitationsEnabled(details.organizationId);
    await callAuth(() =>
      this.deps.auth.api.rejectInvitation({ body: { invitationId }, headers: caller.headers }),
    );
    await this.deps.audit.record({
      action: 'invitation.declined',
      workspaceId: details.organizationId,
      actorUserId: user.id,
      target: { type: 'invitation', id: details.id },
      origin: caller.origin,
    });
  }

  async acceptInvitation(
    user: CurrentUser,
    invitationId: string,
    caller: CallerContext,
  ): Promise<WorkspaceSummary> {
    const { auth, repo, people, audit } = this.deps;
    // Resolves the workspace (and 404s for anyone but the recipient) before the flag check.
    const details = await this.pendingInvitation(user, invitationId, caller);
    await this.assertInvitationsEnabled(details.organizationId);
    const accepted = await callAuth(() =>
      auth.api.acceptInvitation({ body: { invitationId }, headers: caller.headers }),
    );
    if (!accepted) throw new NotFoundError('Invitation not found');
    const workspaceId = accepted.member.organizationId;

    await people.ensureForMember(workspaceId, user);
    await repo.acceptMeetingInvitations(workspaceId, invitationId, user.id);
    await audit.record({
      action: 'member.joined',
      workspaceId,
      actorUserId: user.id,
      target: { type: 'user', id: user.id },
      metadata: { invitationId, role: accepted.member.role },
      origin: caller.origin,
    });
    const workspace = (await repo.listForUser(user.id)).find((w) => w.id === workspaceId);
    if (!workspace) throw notFound();
    return workspace;
  }

  /**
   * Only a verified recipient may learn why a link is no longer usable. Better Auth's lookup
   * collapses every terminal state into an untyped 400 "Invitation not found!".
   * Keep its session, inviter and membership checks for all valid invitations and writes.
   */
  private async pendingInvitation(user: CurrentUser, invitationId: string, caller: CallerContext) {
    if (!user.emailVerified)
      throw new ForbiddenError('Verify your email address first', { code: 'EMAIL_NOT_VERIFIED' });
    const invitation = await this.deps.repo.findInvitationForRecipient(invitationId, user.email);
    if (!invitation) throw new NotFoundError('Invitation not found');
    switch (invitation.status) {
      case 'accepted':
        throw new ConflictError(
          'INVITATION_ACCEPTED',
          'You have already accepted this invitation. Open your workspace from the home page.',
        );
      case 'canceled':
        throw new ConflictError(
          'INVITATION_REVOKED',
          'This invitation was revoked. Ask the owner for a new invitation and use the latest email.',
        );
      case 'rejected':
        throw new ConflictError(
          'INVITATION_DECLINED',
          'You declined this invitation. Ask the owner for a new invitation.',
        );
      case 'pending':
        break;
      default:
        throw new NotFoundError('Invitation not found');
    }
    if (invitation.expiresAt <= new Date())
      throw new ConflictError(
        'INVITATION_EXPIRED',
        'This invitation has expired. Ask the owner for a new invitation.',
      );
    return callAuth(() =>
      this.deps.auth.api.getInvitation({ query: { id: invitationId }, headers: caller.headers }),
    );
  }

  /**
   * Runs a membership check-and-write under the workspace's membership lock, so the last-owner
   * rule holds under concurrency: two owners demoting each other can't both see "2 owners".
   */
  private async serialized<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
    const result = await this.deps.repo.withMembershipLock(workspaceId, fn);
    if (!result) {
      throw new ConflictError(
        'MEMBERSHIP_CHANGE_IN_PROGRESS',
        'Another membership change in this workspace is in progress; try again',
      );
    }
    return result.value;
  }

  private async assertInvitationsEnabled(workspaceId: string): Promise<void> {
    if (!(await this.deps.flags.isEnabled('workspaces.invitations', { workspaceId }))) {
      throw new NotFoundError('Invitations are not available');
    }
  }

  private async pickSlug(
    name: string,
    requested: string | undefined,
    repo = this.deps.repo,
  ): Promise<string> {
    if (requested) {
      if (await repo.slugExists(requested)) {
        throw new ConflictError('SLUG_TAKEN', 'That workspace URL is taken');
      }
      return requested;
    }
    const base = slugify(name);
    if (!(await repo.slugExists(base))) return base;
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = `${base.slice(0, 40)}-${randomBytes(3).toString('hex')}`;
      if (!(await repo.slugExists(candidate))) return candidate;
    }
    throw new ConflictError('SLUG_TAKEN', 'Could not find a free workspace URL; pick one');
  }
}
