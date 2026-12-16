CREATE TABLE "message_template" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	"updated_by_type" text,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"private_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'message' NOT NULL,
	"channel" text NOT NULL,
	"category" text DEFAULT 'marketing' NOT NULL,
	"editor" text DEFAULT 'visual' NOT NULL,
	"layout_template_id" uuid,
	"published_version_id" uuid,
	"draft_version_id" uuid,
	"is_system" boolean DEFAULT false NOT NULL,
	"system_key" text,
	"description" text,
	"folder" text,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"usage" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "message_template_key" CHECK ("message_template"."key" ~ '^[a-z0-9][a-z0-9_-]{0,99}$'),
	CONSTRAINT "message_template_name" CHECK (char_length("message_template"."name") BETWEEN 1 AND 120),
	CONSTRAINT "message_template_description" CHECK (char_length("message_template"."description") <= 500),
	CONSTRAINT "message_template_kind_channel" CHECK ("message_template"."kind" = 'message' OR "message_template"."channel" = 'email')
);
--> statement-breakpoint
ALTER TABLE "message_template" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "message_template_version" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	"updated_by_type" text,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"private_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"version_number" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"default_locale" text NOT NULL,
	"contents" jsonb NOT NULL,
	"required_objects" text[] DEFAULT '{}'::text[] NOT NULL,
	"variables_used" text[] DEFAULT '{}'::text[] NOT NULL,
	"compiled" jsonb,
	"lint" jsonb DEFAULT '{"errors":[],"warnings":[]}'::jsonb NOT NULL,
	"change_note" text,
	"published_at" timestamp with time zone,
	"published_by_type" text,
	"published_by_id" uuid,
	CONSTRAINT "message_template_version_change_note" CHECK (char_length("message_template_version"."change_note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "message_template_version" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "message_template" ADD CONSTRAINT "message_template_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_template" ADD CONSTRAINT "message_template_layout_template_id_message_template_id_fk" FOREIGN KEY ("layout_template_id") REFERENCES "public"."message_template"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_template" ADD CONSTRAINT "message_template_published_version_id_message_template_version_id_fk" FOREIGN KEY ("published_version_id") REFERENCES "public"."message_template_version"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_template" ADD CONSTRAINT "message_template_draft_version_id_message_template_version_id_fk" FOREIGN KEY ("draft_version_id") REFERENCES "public"."message_template_version"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_template_version" ADD CONSTRAINT "message_template_version_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_template_version" ADD CONSTRAINT "message_template_version_template_id_message_template_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."message_template"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_message_template_key" ON "message_template" USING btree ("environment_id","key");--> statement-breakpoint
CREATE INDEX "ix_message_template_channel" ON "message_template" USING btree ("environment_id","channel","kind");--> statement-breakpoint
CREATE INDEX "ix_message_template_system" ON "message_template" USING btree ("environment_id","system_key");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_message_template_version_number" ON "message_template_version" USING btree ("template_id","version_number");--> statement-breakpoint
CREATE INDEX "ix_message_template_version_template" ON "message_template_version" USING btree ("environment_id","template_id","status");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "message_template" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "message_template_version" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));