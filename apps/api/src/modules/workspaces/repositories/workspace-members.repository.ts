import { Inject, Injectable } from '@nestjs/common';

import {
  and,
  DATABASE,
  eq,
  inArray,
  isNull,
  ne,
  sql,
  type Db,
  type NewWorkspaceMemberRow,
  type WorkspaceMemberRow,
  users,
  workspaceMembers,
  workspaces,
} from '@repo/database';

export type WorkspaceMemberWithUser = WorkspaceMemberRow & {
  user: { displayName: string; email: string } | null;
};

@Injectable()
export class WorkspaceMembersRepository {
  constructor(@Inject(DATABASE) private readonly db: Db) {}

  public async add(row: NewWorkspaceMemberRow): Promise<WorkspaceMemberRow> {
    const [created] = await this.db
      .insert(workspaceMembers)
      .values(row)
      .returning();
    if (!created) throw new Error('Failed to add workspace member.');
    return created;
  }

  public async findByWorkspaceAndUser(
    workspaceId: string,
    userId: string,
  ): Promise<WorkspaceMemberRow | undefined> {
    const [row] = await this.db
      .select()
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, userId),
          eq(workspaceMembers.status, 'ACTIVE'),
          isNull(workspaceMembers.deletedAt),
        ),
      )
      .limit(1);
    return row;
  }

  /**
   * Non-authorization lookup for member administration flows (role changes,
   * removals) that must still target non-deleted PENDING/SUSPENDED rows.
   */
  public async findNonDeletedByWorkspaceAndUser(
    workspaceId: string,
    userId: string,
  ): Promise<WorkspaceMemberRow | undefined> {
    const [row] = await this.db
      .select()
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, userId),
          isNull(workspaceMembers.deletedAt),
        ),
      )
      .limit(1);
    return row;
  }

  public async findById(id: string): Promise<WorkspaceMemberRow | undefined> {
    const [row] = await this.db
      .select()
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.id, id),
          sql`${workspaceMembers.deletedAt} IS NULL`,
        ),
      )
      .limit(1);
    return row;
  }

  public async listByUser(userId: string): Promise<WorkspaceMemberRow[]> {
    return this.db
      .select()
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.userId, userId),
          sql`${workspaceMembers.deletedAt} IS NULL`,
        ),
      )
      .orderBy(workspaceMembers.joinedAt);
  }

  public async listByWorkspace(
    workspaceId: string,
  ): Promise<WorkspaceMemberWithUser[]> {
    const rows = await this.db
      .select({
        member: workspaceMembers,
        user: { displayName: users.displayName, email: users.email },
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(workspaceMembers.userId, users.id))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          sql`${workspaceMembers.deletedAt} IS NULL`,
        ),
      )
      .orderBy(workspaceMembers.joinedAt);
    return rows.map((r) => ({ ...r.member, user: r.user }));
  }

  /**
   * Memberships for a user, with the workspace display name joined in —
   * used by the user profile's "Workspace memberships" section.
   */
  public async listByUserWithWorkspace(userId: string): Promise<
    Array<{
      workspaceId: string;
      workspaceName: string;
      role: WorkspaceMemberRow['role'];
      joinedAt: Date | null;
    }>
  > {
    return this.db
      .select({
        workspaceId: workspaceMembers.workspaceId,
        workspaceName: workspaces.name,
        role: workspaceMembers.role,
        joinedAt: workspaceMembers.joinedAt,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
      .where(
        and(
          eq(workspaceMembers.userId, userId),
          sql`${workspaceMembers.deletedAt} IS NULL`,
          sql`${workspaces.deletedAt} IS NULL`,
        ),
      )
      .orderBy(workspaceMembers.joinedAt);
  }

  public async updateRole(
    workspaceId: string,
    userId: string,
    role: WorkspaceMemberRow['role'],
  ): Promise<WorkspaceMemberRow> {
    const [updated] = await this.db
      .update(workspaceMembers)
      .set({ role, updatedAt: new Date() })
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, userId),
          sql`${workspaceMembers.deletedAt} IS NULL`,
        ),
      )
      .returning();
    if (!updated) throw new Error('Failed to update member role.');
    return updated;
  }

  public async remove(workspaceId: string, userId: string): Promise<void> {
    await this.db
      .update(workspaceMembers)
      .set({
        status: 'REMOVED',
        deletedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, userId),
        ),
      );
  }

  async countByWorkspaces(
    workspaceIds: string[],
  ): Promise<{ workspaceId: string; count: number }[]> {
    if (workspaceIds.length === 0) return [];
    return this.db
      .select({
        workspaceId: workspaceMembers.workspaceId,
        count: sql<number>`count(*)::int`,
      })
      .from(workspaceMembers)
      .where(
        and(
          sql`${workspaceMembers.workspaceId} IN (${sql.join(
            workspaceIds.map((id) => sql`${id}`),
            sql`,`,
          )})`,
          sql`${workspaceMembers.deletedAt} IS NULL`,
        ),
      )
      .groupBy(workspaceMembers.workspaceId);
  }

  public async listPeerIds(userId: string): Promise<string[]> {
    const shared = await this.db
      .select({ workspaceId: workspaceMembers.workspaceId })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.userId, userId),
          eq(workspaceMembers.status, 'ACTIVE'),
          sql`${workspaceMembers.deletedAt} IS NULL`,
        ),
      );
    if (shared.length === 0) return [];
    const ids = shared.map((r) => r.workspaceId);
    const rows = await this.db
      .selectDistinct({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(
        and(
          inArray(workspaceMembers.workspaceId, ids),
          eq(workspaceMembers.status, 'ACTIVE'),
          sql`${workspaceMembers.deletedAt} IS NULL`,
          ne(workspaceMembers.userId, userId),
        ),
      );
    return rows.map((r) => r.userId);
  }
}
