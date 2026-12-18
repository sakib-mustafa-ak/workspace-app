import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  DATABASE,
  and,
  auditEvents,
  boardColumns,
  boards,
  checklistItems,
  desc,
  eq,
  isNull,
  notionImportRuns,
  sql,
  tasks,
  workspaceMembers,
  workspaces,
  type BoardRow,
  type Db,
  type NewBoardColumnRow,
  type NewChecklistItemRow,
  type NewTaskRow,
} from '@repo/database';
import { BoardAccessService } from '../../common/board-access/board-access.service';
import {
  boardVisibleTo,
  canUseBoard,
} from '../../common/board-access/board-visibility';
import { WorkspaceRoleService } from '../../common/services/workspace-role.service';
import { BoardsEventBus } from '../boards/events/boards.events';
import type { NotionImportDto, NotionPreviewDto } from './notion-import.dto';
import {
  parseNotionSource,
  type NotionDuplicateWarning,
  type NotionImportPreview,
} from './notion-parser';
import {
  NotionProviderService,
  type NotionSourcesPage,
} from './notion-provider.service';

export type NotionImportResponse = {
  board: BoardRow;
  preview: NotionImportPreview;
  duplicate: boolean;
  createdNewBoard: boolean;
};

export const NOTION_IN_PROGRESS_STALE_MS = 2 * 60_000;

type StoredNotionRunSummary = {
  board?: BoardRow;
  preview?: NotionImportPreview;
  createdNewBoard?: boolean;
  requestedBoardId?: string | null;
};

function resolveRequestedBoardId(existing: {
  boardId: string | null;
  status: string;
  summary: unknown;
}): string | null {
  const summary =
    existing.summary &&
    typeof existing.summary === 'object' &&
    !Array.isArray(existing.summary)
      ? (existing.summary as StoredNotionRunSummary)
      : null;
  if (summary && 'requestedBoardId' in summary) {
    return summary.requestedBoardId ?? null;
  }
  if (existing.status === 'COMPLETED' && summary?.createdNewBoard) {
    return null;
  }
  return existing.boardId ?? null;
}

