ALTER TABLE "workspaces" ADD COLUMN "classwork_enabled" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE TABLE "classwork_posts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"topic" text NOT NULL,
	"instructions" text NOT NULL,
	"resource_url" text,
	"idempotency_key" text,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "classwork_posts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "classwork_posts_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action,
	CONSTRAINT "classwork_posts_topic_bounds" CHECK (char_length(btrim("topic")) BETWEEN 1 AND 160),
	CONSTRAINT "classwork_posts_instructions_bounds" CHECK (char_length(btrim("instructions")) BETWEEN 1 AND 5000),
	CONSTRAINT "classwork_posts_resource_url_http" CHECK ("resource_url" IS NULL OR (char_length("resource_url") <= 2048 AND "resource_url" ~* '^https?://')),
	CONSTRAINT "classwork_posts_idempotency_key_bounds" CHECK ("idempotency_key" IS NULL OR char_length(btrim("idempotency_key")) BETWEEN 1 AND 128)
);
--> statement-breakpoint
CREATE INDEX "classwork_posts_workspace_published_idx" ON "classwork_posts" USING btree ("workspace_id","published_at","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "classwork_posts_workspace_author_idempotency_idx" ON "classwork_posts" USING btree ("workspace_id","author_id","idempotency_key") WHERE "idempotency_key" IS NOT NULL;
