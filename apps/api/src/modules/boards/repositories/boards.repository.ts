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
  type Db,
  type DbExecutor,
  type BoardRow,
  type NewBoardRow,
  boards,
  workspaceMembers,
  workspaces,
} from '@repo/database';

@Injectable()
export class BoardsRepository {
  constructor(@Inject(DATABASE) private readonly db: Db) {}

  public async create(row: NewBoardRow, tx?: DbExecutor): Promise<BoardRow> {
    const exec = tx ?? this.db;
    const [created] = await exec.insert(boards).values(row).returning();
    if (!created) throw new Error('Failed to insert board.');
    return created;
  }

  public async findById(id: string): Promise<BoardRow | undefined> {
    const [row] = await this.db
      .select()
      .from(boards)
      .where(sql`${boards.id} = ${id} AND ${boards.deletedAt} IS NULL`)
      .limit(1);
    return row;
  }

  public async listByWorkspace(
    workspaceId: string,
    userId?: string,
    tx?: DbExecutor,
  ): Promise<BoardRow[]> {
    return (tx ?? this.db)
      .select()
      .from(boards)
      .where(
        and(
          eq(boards.workspaceId, workspaceId),
          sql`${boards.deletedAt} IS NULL`,
          userId ? boardVisibleTo(userId, boards.id) : undefined,
        ),
      )
      .orderBy(desc(boards.position), desc(boards.createdAt));
  }

  public async update(
    id: string,
    data: Partial<Pick<NewBoardRow, 'name' | 'description' | 'position'>>,
  ): Promise<BoardRow> {
    const [updated] = await this.db
      .update(boards)
      .set({ ...data, updatedAt: new Date() })
      .where(and(eq(boards.id, id), sql`${boards.deletedAt} IS NULL`))
      .returning();
    if (!updated) throw new Error('Failed to update board.');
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
      name: string;
      workspaceId: string;
      workspaceName: string;
      status: BoardRow['status'];
    }>;
    total: number;
  }> {
    const cleanQuery = opts.query.trim();
    const limit = opts.limit ?? 10;
    const offset = opts.offset ?? 0;
    if (opts.workspaceIds && opts.workspaceIds.length === 0) {
      return { items: [], total: 0 };
    }

    const where = this.buildSearchWhere(
      cleanQuery,
      opts.userId,
      opts.workspaceIds,
    );
    const orderByClauses = cleanQuery
      ? [
          sql`${this.buildSearchRank(cleanQuery)} DESC`,
          desc(boards.updatedAt),
          asc(boards.name),
          asc(boards.id),
        ]
      : [desc(boards.updatedAt), asc(boards.name), asc(boards.id)];

    const [items, countRows] = await Promise.all([
      this.db
        .select({
          id: boards.id,
          name: boards.name,
          workspaceId: boards.workspaceId,
          workspaceName: workspaces.name,
          status: boards.status,
        })
        .from(boards)
        .innerJoin(workspaces, eq(boards.workspaceId, workspaces.id))
        .innerJoin(
          workspaceMembers,
          eq(workspaceMembers.workspaceId, workspaces.id),
        )
        .where(where)
        .orderBy(...orderByClauses)
        .limit(limit)
        .offset(offset),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(boards)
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
  ): Promise<Array<{ id: string; name: string; workspaceId: string }>> {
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
    return items.map(({ id, name, workspaceId }) => ({
      id,
      name,
      workspaceId,
    }));
  }

  private buildSearchWhere(
    cleanQuery: string,
    userId?: string,
    workspaceIds?: string[],
  ) {
    const conditions = [
      isNull(boards.deletedAt),
      isNull(workspaces.deletedAt),
      ne(workspaces.status, 'DELETED'),
    ];
    if (workspaceIds) {
      conditions.push(inArray(boards.workspaceId, workspaceIds));
    }
    if (userId) {
      conditions.push(
        eq(workspaceMembers.userId, userId),
        eq(workspaceMembers.status, 'ACTIVE'),
        isNull(workspaceMembers.deletedAt),
        boardVisibleTo(userId, boards.id),
      );
    }
    if (cleanQuery.length > 0) {
      const escaped = cleanQuery.replace(/[\\%_]/g, '\\$&');
      const containsPattern = `%${escaped}%`;
      conditions.push(
        sql`(${boards.searchVector} @@ websearch_to_tsquery('english', ${cleanQuery}) OR ${boards.name} ILIKE ${containsPattern} ESCAPE '\\' OR COALESCE(${boards.description}, '') ILIKE ${containsPattern} ESCAPE '\\')`,
      );
    }
    return and(...conditions);
  }

  private buildSearchRank(cleanQuery: string) {
    const escaped = cleanQuery.replace(/[\\%_]/g, '\\$&');
    const containsPattern = `%${escaped}%`;
    const prefixPattern = `${escaped}%`;
    return sql`(${sql.raw('CASE')} WHEN lower(${boards.name}) = lower(${cleanQuery}) THEN 100 WHEN ${boards.name} ILIKE ${prefixPattern} ESCAPE '\\' THEN 50 WHEN ${boards.name} ILIKE ${containsPattern} ESCAPE '\\' THEN 20 ELSE 0 END + COALESCE(ts_rank(${boards.searchVector}, websearch_to_tsquery('english', ${cleanQuery})), 0) * 10)`;
  }

  public async archive(id: string): Promise<void> {
    await this.db
      .update(boards)
      .set({
        status: 'ARCHIVED',
        archivedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(boards.id, id));
  }

  public async unarchive(id: string): Promise<void> {
    await this.db
      .update(boards)
      .set({
        status: 'ACTIVE',
        archivedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(boards.id, id));
  }

  public async softDelete(id: string): Promise<void> {
    await this.db
      .update(boards)
      .set({
        deletedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(boards.id, id));
  }
}
