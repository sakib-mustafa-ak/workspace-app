import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { CREATED_AT, DELETED_AT, PRIMARY_ID, UPDATED_AT } from '../common.js';
import { users } from '../users/user.schema.js';
import { workspaces } from '../workspaces/workspace.schema.js';

export const courseAssignments = pgTable(
  'course_assignments',
  {
    id: PRIMARY_ID(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    title: text('title').notNull(),
    instructions: text('instructions').notNull(),
    dueAt: timestamp('due_at', {
      withTimezone: true,
      mode: 'date',
    }).notNull(),
    dueTimezone: text('due_timezone').notNull(),
    driveAccountEmail: text('drive_account_email'),
    idempotencyKey: text('idempotency_key'),
    createdAt: CREATED_AT(),
    updatedAt: UPDATED_AT(),
    deletedAt: DELETED_AT(),
  },
  (table) => ({
    workspaceDueIdx: index('course_assignments_workspace_due_idx').on(
      table.workspaceId,
      table.dueAt,
      table.id,
    ),
    workspaceAuthorIdempotencyUnique: uniqueIndex(
      'course_assignments_workspace_author_idempotency_idx',
    )
      .on(table.workspaceId, table.authorId, table.idempotencyKey)
      .where(sql`"idempotency_key" IS NOT NULL`),
    titleBounds: check(
      'course_assignments_title_bounds',
      sql`char_length(btrim(${table.title})) BETWEEN 1 AND 160`,
    ),
    instructionsBounds: check(
      'course_assignments_instructions_bounds',
      sql`char_length(btrim(${table.instructions})) BETWEEN 1 AND 5000`,
    ),
    timezoneBounds: check(
      'course_assignments_timezone_bounds',
      sql`char_length(btrim(${table.dueTimezone})) BETWEEN 1 AND 64`,
    ),
    idempotencyKeyBounds: check(
      'course_assignments_idempotency_key_bounds',
      sql`${table.idempotencyKey} IS NULL OR char_length(btrim(${table.idempotencyKey})) BETWEEN 1 AND 128`,
    ),
  }),
);

export const assignmentSubmissions = pgTable(
  'assignment_submissions',
  {
    id: PRIMARY_ID(),
    assignmentId: uuid('assignment_id')
      .notNull()
      .references(() => courseAssignments.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    studentUserId: uuid('student_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    driveFileId: text('drive_file_id').notNull(),
    driveUrl: text('drive_url').notNull(),
    submittedAt: timestamp('submitted_at', {
      withTimezone: true,
      mode: 'date',
    }).notNull(),
    replacedAt: timestamp('replaced_at', {
      withTimezone: true,
      mode: 'date',
    }),
    fileStatus: text('file_status').notNull(),
    fileStatusDetail: text('file_status_detail'),
    driveFileName: text('drive_file_name'),
    driveMimeType: text('drive_mime_type'),
    driveFileSize: integer('drive_file_size'),
    lastCheckedAt: timestamp('last_checked_at', {
      withTimezone: true,
      mode: 'date',
    }).notNull(),
    createdAt: CREATED_AT(),
    updatedAt: UPDATED_AT(),
  },
  (table) => ({
    assignmentStudentUnique: uniqueIndex(
      'assignment_submissions_assignment_student_unique_idx',
    ).on(table.assignmentId, table.studentUserId),
    workspaceIdx: index('assignment_submissions_workspace_idx').on(
      table.workspaceId,
      table.assignmentId,
    ),
    fileStatusValid: check(
      'assignment_submissions_file_status_valid',
      sql`${table.fileStatus} IN ('READY', 'NEEDS_ACCESS', 'WRONG_FILENAME', 'UNSUPPORTED_FILE')`,
    ),
  }),
);

export type CourseAssignmentRow = typeof courseAssignments.$inferSelect;
export type NewCourseAssignmentRow = typeof courseAssignments.$inferInsert;
export type AssignmentSubmissionRow =
  typeof assignmentSubmissions.$inferSelect;
export type NewAssignmentSubmissionRow =
  typeof assignmentSubmissions.$inferInsert;
