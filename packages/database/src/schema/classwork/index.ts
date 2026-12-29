import { sql } from 'drizzle-orm';
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { CREATED_AT, DELETED_AT, PRIMARY_ID, UPDATED_AT } from '../common.js';
import { users } from '../users/user.schema.js';
import { workspaces } from '../workspaces/workspace.schema.js';

export const classworkPosts = pgTable(
  'classwork_posts',
  {
    id: PRIMARY_ID(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    topic: text('topic').notNull(),
    instructions: text('instructions').notNull(),
    resourceUrl: text('resource_url'),
    idempotencyKey: text('idempotency_key'),
    publishedAt: timestamp('published_at', {
      withTimezone: true,
      mode: 'date',
    })
      .notNull()
      .defaultNow(),
    createdAt: CREATED_AT(),
    updatedAt: UPDATED_AT(),
    deletedAt: DELETED_AT(),
  },
  (table) => ({
    workspacePublishedIdx: index('classwork_posts_workspace_published_idx').on(
      table.workspaceId,
      table.publishedAt,
      table.id,
    ),
    workspaceAuthorIdempotencyUnique: uniqueIndex(
      'classwork_posts_workspace_author_idempotency_idx',
    )
      .on(table.workspaceId, table.authorId, table.idempotencyKey)
      .where(sql`"idempotency_key" IS NOT NULL`),
    idempotencyKeyBounds: check(
      'classwork_posts_idempotency_key_bounds',
      sql`${table.idempotencyKey} IS NULL OR char_length(btrim(${table.idempotencyKey})) BETWEEN 1 AND 128`,
    ),
    topicNotBlank: check(
      'classwork_posts_topic_bounds',
      sql`char_length(btrim(${table.topic})) BETWEEN 1 AND 160`,
    ),
    instructionsNotBlank: check(
      'classwork_posts_instructions_bounds',
      sql`char_length(btrim(${table.instructions})) BETWEEN 1 AND 5000`,
    ),
    resourceUrlHttp: check(
      'classwork_posts_resource_url_http',
      sql`${table.resourceUrl} IS NULL OR (char_length(${table.resourceUrl}) <= 2048 AND ${table.resourceUrl} ~* '^https?://')`,
    ),
  }),
);

export type ClassworkPostRow = typeof classworkPosts.$inferSelect;
export type NewClassworkPostRow = typeof classworkPosts.$inferInsert;
