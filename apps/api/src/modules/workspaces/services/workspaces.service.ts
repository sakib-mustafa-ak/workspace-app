import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import {
  DATABASE,
  and,
  eq,
  gt,
  isNull,
  type Db,
  type WorkspaceRole,
  type WorkspaceRow,
  type WorkspaceMemberRow,
  type InvitationRow,
  WORKSPACE_SLUG_PATTERN,
  WORKSPACE_SLUG_MAX_LENGTH,
  MAX_PENDING_INVITATIONS_PER_WORKSPACE,
  users,
  workspaces,
  workspaceMembers,
  invitations,
} from '@repo/database';

import type { WorkspaceMemberWithUser } from '../repositories/workspace-members.repository';
import { normalizeEmailAddress } from '../../auth/services/email-domain.service';

import {
  WorkspacesErrorCode,
  WorkspacesException,
} from '../errors/workspaces.errors';
import { WorkspacePolicy } from '../policies/workspace.policy';
import { WorkspacesRepository } from '../repositories/workspaces.repository';
import { WorkspaceMembersRepository } from '../repositories/workspace-members.repository';
import { InvitationsRepository } from '../repositories/invitations.repository';
import { WorkspacesEventBus } from '../events/workspaces.events';
import {
  INVITATION_AUTH_TTL_SECONDS,
  INVITATION_TOKEN_BYTES,
} from '../workspaces.constants';

@Injectable()
export class WorkspacesService {
  private readonly logger = new Logger(WorkspacesService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(WorkspacesRepository)
    private readonly workspacesRepo: WorkspacesRepository,
    @Inject(WorkspaceMembersRepository)
    private readonly members: WorkspaceMembersRepository,
    @Inject(InvitationsRepository)
    private readonly invitations: InvitationsRepository,
    @Inject(WorkspacePolicy) private readonly policy: WorkspacePolicy,
    @Inject(WorkspacesEventBus) private readonly events: WorkspacesEventBus,
  ) {}

  public async transferOwnership(
    workspaceId: string,
    currentOwnerId: string,
    newOwnerId: string,
  ): Promise<WorkspaceRow> {
    if (currentOwnerId === newOwnerId) {
      throw new WorkspacesException(
        WorkspacesErrorCode.TRANSFER_SAME_USER,
        'You are already the owner.',
      );
    }

    await this.requireRole(workspaceId, currentOwnerId, 'OWNER');

    const newOwnerMembership = await this.members.findByWorkspaceAndUser(
      workspaceId,
      newOwnerId,
    );
    if (!newOwnerMembership) {
      throw new WorkspacesException(
        WorkspacesErrorCode.NOT_A_MEMBER,
        'New owner must be a member of the workspace.',
      );
    }

    await this.db.transaction(async (tx) => {
      await tx
        .update(workspaceMembers)
        .set({ role: 'ADMIN' })
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.userId, currentOwnerId),
          ),
        );

