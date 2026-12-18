import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { CREATED_AT, PRIMARY_ID, UPDATED_AT } from "../common.js";
import { workspaces } from "../workspaces/workspace.schema.js";
import { users } from "../users/user.schema.js";
import { tasks } from "../tasks/task.schema.js";

// Personal installations apply in every workspace the account can access.
export const accountPlugins = pgTable(
  "account_plugins",
  {
    id: PRIMARY_ID(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    key: text("key").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    credentials: text("credentials"),
    credentialsContext: text("credentials_context"),
    settings: jsonb("settings").$type<Record<string, unknown>>(),
    createdAt: CREATED_AT(),
    updatedAt: UPDATED_AT(),
  },
  (t) => ({
    userKey: uniqueIndex("account_plugins_user_key").on(t.userId, t.key),
  }),
);

export const accountPluginOauthStates = pgTable(
  "account_plugin_oauth_states",
  {
    hash: text("hash").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    provider: text("provider").notNull(),
    verifier: text("verifier").notNull(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
  },
  (t) => ({
    expiry: index("account_plugin_oauth_states_expiry").on(t.expiresAt),
  }),
);

export const workspacePlugins = pgTable(
  "workspace_plugins",
  {
    id: PRIMARY_ID(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "restrict" }),
    key: text("key").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    connectedBy: uuid("connected_by").references(() => users.id, {
      onDelete: "restrict",
    }),
    // Authenticated ciphertext only. Never select this column into API responses.
    credentials: text("credentials"),
    createdAt: CREATED_AT(),
    updatedAt: UPDATED_AT(),
  },
  (t) => ({
    workspaceKey: uniqueIndex("workspace_plugins_workspace_key").on(
      t.workspaceId,
      t.key,
    ),
  }),
);

export const pluginOauthStates = pgTable(
  "plugin_oauth_states",
  {
    hash: text("hash").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    provider: text("provider").notNull(),
    verifier: text("verifier").notNull(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
  },
  (t) => ({ expiry: index("plugin_oauth_states_expiry").on(t.expiresAt) }),
);

export const taskTimeEntries = pgTable(
  "task_time_entries",
  {
    id: PRIMARY_ID(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "restrict" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true, mode: "date" }),
  },
  (t) => ({
    task: index("task_time_entries_task").on(t.taskId),
    running: uniqueIndex("task_time_entries_one_running")
      .on(t.workspaceId, t.userId)
      .where(sql`${t.endedAt} IS NULL`),
    duration: check(
      "task_time_entries_valid_duration",
      sql`${t.endedAt} IS NULL OR ${t.endedAt} >= ${t.startedAt}`,
    ),
  }),
);

export const taskVotes = pgTable(
  "task_votes",
  {
    id: PRIMARY_ID(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: CREATED_AT(),
  },
  (t) => ({
    taskUser: uniqueIndex("task_votes_task_user").on(t.taskId, t.userId),
  }),
);

export const focusSessions = pgTable(
  "focus_sessions",
  {
    id: PRIMARY_ID(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "restrict" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "restrict" }),
    phase: text("phase").notNull().default("WORK"),
    status: text("status").notNull().default("RUNNING"),
    workDurationSeconds: integer("work_duration_seconds").notNull().default(1500),
    breakDurationSeconds: integer("break_duration_seconds").notNull().default(300),
    elapsedPhaseSeconds: integer("elapsed_phase_seconds").notNull().default(0),
    phaseStartedAt: timestamp("phase_started_at", {
      withTimezone: true,
      mode: "date",
    }),
    completedWorkCycles: integer("completed_work_cycles").notNull().default(0),
    revision: integer("revision").notNull().default(1),
    endedAt: timestamp("ended_at", { withTimezone: true, mode: "date" }),
    createdAt: CREATED_AT(),
    updatedAt: UPDATED_AT(),
  },
  (t) => ({
    userIdx: index("focus_sessions_user_idx").on(t.userId),
    oneActivePerUser: uniqueIndex("focus_sessions_one_active_per_user")
      .on(t.userId)
      .where(sql`${t.status} IN ('RUNNING', 'PAUSED')`),
    validPhase: check(
      "focus_sessions_valid_phase",
      sql`${t.phase} IN ('WORK', 'BREAK')`,
    ),
    validStatus: check(
      "focus_sessions_valid_status",
      sql`${t.status} IN ('RUNNING', 'PAUSED', 'COMPLETED', 'CANCELLED')`,
    ),
    validDurations: check(
      "focus_sessions_valid_durations",
      sql`${t.workDurationSeconds} >= 300 AND ${t.workDurationSeconds} <= 7200 AND ${t.breakDurationSeconds} >= 60 AND ${t.breakDurationSeconds} <= 3600 AND ${t.elapsedPhaseSeconds} >= 0`,
    ),
    validRevision: check(
      "focus_sessions_valid_revision",
      sql`${t.revision} >= 1`,
    ),
  }),
);

export const notionImportRuns = pgTable(
  "notion_import_runs",
  {
    id: PRIMARY_ID(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    idempotencyKey: text("idempotency_key").notNull(),
    sourceId: text("source_id").notNull(),
    sourceType: text("source_type").notNull(),
    boardId: uuid("board_id"),
    status: text("status").notNull().default("IN_PROGRESS"),
    summary: jsonb("summary").$type<Record<string, unknown>>(),
    createdAt: CREATED_AT(),
    updatedAt: UPDATED_AT(),
  },
  (t) => ({
    idempotencyIdx: uniqueIndex("notion_import_runs_idempotency_idx").on(
      t.workspaceId,
      t.userId,
      t.idempotencyKey,
    ),
    validStatus: check(
      "notion_import_runs_valid_status",
      sql`${t.status} IN ('IN_PROGRESS', 'COMPLETED', 'FAILED')`,
    ),
  }),
);

export const pluginSecurityAuditLogs = pgTable(
  "plugin_security_audit_logs",
  {
    id: PRIMARY_ID(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    provider: text("provider").notNull(),
    action: text("action").notNull(),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, {
      onDelete: "set null",
    }),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().default({}),
    createdAt: CREATED_AT(),
  },
  (t) => ({
    userCreatedIdx: index("plugin_security_audit_user_created_idx").on(
      t.userId,
      t.createdAt,
    ),
  }),
);
