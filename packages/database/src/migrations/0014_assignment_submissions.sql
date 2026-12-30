ALTER TABLE "workspace_members" ADD COLUMN "student_id" text;
--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_student_id_format" CHECK ("student_id" IS NULL OR "student_id" ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$');
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_members_workspace_student_id_unique_idx" ON "workspace_members" USING btree ("workspace_id","student_id") WHERE student_id IS NOT NULL AND deleted_at IS NULL;
--> statement-breakpoint
CREATE TABLE "course_assignments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"title" text NOT NULL,
	"instructions" text NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"due_timezone" text NOT NULL,
	"drive_account_email" text,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "course_assignments_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "course_assignments_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action,
	CONSTRAINT "course_assignments_title_bounds" CHECK (char_length(btrim("title")) BETWEEN 1 AND 160),
	CONSTRAINT "course_assignments_instructions_bounds" CHECK (char_length(btrim("instructions")) BETWEEN 1 AND 5000),
	CONSTRAINT "course_assignments_timezone_bounds" CHECK (char_length(btrim("due_timezone")) BETWEEN 1 AND 64),
	CONSTRAINT "course_assignments_idempotency_key_bounds" CHECK ("idempotency_key" IS NULL OR char_length(btrim("idempotency_key")) BETWEEN 1 AND 128)
);
--> statement-breakpoint
CREATE INDEX "course_assignments_workspace_due_idx" ON "course_assignments" USING btree ("workspace_id","due_at","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "course_assignments_workspace_author_idempotency_idx" ON "course_assignments" USING btree ("workspace_id","author_id","idempotency_key") WHERE "idempotency_key" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE "assignment_submissions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"assignment_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"student_user_id" uuid NOT NULL,
	"drive_file_id" text NOT NULL,
	"drive_url" text NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"replaced_at" timestamp with time zone,
	"file_status" text NOT NULL,
	"file_status_detail" text,
	"drive_file_name" text,
	"drive_mime_type" text,
	"drive_file_size" integer,
	"last_checked_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assignment_submissions_assignment_id_course_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."course_assignments"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "assignment_submissions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "assignment_submissions_student_user_id_users_id_fk" FOREIGN KEY ("student_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "assignment_submissions_file_status_valid" CHECK ("file_status" IN ('READY', 'NEEDS_ACCESS', 'WRONG_FILENAME', 'UNSUPPORTED_FILE'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "assignment_submissions_assignment_student_unique_idx" ON "assignment_submissions" USING btree ("assignment_id","student_user_id");
--> statement-breakpoint
CREATE INDEX "assignment_submissions_workspace_idx" ON "assignment_submissions" USING btree ("workspace_id","assignment_id");