      await tx
        .update(workspaceMembers)
        .set({ role: 'OWNER' })
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.userId, newOwnerId),
          ),
        );

      await tx
        .update(workspaces)
        .set({ ownerId: newOwnerId })
        .where(eq(workspaces.id, workspaceId));
    });

    this.events.publishWorkspaceTransferred({
      workspaceId,
      previousOwnerId: currentOwnerId,
      newOwnerId,
      transferredBy: currentOwnerId,
    });

    return this.getById(workspaceId, currentOwnerId);
  }

  public async create(
    userId: string,
    input: { name: string; slug: string; description?: string },
  ): Promise<WorkspaceRow> {
    this.validateSlug(input.slug);

    const existing = await this.workspacesRepo.findBySlug(input.slug);
    if (existing) {
      throw new WorkspacesException(
        WorkspacesErrorCode.SLUG_ALREADY_TAKEN,
        `Slug "${input.slug}" is already taken.`,
      );
    }

    const workspace = await this.db.transaction(async (tx) => {
      const [ws] = await tx
        .insert(workspaces)
        .values({
          name: input.name,
          slug: input.slug,
          description: input.description ?? null,
          ownerId: userId,
        })
        .returning();
      if (!ws) throw new Error('Failed to insert workspace.');

      await tx.insert(workspaceMembers).values({
        workspaceId: ws.id,
        userId,
        role: 'OWNER',
        status: 'ACTIVE',
        joinedAt: new Date(),
      });

      return ws;
    });

    this.events.publishWorkspaceCreated({
      workspaceId: workspace.id,
      ownerId: userId,
    });

    return workspace;
  }

  public async getById(
    workspaceId: string,
    userId: string,
  ): Promise<WorkspaceRow> {
    const ws = await this.workspacesRepo.findById(workspaceId);
    if (!ws) {
      throw new WorkspacesException(
        WorkspacesErrorCode.WORKSPACE_NOT_FOUND,
        'Workspace not found.',
      );
    }

    // Boundary guard also enforces this; kept here so the service stays
    // safe when called outside an HTTP request context.
    await this.requireRole(workspaceId, userId, 'VIEWER');

    return ws;
  }

  public async update(
    workspaceId: string,
    userId: string,
    input: {
      name?: string;
      slug?: string;
      description?: string | null;
      logoUrl?: string | null;
      website?: string | null;
    },
  ): Promise<WorkspaceRow> {
    const ws = await this.workspacesRepo.findById(workspaceId);
    if (!ws) {
      throw new WorkspacesException(
        WorkspacesErrorCode.WORKSPACE_NOT_FOUND,
        'Workspace not found.',
      );
    }

    await this.requireRole(workspaceId, userId, 'ADMIN');

    if (input.slug && input.slug !== ws.slug) {
      this.validateSlug(input.slug);
      const slugExists = await this.workspacesRepo.findBySlug(input.slug);
      if (slugExists) {
        throw new WorkspacesException(
          WorkspacesErrorCode.SLUG_ALREADY_TAKEN,
          `Slug "${input.slug}" is already taken.`,
        );
      }
    }

    const updated = await this.workspacesRepo.update(workspaceId, input);
    this.events.publishWorkspaceUpdated({ workspaceId, updatedBy: userId });
    return updated;
  }

  public async archive(workspaceId: string, userId: string): Promise<void> {
    await this.requireRole(workspaceId, userId, 'ADMIN');
    await this.workspacesRepo.archive(workspaceId);
    this.events.publishWorkspaceArchived({ workspaceId, archivedBy: userId });
  }

  public async unarchive(workspaceId: string, userId: string): Promise<void> {
    await this.requireRole(workspaceId, userId, 'OWNER');
    await this.workspacesRepo.unarchive(workspaceId);
  }

  public async delete(workspaceId: string, userId: string): Promise<void> {
    await this.requireRole(workspaceId, userId, 'OWNER');
    await this.workspacesRepo.softDelete(workspaceId);
    this.events.publishWorkspaceDeleted({ workspaceId, deletedBy: userId });
  }

  public async listByUser(userId: string): Promise<WorkspaceRow[]> {
    return this.workspacesRepo.listByUser(userId);
  }

  public async listByUserWithStats(userId: string): Promise<
    (WorkspaceRow & {
      myRole?: WorkspaceRole;
      memberCount: number;
      boardCount: number;
    })[]
  > {
    const list = await this.workspacesRepo.listByUser(userId);
    if (list.length === 0) return [];

    const workspaceIds = list.map((w) => w.id);

    const [memberCounts, boardCounts] = await Promise.all([
      this.members.countByWorkspaces(workspaceIds),
      this.workspacesRepo.countBoardsByWorkspaces(workspaceIds),
    ]);

    const memberMap = new Map(
      memberCounts.map((r) => [r.workspaceId, Number(r.count)]),
    );
    const boardMap = new Map(
      boardCounts.map((r) => [r.workspaceId, Number(r.count)]),
    );

    return list.map((w) => ({
      ...w,
      memberCount: memberMap.get(w.id) ?? 1,
      boardCount: boardMap.get(w.id) ?? 0,
    }));
  }

  public async getMyPendingInvitations(
    email: string,
  ): Promise<InvitationRow[]> {
    return this.invitations.listPendingByEmail(email);
  }

  public async getMembers(
    workspaceId: string,
    userId: string,
  ): Promise<WorkspaceMemberWithUser[]> {
    const ws = await this.workspacesRepo.findById(workspaceId);
    if (!ws) {
      throw new WorkspacesException(
        WorkspacesErrorCode.WORKSPACE_NOT_FOUND,
        'Workspace not found.',
      );
    }
    // Members list is private to the workspace — any member may view it,
    // but non-members must not be able to enumerate emails/names.
    await this.getMembership(workspaceId, userId);
    return this.members.listByWorkspace(workspaceId);
  }

  public async changeMemberRole(
    workspaceId: string,
    actorId: string,
    targetUserId: string,
    newRole: WorkspaceRole,
  ): Promise<WorkspaceMemberRow> {
    await this.requireRole(workspaceId, actorId, 'ADMIN');

    const membership = await this.members.findNonDeletedByWorkspaceAndUser(
      workspaceId,
      targetUserId,
    );
    if (!membership) {
      throw new WorkspacesException(
        WorkspacesErrorCode.MEMBERSHIP_NOT_FOUND,
        'Membership not found.',
      );
    }
    if (membership.role === 'OWNER') {
      throw new WorkspacesException(
        WorkspacesErrorCode.CANNOT_REMOVE_OWNER,
        'Cannot change the owner role through this endpoint.',
      );
    }

    const oldRole = membership.role;
    const updated = await this.members.updateRole(
      workspaceId,
      targetUserId,
      newRole,
    );
    this.events.publishMemberRoleChanged({
      workspaceId,
      userId: targetUserId,
      oldRole,
      newRole,
    });
    return updated;
  }

  public async removeMember(
    workspaceId: string,
    actorId: string,
    targetUserId: string,
  ): Promise<void> {
    await this.requireRole(workspaceId, actorId, 'ADMIN');

    const membership = await this.members.findNonDeletedByWorkspaceAndUser(
      workspaceId,
      targetUserId,
    );
    if (!membership) {
      throw new WorkspacesException(
        WorkspacesErrorCode.MEMBERSHIP_NOT_FOUND,
        'Membership not found.',
      );
    }
    if (membership.role === 'OWNER') {
      throw new WorkspacesException(
        WorkspacesErrorCode.CANNOT_REMOVE_OWNER,
        'Cannot remove the workspace owner.',
      );
    }

    await this.members.remove(workspaceId, targetUserId);
    this.events.publishMemberRemoved({ workspaceId, userId: targetUserId });
  }

  public async createInvitation(
    workspaceId: string,
    invitedByUserId: string,
    input: { email: string; role: WorkspaceRole },
  ): Promise<{ selector: string; verifier: string }> {
    await this.requireRole(workspaceId, invitedByUserId, 'ADMIN');

    const normalizedEmail = normalizeEmailAddress(input.email);

    const pendingCount =
      await this.invitations.countPendingByWorkspace(workspaceId);
    if (pendingCount >= MAX_PENDING_INVITATIONS_PER_WORKSPACE) {
      throw new WorkspacesException(
        WorkspacesErrorCode.INVITATION_NOT_FOUND,
        'Too many pending invitations.',
      );
    }

    const existing = await this.invitations.findPendingByEmail(
      workspaceId,
      normalizedEmail,
    );
    if (existing) {
      throw new WorkspacesException(
        WorkspacesErrorCode.INVITATION_ALREADY_ACCEPTED,
        'A pending invitation already exists for this email.',
      );
    }

    const { selector, verifierHash, verifier } = this.generateTokenPair();

    await this.invitations.create({
      workspaceId,
      email: normalizedEmail,
      role: input.role,
      selector,
      verifierHash,
      invitedById: invitedByUserId,
      expiresAt: new Date(Date.now() + INVITATION_AUTH_TTL_SECONDS * 1000),
    });

    this.events.publishInvitationCreated({
      workspaceId,
      email: normalizedEmail,
      invitedById: invitedByUserId,
    });

    return { selector, verifier };
  }

  public async acceptInvitation(
    selector: string,
    verifier: string,
    userId: string,
  ): Promise<{ workspaceId: string }> {
    const expectedHash = this.hashToken(selector + verifier);

    const accepted = await this.db.transaction(async (tx) => {
      const [invitation] = await tx
        .select()
        .from(invitations)
        .where(eq(invitations.selector, selector))
        .for('update');

      if (
        !invitation ||
        !this.hashesEqual(invitation.verifierHash, expectedHash)
      ) {
        throw new WorkspacesException(
          WorkspacesErrorCode.INVITATION_NOT_FOUND,
          'Invitation not found.',
        );
      }

      const [actor] = await tx
        .select({
          id: users.id,
          email: users.email,
          emailVerifiedAt: users.emailVerifiedAt,
          status: users.status,
          deletedAt: users.deletedAt,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      if (
        !actor ||
        actor.deletedAt !== null ||
        actor.status !== 'ACTIVE' ||
        !actor.emailVerifiedAt
      ) {
        throw new WorkspacesException(
          WorkspacesErrorCode.INVITATION_EMAIL_NOT_VERIFIED,
          'Verify your email before accepting an invitation.',
        );
      }

      if (
        normalizeEmailAddress(actor.email) !==
        normalizeEmailAddress(invitation.email)
      ) {
        throw new WorkspacesException(
          WorkspacesErrorCode.INVITATION_RECIPIENT_MISMATCH,
          'This invitation was sent to a different email address.',
        );
      }

      const now = new Date();
      if (invitation.status === 'ACCEPTED') {
        throw new WorkspacesException(
          WorkspacesErrorCode.INVITATION_ALREADY_ACCEPTED,
          'Invitation already accepted.',
        );
      }
      if (invitation.status === 'REVOKED') {
        throw new WorkspacesException(
          WorkspacesErrorCode.INVITATION_REVOKED,
          'Invitation has been revoked.',
        );
      }
      if (
        invitation.status === 'EXPIRED' ||
        invitation.expiresAt.getTime() <= now.getTime()
      ) {
        throw new WorkspacesException(
          WorkspacesErrorCode.INVITATION_EXPIRED,
          'Invitation has expired.',
        );
      }
      if (invitation.status !== 'PENDING') {
        throw new WorkspacesException(
          WorkspacesErrorCode.INVITATION_NOT_FOUND,
          'Invitation not found.',
        );
      }

      const [existingMembership] = await tx
        .select({ id: workspaceMembers.id })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, invitation.workspaceId),
            eq(workspaceMembers.userId, userId),
            isNull(workspaceMembers.deletedAt),
          ),
        )
        .limit(1);

      if (existingMembership) {
        throw new WorkspacesException(
          WorkspacesErrorCode.ALREADY_A_MEMBER,
          'You are already a member of this workspace.',
        );
      }

      const [consumed] = await tx
        .update(invitations)
        .set({
          status: 'ACCEPTED',
          acceptedById: userId,
          acceptedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(invitations.id, invitation.id),
            eq(invitations.status, 'PENDING'),
            gt(invitations.expiresAt, now),
          ),
        )
        .returning();

      if (!consumed) {
        throw new WorkspacesException(
          WorkspacesErrorCode.INVITATION_ALREADY_ACCEPTED,
          'Invitation is no longer available.',
        );
      }

      await tx.insert(workspaceMembers).values({
        workspaceId: consumed.workspaceId,
        userId,
        role: consumed.role,
        status: 'ACTIVE',
        joinedAt: now,
        invitationId: consumed.id,
      });

      return {
        workspaceId: consumed.workspaceId,
        email: consumed.email,
        role: consumed.role,
      };
    });

    this.events.publishInvitationAccepted({
      workspaceId: accepted.workspaceId,
      userId,
      email: accepted.email,
    });
    this.events.publishMemberAdded({
      workspaceId: accepted.workspaceId,
      userId,
      role: accepted.role,
    });

    return { workspaceId: accepted.workspaceId };
  }

  public async getInvitations(
    workspaceId: string,
    userId: string,
  ): Promise<InvitationRow[]> {
    await this.requireRole(workspaceId, userId, 'ADMIN');
    return this.invitations.listByWorkspace(workspaceId);
  }

  public async revokeInvitation(
    workspaceId: string,
    invitationId: string,
    userId: string,
  ): Promise<void> {
    await this.requireRole(workspaceId, userId, 'ADMIN');

    const invitation = await this.invitations.findByIdAndWorkspace(
      invitationId,
      workspaceId,
    );
    if (!invitation) {
      throw new WorkspacesException(
        WorkspacesErrorCode.INVITATION_NOT_FOUND,
        'Invitation not found.',
      );
    }
    if (invitation.status === 'ACCEPTED') {
      throw new WorkspacesException(
        WorkspacesErrorCode.INVITATION_ALREADY_ACCEPTED,
        'Invitation already accepted.',
      );
    }
    if (invitation.status === 'REVOKED') {
      throw new WorkspacesException(
        WorkspacesErrorCode.INVITATION_REVOKED,
        'Invitation has been revoked.',
      );
    }

    const revoked = await this.invitations.revokeForWorkspace(
      invitation.id,
      workspaceId,
    );
    if (!revoked) {
      const latest = await this.invitations.findByIdAndWorkspace(
        invitationId,
        workspaceId,
      );
      if (latest?.status === 'ACCEPTED') {
        throw new WorkspacesException(
          WorkspacesErrorCode.INVITATION_ALREADY_ACCEPTED,
          'Invitation already accepted.',
        );
      }
      if (latest?.status === 'REVOKED') {
        throw new WorkspacesException(
          WorkspacesErrorCode.INVITATION_REVOKED,
          'Invitation has been revoked.',
        );
      }
      throw new WorkspacesException(
        WorkspacesErrorCode.INVITATION_NOT_FOUND,
        'Invitation not found.',
      );
    }
  }

  public async getMembership(
    workspaceId: string,
    userId: string,
  ): Promise<WorkspaceMemberRow> {
    const membership = await this.members.findByWorkspaceAndUser(
      workspaceId,
      userId,
    );
    if (!membership) {
      throw new WorkspacesException(
        WorkspacesErrorCode.NOT_A_MEMBER,
        'You are not a member of this workspace.',
      );
    }
    return membership;
  }

  private async requireRole(
    workspaceId: string,
    userId: string,
    minimumRole: WorkspaceRole,
  ): Promise<WorkspaceMemberRow> {
    const membership = await this.members.findByWorkspaceAndUser(
      workspaceId,
      userId,
    );
    if (!membership) {
      throw new WorkspacesException(
        WorkspacesErrorCode.NOT_A_MEMBER,
        'You are not a member of this workspace.',
      );
    }
    if (!this.policy.isAtLeast(membership.role, minimumRole)) {
      throw new WorkspacesException(
        WorkspacesErrorCode.INSUFFICIENT_ROLE,
        `Requires ${minimumRole} role or higher.`,
      );
    }
    return membership;
  }

  private validateSlug(slug: string): void {
    if (slug.length > WORKSPACE_SLUG_MAX_LENGTH) {
      throw new WorkspacesException(
        WorkspacesErrorCode.WORKSPACE_NOT_FOUND,
        `Slug must be at most ${WORKSPACE_SLUG_MAX_LENGTH} characters.`,
      );
    }
    if (!WORKSPACE_SLUG_PATTERN.test(slug)) {
      throw new WorkspacesException(
        WorkspacesErrorCode.WORKSPACE_NOT_FOUND,
        'Slug must be lowercase alphanumeric with dashes.',
      );
    }
  }

  private generateTokenPair(): {
    selector: string;
    verifierHash: string;
    verifier: string;
  } {
    const selector = randomBytes(8).toString('hex');
    const verifier = randomBytes(INVITATION_TOKEN_BYTES).toString('hex');
    const verifierHash = this.hashToken(selector + verifier);
    return { selector, verifierHash, verifier };
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private hashesEqual(storedHash: string, expectedHash: string): boolean {
    const a = Buffer.from(storedHash, 'utf8');
    const b = Buffer.from(expectedHash, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  }
}
