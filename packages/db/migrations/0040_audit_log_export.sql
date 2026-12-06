CREATE TABLE "audit_log_export" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"requested_by_user_id" uuid NOT NULL,
	"format" text NOT NULL,
	"include_changes" boolean DEFAULT true NOT NULL,
	"filter" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"row_count" integer,
	"storage_key" text,
	"error_code" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	CONSTRAINT "audit_log_export_status_enum" CHECK ("audit_log_export"."status" in ('queued','running','completed','failed')),
	CONSTRAINT "audit_log_export_format_enum" CHECK ("audit_log_export"."format" in ('csv','jsonl'))
);
--> statement-breakpoint
ALTER TABLE "audit_log_export" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_log_export" ADD CONSTRAINT "audit_log_export_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log_export" ADD CONSTRAINT "audit_log_export_requested_by_user_id_user_account_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_audit_export_queue" ON "audit_log_export" USING btree ("created_at") WHERE "audit_log_export"."status" = 'queued';--> statement-breakpoint
CREATE INDEX "ix_audit_export_org" ON "audit_log_export" USING btree ("organization_id","created_at" desc);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "audit_log_export" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));