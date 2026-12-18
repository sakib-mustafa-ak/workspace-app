import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  asc,
  DATABASE,
  desc,
  eq,
  isNull,
  ne,
  sql,
  workspaceMembers,
  workspaces,
  type Db,
} from '@repo/database';

@Injectable()
export class SearchWorkspacesRepository {
  constructor(@Inject(DATABASE) private readonly db: Db) {}

  public async searchAccessible(opts: {
    userId: string;
    query: string;
    limit?: number;
    offset?: number;
  }): Promise<{
    items: Array<{ id: string; name: string; slug: string }>;
    total: number;
  }> {
    const cleanQuery = opts.query.trim();
    const limit = opts.limit ?? 10;
    const offset = opts.offset ?? 0;

    const conditions = [
      eq(workspaceMembers.userId, opts.userId),
      eq(workspaceMembers.status, 'ACTIVE'),
      isNull(workspaceMembers.deletedAt),
      isNull(workspaces.deletedAt),
      ne(workspaces.status, 'DELETED'),
    ];

    let orderByClauses = [
      desc(workspaces.updatedAt),
      asc(workspaces.name),
      asc(workspaces.id),
    ];

    if (cleanQuery.length > 0) {
      const escaped = cleanQuery.replace(/[\\%_]/g, '\\$&');
      const containsPattern = `%${escaped}%`;
      const prefixPattern = `${escaped}%`;
      conditions.push(
        sql`(${workspaces.name} ILIKE ${containsPattern} ESCAPE '\\' OR ${workspaces.slug} ILIKE ${containsPattern} ESCAPE '\\')`,
      );
      const rank = sql`CASE
        WHEN lower(${workspaces.name}) = lower(${cleanQuery}) OR lower(${workspaces.slug}) = lower(${cleanQuery}) THEN 100
        WHEN ${workspaces.name} ILIKE ${prefixPattern} ESCAPE '\\' OR ${workspaces.slug} ILIKE ${prefixPattern} ESCAPE '\\' THEN 50
        ELSE 20
      END`;
      orderByClauses = [
        sql`${rank} DESC`,
        desc(workspaces.updatedAt),
        asc(workspaces.name),
        asc(workspaces.id),
      ];
    }

    const where = and(...conditions);

    const [items, countRows] = await Promise.all([
      this.db
        .select({
          id: workspaces.id,
          name: workspaces.name,
          slug: workspaces.slug,
        })
        .from(workspaces)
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
        .from(workspaces)
        .innerJoin(
          workspaceMembers,
          eq(workspaceMembers.workspaceId, workspaces.id),
        )
        .where(where),
    ]);

    return { items, total: countRows[0]?.count ?? 0 };
  }
}
