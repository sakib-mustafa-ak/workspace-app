import { Inject, Injectable } from '@nestjs/common';
import { boardVisibleTo } from '../../../common/board-access/board-visibility';

import {
  and,
  asc,
  DATABASE,
  desc,
  eq,
  inArray,
  isNull,
  ne,
  sql,
  type BoardColumnRow,
  type BoardRow,
  type Db,
  type DbExecutor,
  type NewTaskRow,
  type TaskRow,
  boardColumns,
  boards,
  tasks,
  workspaceMembers,
  workspaces,
} from '@repo/database';

@Injectable()
export class TasksRepository {
  constructor(@Inject(DATABASE) private readonly db: Db) {}

  public async create(row: NewTaskRow, tx?: DbExecutor): Promise<TaskRow> {
    const exec = tx ?? this.db;
    const [created] = await exec.insert(tasks).values(row).returning();
    if (!created) throw new Error('Failed to insert task.');
    return created;
  }

  public async findById(id: string): Promise<TaskRow | undefined> {
    const [row] = await this.db
      .select()
      .from(tasks)
      .where(sql`${tasks.id} = ${id} AND ${tasks.deletedAt} IS NULL`)
      .limit(1);
    return row;
  }

  public async listByBoard(boardId: string): Promise<TaskRow[]> {
    return this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.boardId, boardId), sql`${tasks.deletedAt} IS NULL`))
      .orderBy(sql`${tasks.position} ASC NULLS LAST`);
  }

  public async listByColumn(columnId: string): Promise<TaskRow[]> {
    return this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.columnId, columnId), sql`${tasks.deletedAt} IS NULL`))
      .orderBy(sql`${tasks.position} ASC NULLS LAST`, desc(tasks.createdAt));
  }

  public async update(
    id: string,
    data: Partial<
      Pick<
        NewTaskRow,
        | 'title'
        | 'description'
        | 'status'
        | 'priority'
        | 'position'
        | 'assigneeId'
        | 'columnId'
        | 'dueDate'
        | 'completedAt'
      >
    >,
  ): Promise<TaskRow> {
    const [updated] = await this.db
      .update(tasks)
      .set({ ...data, updatedAt: new Date() })
      .where(and(eq(tasks.id, id), sql`${tasks.deletedAt} IS NULL`))
      .returning();
    if (!updated) throw new Error('Failed to update task.');
    return updated;
  }

  public async searchAccessible(opts: {
    userId: string;
    query: string;
    limit?: number;
    offset?: number;
    workspaceIds?: string[];
  }): Promise<{
    items: Array<{
      id: string;
      title: string;
      boardId: string;
      boardName: string;
      workspaceId: string;
      workspaceName: string;
      status: TaskRow['status'];
    }>;
    total: number;
  }> {
    const cleanQuery = opts.query.trim();
    if (!cleanQuery) return { items: [], total: 0 };
    if (opts.workspaceIds && opts.workspaceIds.length === 0) {
      return { items: [], total: 0 };
    }
    const limit = opts.limit ?? 10;
    const offset = opts.offset ?? 0;
    const where = this.buildSearchWhere(
      cleanQuery,
      opts.userId,
      opts.workspaceIds,
    );

    const [items, countRows] = await Promise.all([
      this.db
        .select({
          id: tasks.id,
          title: tasks.title,
          boardId: tasks.boardId,
          boardName: boards.name,
          workspaceId: tasks.workspaceId,
          workspaceName: workspaces.name,
          status: tasks.status,
        })
        .from(tasks)
        .innerJoin(
          boards,
          and(
            eq(tasks.boardId, boards.id),
            eq(boards.workspaceId, tasks.workspaceId),
          ),
        )
        .innerJoin(workspaces, eq(boards.workspaceId, workspaces.id))
        .innerJoin(
          workspaceMembers,
          eq(workspaceMembers.workspaceId, workspaces.id),
        )
        .where(where)
        .orderBy(
          sql`${this.buildSearchRank(cleanQuery)} DESC`,
          desc(tasks.updatedAt),
          asc(tasks.title),
          asc(tasks.id),
        )
        .limit(limit)
        .offset(offset),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(tasks)
        .innerJoin(
          boards,
          and(
            eq(tasks.boardId, boards.id),
            eq(boards.workspaceId, tasks.workspaceId),
          ),
        )
        .innerJoin(workspaces, eq(boards.workspaceId, workspaces.id))
        .innerJoin(
          workspaceMembers,
          eq(workspaceMembers.workspaceId, workspaces.id),
        )
        .where(where),
    ]);

    return { items, total: countRows[0]?.count ?? 0 };
  }

  public async searchByQuery(
    workspaceIds: string[],
    query: string,
    limit = 20,
    userId: string,
  ): Promise<
    Array<{ id: string; boardId: string; workspaceId: string; title: string }>
  > {
    if (workspaceIds.length === 0 || !userId) return [];
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];
    const { items } = await this.searchAccessible({
      userId,
      query: cleanQuery,
      limit,
      offset: 0,
      workspaceIds,
    });
    return items.map(({ id, boardId, workspaceId, title }) => ({
      id,
      boardId,
      workspaceId,
      title,
    }));
  }

  private buildSearchWhere(
    cleanQuery: string,
    userId?: string,
    workspaceIds?: string[],
  ) {
    const escaped = cleanQuery.replace(/[\\%_]/g, '\\$&');
    const containsPattern = `%${escaped}%`;
    const conditions = [
      isNull(tasks.deletedAt),
      isNull(boards.deletedAt),
      isNull(workspaces.deletedAt),
      ne(workspaces.status, 'DELETED'),
      sql`(${tasks.searchVector} @@ websearch_to_tsquery('english', ${cleanQuery}) OR ${tasks.title} ILIKE ${containsPattern} ESCAPE '\\' OR COALESCE(${tasks.description}, '') ILIKE ${containsPattern} ESCAPE '\\')`,
    ];
    if (workspaceIds) {
      conditions.push(inArray(tasks.workspaceId, workspaceIds));
    }
    if (userId) {
      conditions.push(
        eq(workspaceMembers.userId, userId),
        eq(workspaceMembers.status, 'ACTIVE'),
        isNull(workspaceMembers.deletedAt),
        boardVisibleTo(userId, boards.id),
      );
    }
    return and(...conditions);
  }

  private buildSearchRank(cleanQuery: string) {
    const escaped = cleanQuery.replace(/[\\%_]/g, '\\$&');
    const containsPattern = `%${escaped}%`;
    const prefixPattern = `${escaped}%`;
    return sql`(${sql.raw('CASE')} WHEN lower(${tasks.title}) = lower(${cleanQuery}) THEN 100 WHEN ${tasks.title} ILIKE ${prefixPattern} ESCAPE '\\' THEN 50 WHEN ${tasks.title} ILIKE ${containsPattern} ESCAPE '\\' THEN 20 ELSE 0 END + COALESCE(ts_rank(${tasks.searchVector}, websearch_to_tsquery('english', ${cleanQuery})), 0) * 10)`;
  }

  public async softDelete(id: string): Promise<void> {
    await this.db
      .update(tasks)
      .set({
        deletedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(tasks.id, id));
  }

  public async findColumnById(id: string): Promise<BoardColumnRow | undefined> {
    const [row] = await this.db
      .select()
      .from(boardColumns)
      .where(
        sql`${boardColumns.id} = ${id} AND ${boardColumns.deletedAt} IS NULL`,
      )
      .limit(1);
    return row;
  }

  public async findBoardById(id: string): Promise<BoardRow | undefined> {
    const [row] = await this.db
      .select()
      .from(boards)
      .where(sql`${boards.id} = ${id} AND ${boards.deletedAt} IS NULL`)
      .limit(1);
    return row;
  }
}
