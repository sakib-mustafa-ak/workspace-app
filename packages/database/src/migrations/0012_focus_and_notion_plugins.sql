ALTER TABLE "account_plugins" ADD COLUMN "settings" jsonb;
--> statement-breakpoint
CREATE TABLE "focus_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"phase" text DEFAULT 'WORK' NOT NULL,
	"status" text DEFAULT 'RUNNING' NOT NULL,
	"work_duration_seconds" integer DEFAULT 1500 NOT NULL,
	"break_duration_seconds" integer DEFAULT 300 NOT NULL,
	"elapsed_phase_seconds" integer DEFAULT 0 NOT NULL,
	"phase_started_at" timestamp with time zone,
	"completed_work_cycles" integer DEFAULT 0 NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "focus_sessions_valid_phase" CHECK ("focus_sessions"."phase" IN ('WORK', 'BREAK')),
	CONSTRAINT "focus_sessions_valid_status" CHECK ("focus_sessions"."status" IN ('RUNNING', 'PAUSED', 'COMPLETED', 'CANCELLED')),
	CONSTRAINT "focus_sessions_valid_durations" CHECK ("focus_sessions"."work_duration_seconds" >= 300 AND "focus_sessions"."work_duration_seconds" <= 7200 AND "focus_sessions"."break_duration_seconds" >= 60 AND "focus_sessions"."break_duration_seconds" <= 3600 AND "focus_sessions"."elapsed_phase_seconds" >= 0),
	CONSTRAINT "focus_sessions_valid_revision" CHECK ("focus_sessions"."revision" >= 1)
);
--> statement-breakpoint
CREATE TABLE "notion_import_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"source_id" text NOT NULL,
	"source_type" text NOT NULL,
	"board_id" uuid,
	"status" text DEFAULT 'IN_PROGRESS' NOT NULL,
	"summary" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notion_import_runs_valid_status" CHECK ("notion_import_runs"."status" IN ('IN_PROGRESS', 'COMPLETED', 'FAILED'))
);
--> statement-breakpoint
CREATE TABLE "plugin_security_audit_logs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"action" text NOT NULL,
	"workspace_id" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "focus_sessions" ADD CONSTRAINT "focus_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "focus_sessions" ADD CONSTRAINT "focus_sessions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "focus_sessions" ADD CONSTRAINT "focus_sessions_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notion_import_runs" ADD CONSTRAINT "notion_import_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notion_import_runs" ADD CONSTRAINT "notion_import_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_security_audit_logs" ADD CONSTRAINT "plugin_security_audit_logs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_security_audit_logs" ADD CONSTRAINT "plugin_security_audit_logs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "focus_sessions_user_idx" ON "focus_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "focus_sessions_one_active_per_user" ON "focus_sessions" USING btree ("user_id") WHERE "focus_sessions"."status" IN ('RUNNING', 'PAUSED');--> statement-breakpoint
CREATE UNIQUE INDEX "notion_import_runs_idempotency_idx" ON "notion_import_runs" USING btree ("workspace_id","user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "plugin_security_audit_user_created_idx" ON "plugin_security_audit_logs" USING btree ("user_id","created_at");