@Injectable()
export class NotionImportService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(NotionProviderService)
    private readonly provider: NotionProviderService,
    @Inject(WorkspaceRoleService) private readonly roles: WorkspaceRoleService,
    @Inject(BoardAccessService)
    private readonly boardAccess: BoardAccessService,
    @Inject(BoardsEventBus) private readonly events: BoardsEventBus,
  ) {}

  listSources(userId: string, cursor?: string): Promise<NotionSourcesPage> {
    return this.provider.listSources(userId, cursor);
  }

  private async verifyDestinationAccess(
    workspaceId: string,
    userId: string,
    boardId?: string,
  ): Promise<void> {
    await this.roles.requireWorkspaceRole(workspaceId, userId, 'EDITOR');
    if (boardId) {
      const { board } = await this.boardAccess.require(
        boardId,
        userId,
        workspaceId,
      );
      if (board.status === 'ARCHIVED') {
        throw new BadRequestException('Cannot import into an archived board.');
      }
    }
  }

  async preview(
    userId: string,
    dto: NotionPreviewDto,
  ): Promise<NotionImportPreview> {
    await this.verifyDestinationAccess(dto.workspaceId, userId, dto.boardId);

    const fetched = await this.provider.fetchSourceContent(
      userId,
      dto.sourceId,
      dto.sourceType,
    );
    const parsed = parseNotionSource(fetched);

    const previousRuns = await this.db
      .select({
        id: notionImportRuns.id,
        boardId: notionImportRuns.boardId,
        createdAt: notionImportRuns.createdAt,
      })
      .from(notionImportRuns)
      .innerJoin(
        boards,
        and(
          eq(notionImportRuns.boardId, boards.id),
          eq(boards.workspaceId, dto.workspaceId),
          isNull(boards.deletedAt),
        ),
      )
      .where(
        and(
          eq(notionImportRuns.workspaceId, dto.workspaceId),
          eq(notionImportRuns.sourceId, dto.sourceId),
          eq(notionImportRuns.status, 'COMPLETED'),
          boardVisibleTo(userId, boards.id),
        ),
      )
      .orderBy(desc(notionImportRuns.createdAt));

    const latestRun = previousRuns[0];
    const duplicateWarning: NotionDuplicateWarning = latestRun
      ? {
          alreadyImported: true,
          previousImportCount: previousRuns.length,
          lastImportedAt: latestRun.createdAt.toISOString(),
          lastBoardId: latestRun.boardId ?? null,
        }
      : {
          alreadyImported: false,
          previousImportCount: 0,
          lastImportedAt: null,
          lastBoardId: null,
        };

    return {
      ...parsed.preview,
      duplicateWarning,
    };
  }

  async importSource(
    userId: string,
    dto: NotionImportDto,
  ): Promise<NotionImportResponse> {
    await this.verifyDestinationAccess(dto.workspaceId, userId, dto.boardId);

    const requestedBoardId = dto.boardId ?? null;
    const now = new Date();
    const [inserted] = await this.db
      .insert(notionImportRuns)
      .values({
        workspaceId: dto.workspaceId,
        userId,
        idempotencyKey: dto.idempotencyKey,
        sourceId: dto.sourceId,
        sourceType: dto.sourceType,
        boardId: requestedBoardId,
        status: 'IN_PROGRESS',
        summary: { requestedBoardId },
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({
        target: [
          notionImportRuns.workspaceId,
          notionImportRuns.userId,
          notionImportRuns.idempotencyKey,
        ],
      })
      .returning();

    let runId = inserted?.id;
    let runStartedAt = inserted?.updatedAt;
    if (!runId) {
      const [existing] = await this.db
        .select()
        .from(notionImportRuns)
        .where(
          and(
            eq(notionImportRuns.workspaceId, dto.workspaceId),
            eq(notionImportRuns.userId, userId),
            eq(notionImportRuns.idempotencyKey, dto.idempotencyKey),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new ConflictException(
          'Import state conflict. Retry with a new idempotency key.',
        );
      }

      const existingRequestedBoardId = resolveRequestedBoardId(existing);
      if (
        existing.sourceId !== dto.sourceId ||
        existing.sourceType !== dto.sourceType ||
        existingRequestedBoardId !== requestedBoardId
      ) {
        throw new ConflictException(
          'This idempotency key was already used for a different Notion source or destination.',
        );
      }

      if (existing.status === 'COMPLETED' && existing.summary) {
        const saved = existing.summary as unknown as StoredNotionRunSummary;
        const completedBoardId = existing.boardId ?? saved.board?.id;
        if (!completedBoardId || !saved.board || !saved.preview) {
          throw new ConflictException(
            'Previous import summary is incomplete. Retry with a new idempotency key.',
          );
        }
        await this.boardAccess.require(
          completedBoardId,
          userId,
          dto.workspaceId,
        );
        return {
          board: saved.board,
          preview: saved.preview,
          createdNewBoard: Boolean(saved.createdNewBoard),
          duplicate: true,
        };
      }

      if (existing.status === 'IN_PROGRESS') {
        const staleBefore = new Date(Date.now() - NOTION_IN_PROGRESS_STALE_MS);
        if (existing.updatedAt.getTime() > staleBefore.getTime()) {
          throw new ConflictException(
            'A Notion import with this idempotency key is already in progress.',
          );
        }
        const reclaimAt = new Date();
        const [reclaimedStale] = await this.db
          .update(notionImportRuns)
          .set({
            status: 'IN_PROGRESS',
            boardId: requestedBoardId,
            summary: { requestedBoardId },
            updatedAt: reclaimAt,
          })
          .where(
            and(
              eq(notionImportRuns.id, existing.id),
              eq(notionImportRuns.status, 'IN_PROGRESS'),
              sql`${notionImportRuns.updatedAt} <= ${staleBefore.toISOString()}::timestamptz`,
            ),
          )
          .returning();

        if (!reclaimedStale) {
          throw new ConflictException(
            'A Notion import with this idempotency key is already in progress.',
          );
        }
        runId = reclaimedStale.id;
        runStartedAt = reclaimedStale.updatedAt;
      } else {
        const reclaimAt = new Date();
        const [reclaimed] = await this.db
          .update(notionImportRuns)
          .set({
            status: 'IN_PROGRESS',
            boardId: requestedBoardId,
            summary: { requestedBoardId },
            updatedAt: reclaimAt,
          })
          .where(
            and(
              eq(notionImportRuns.id, existing.id),
              eq(notionImportRuns.status, 'FAILED'),
            ),
          )
          .returning();

        if (!reclaimed) {
          throw new ConflictException(
            'A Notion import with this idempotency key is already in progress.',
          );
        }
        runId = reclaimed.id;
        runStartedAt = reclaimed.updatedAt;
      }
    }

    try {
      const fetched = await this.provider.fetchSourceContent(
        userId,
        dto.sourceId,
        dto.sourceType,
      );
      const parsed = parseNotionSource(fetched);

      const committed = await this.db.transaction(async (tx) => {
        const [lockedRun] = await tx
          .select({
            id: notionImportRuns.id,
            status: notionImportRuns.status,
            updatedAt: notionImportRuns.updatedAt,
          })
          .from(notionImportRuns)
          .where(eq(notionImportRuns.id, runId))
          .for('update');
        if (
          !lockedRun ||
          lockedRun.status !== 'IN_PROGRESS' ||
          (runStartedAt &&
            lockedRun.updatedAt.getTime() !== runStartedAt.getTime())
        ) {
          throw new ConflictException(
            'This import attempt was superseded by a newer retry.',
          );
        }

        const [lockedWorkspace] = await tx
          .select({ id: workspaces.id })
          .from(workspaces)
          .where(eq(workspaces.id, dto.workspaceId))
          .for('update');
        if (!lockedWorkspace) {
          throw new ForbiddenException('Workspace access denied.');
        }

        await this.roles.requireWorkspaceRole(
          dto.workspaceId,
          userId,
          'EDITOR',
          tx,
        );

        let targetBoard: BoardRow;
        let columnOffset = 0;
        let createdNewBoard = false;

        if (dto.boardId) {
          const [existingBoard] = await tx
            .select()
            .from(boards)
            .where(
              and(
                eq(boards.id, dto.boardId),
                eq(boards.workspaceId, dto.workspaceId),
                isNull(boards.deletedAt),
              ),
            )
            .for('update');
          const [member] = await tx
            .select({ role: workspaceMembers.role })
            .from(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, dto.workspaceId),
                eq(workspaceMembers.userId, userId),
                eq(workspaceMembers.status, 'ACTIVE'),
              ),
            )
            .limit(1);
          if (
            !existingBoard ||
            !member ||
            !canUseBoard(member.role, userId, existingBoard.accessUserIds)
          ) {
            throw new ForbiddenException('Board access denied.');
          }
          if (existingBoard.status === 'ARCHIVED') {
            throw new BadRequestException(
              'Cannot import into an archived board.',
            );
          }
          const [lastColumn] = await tx
            .select({
              position: sql<number>`coalesce(max(${boardColumns.position}), -1)`,
            })
            .from(boardColumns)
            .where(eq(boardColumns.boardId, existingBoard.id));

          targetBoard = existingBoard;
          columnOffset = Number(lastColumn?.position ?? -1) + 1;
          createdNewBoard = false;
        } else {
          const [lastBoard] = await tx
            .select({
              position: sql<number>`coalesce(max(${boards.position}), -1)`,
            })
            .from(boards)
            .where(
              and(
                eq(boards.workspaceId, dto.workspaceId),
                isNull(boards.deletedAt),
              ),
            );
          const [created] = await tx
            .insert(boards)
            .values({
              workspaceId: dto.workspaceId,
              name: parsed.name,
              description: parsed.description,
              position: Number(lastBoard?.position ?? -1) + 1,
            })
            .returning();
          if (!created) {
            throw new Error('Failed to create imported board.');
          }
          targetBoard = created;
          columnOffset = 0;
          createdNewBoard = true;
        }

        const taskRows: NewTaskRow[] = [];
        const itemRows: NewChecklistItemRow[] = [];
        const columnRows: NewBoardColumnRow[] = parsed.columns.map(
          (column, index) => {
            const columnId = randomUUID();
            column.cards.forEach((card, cardPosition) => {
              const taskId = randomUUID();
              taskRows.push({
                id: taskId,
                workspaceId: dto.workspaceId,
                boardId: targetBoard.id,
                columnId,
                title: card.title,
                description: card.description,
                position: cardPosition,
                createdById: userId,
                status: card.status,
                dueDate: card.dueDate ? new Date(card.dueDate) : null,
              });
              card.items.forEach((item, itemPosition) => {
                itemRows.push({
                  taskId,
                  text: item.text,
                  completed: item.completed,
                  position: itemPosition,
                });
              });
            });
            return {
              id: columnId,
              boardId: targetBoard.id,
              name: column.name,
              position: columnOffset + index,
            };
          },
        );

        for (let i = 0; i < columnRows.length; i += 200) {
          await tx.insert(boardColumns).values(columnRows.slice(i, i + 200));
        }
        for (let i = 0; i < taskRows.length; i += 200) {
          await tx.insert(tasks).values(taskRows.slice(i, i + 200));
        }
        for (let i = 0; i < itemRows.length; i += 500) {
          await tx.insert(checklistItems).values(itemRows.slice(i, i + 500));
        }

        const summary = {
          board: targetBoard,
          preview: parsed.preview,
          createdNewBoard,
          requestedBoardId,
        };

        await tx
          .update(notionImportRuns)
          .set({
            status: 'COMPLETED',
            boardId: targetBoard.id,
            summary,
            updatedAt: new Date(),
          })
          .where(eq(notionImportRuns.id, runId));

        await tx.insert(auditEvents).values({
          workspaceId: dto.workspaceId,
          userId,
          action: 'plugin.notion.imported',
          resourceType: 'board',
          resourceId: targetBoard.id,
          metadata: {
            sourceId: dto.sourceId,
            sourceType: dto.sourceType,
            createdNewBoard,
            columnCount: columnRows.length,
            taskCount: taskRows.length,
            checklistItemCount: itemRows.length,
            unsupportedBlockCount: parsed.preview.unsupportedBlocks.reduce(
              (sum, block) => sum + block.count,
              0,
            ),
            truncated: parsed.preview.truncated,
          },
        });

        return {
          board: targetBoard,
          preview: parsed.preview,
          createdNewBoard,
        };
      });

      if (committed.createdNewBoard) {
        this.events.publishBoardCreated({
          boardId: committed.board.id,
          workspaceId: dto.workspaceId,
          createdBy: userId,
        });
      }

      return {
        ...committed,
        duplicate: false,
      };
    } catch (err) {
      try {
        await this.db
          .update(notionImportRuns)
          .set({ status: 'FAILED', updatedAt: new Date() })
          .where(
            and(
              eq(notionImportRuns.id, runId),
              eq(notionImportRuns.status, 'IN_PROGRESS'),
              runStartedAt
                ? eq(notionImportRuns.updatedAt, runStartedAt)
                : undefined,
            ),
          );
      } catch {
        // Keep the original import failure rather than masking it.
      }
      throw err;
    }
  }
}
