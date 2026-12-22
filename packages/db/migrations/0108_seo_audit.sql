CREATE TABLE "seo_audit_issue" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"code" text NOT NULL,
	"severity" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"entity_label" text NOT NULL,
	"channel_id" uuid,
	"locale" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"details_hash" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"ignored_reason" text,
	"ignored_by_type" text,
	"ignored_by_id" uuid,
	"first_seen_run_id" uuid NOT NULL,
	"last_seen_run_id" uuid NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "seo_audit_issue_label" CHECK (char_length("seo_audit_issue"."entity_label") <= 255),
	CONSTRAINT "seo_audit_issue_reason" CHECK ("seo_audit_issue"."ignored_reason" IS NULL OR char_length("seo_audit_issue"."ignored_reason") <= 500)
);
--> statement-breakpoint
ALTER TABLE "seo_audit_issue" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "seo_audit_run" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"trigger" text NOT NULL,
	"scope" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"progress" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	"error_message" text
);
--> statement-breakpoint
ALTER TABLE "seo_audit_run" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "seo_audit_issue" ADD CONSTRAINT "seo_audit_issue_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo_audit_issue" ADD CONSTRAINT "seo_audit_issue_first_seen_run_id_seo_audit_run_id_fk" FOREIGN KEY ("first_seen_run_id") REFERENCES "public"."seo_audit_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo_audit_issue" ADD CONSTRAINT "seo_audit_issue_last_seen_run_id_seo_audit_run_id_fk" FOREIGN KEY ("last_seen_run_id") REFERENCES "public"."seo_audit_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo_audit_run" ADD CONSTRAINT "seo_audit_run_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_seo_audit_issue_fingerprint" ON "seo_audit_issue" USING btree ("environment_id","fingerprint");--> statement-breakpoint
CREATE INDEX "ix_seo_audit_issue_status" ON "seo_audit_issue" USING btree ("environment_id","status","severity","code");--> statement-breakpoint
CREATE INDEX "ix_seo_audit_issue_entity" ON "seo_audit_issue" USING btree ("environment_id","entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "ix_seo_audit_run_created" ON "seo_audit_run" USING btree ("environment_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "seo_audit_issue" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "seo_audit_run" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));