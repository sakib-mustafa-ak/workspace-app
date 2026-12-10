import { describe, expect, it } from 'bun:test';
import { createRequire } from 'node:module';
import type { Db, SQL } from '@repo/database';
import { EventsService } from '../apps/api/src/modules/events/events.service';

const databaseRequire = createRequire(new URL('../packages/database/package.json', import.meta.url));
const { PgDialect } = databaseRequire('drizzle-orm/pg-core') as {
  PgDialect: new () => { sqlToQuery: (query: SQL) => { params: unknown[] } };
};

describe('Events query production timestamp encoding', () => {
  it('encodes the untyped COALESCE cutoff for the PostgreSQL driver', () => {
    let condition!: SQL;
    const chain = {
      from() { return this; },
      where(value: SQL) { condition = value; return this; },
      orderBy() { return this; },
      limit() { return this; },
    };
    const db = { select: () => chain } as unknown as Db;
    new EventsService(db).list('00000000-0000-4000-8000-000000000001');
    const { params } = new PgDialect().sqlToQuery(condition);
    // PGlite accepts raw Date values; postgres-js needs an encoded timestamp
    // when the left-hand SQL expression supplies no column encoder.
    expect(params[0]).toBe('00000000-0000-4000-8000-000000000001');
    expect(typeof params[1]).toBe('string');
    expect(params[1]).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(params.some((value) => value instanceof Date)).toBe(false);
  });
});
