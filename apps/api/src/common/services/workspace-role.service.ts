import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import {
  DATABASE,
  and,
  eq,
  workspaceMembers,
  WORKSPACE_ROLE_RANK,
  type Db,
  type DbExecutor,
  type WorkspaceRole,
} from '@repo/database';

/** Membership authorization, independent of commercial entitlements. */
@Injectable()
export class WorkspaceRoleService {
  constructor(@Inject(DATABASE) private readonly db: Db) {}

  async requireWorkspaceRole(
    workspaceId: string,
    userId: string,
    minRole: WorkspaceRole,
    tx?: DbExecutor,
  ): Promise<void> {
    const [member] = await (tx ?? this.db)
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, userId),
          eq(workspaceMembers.status, 'ACTIVE'),
        ),
      )
      .limit(1);
    if (
      !member ||
      WORKSPACE_ROLE_RANK[member.role] < WORKSPACE_ROLE_RANK[minRole]
    ) {
      throw new ForbiddenException('Insufficient workspace role.');
    }
  }
}
