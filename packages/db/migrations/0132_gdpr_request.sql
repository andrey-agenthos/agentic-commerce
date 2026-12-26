CREATE TABLE "gdpr_request" (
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
	"type" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"source" text NOT NULL,
	"customer_id" uuid,
	"subject_email" "citext",
	"subject_email_hash" text,
	"legal_basis_note" text,
	"scheduled_for" timestamp with time zone,
	"options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"sections" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"export_asset_id" uuid,
	"export_expires_at" timestamp with time zone,
	"download_count" integer DEFAULT 0 NOT NULL,
	"failure_reason" text,
	"rejection_reason" text,
	CONSTRAINT "gdpr_request_type_valid" CHECK ("gdpr_request"."type" IN ('export','erasure')),
	CONSTRAINT "gdpr_request_status_valid" CHECK ("gdpr_request"."status" IN ('pending','scheduled','processing','completed','failed','cancelled','rejected')),
	CONSTRAINT "gdpr_request_source_valid" CHECK ("gdpr_request"."source" IN ('customer','staff','api')),
	CONSTRAINT "gdpr_request_note_length" CHECK (char_length("gdpr_request"."legal_basis_note") <= 2000),
	CONSTRAINT "gdpr_request_rejection_length" CHECK (char_length("gdpr_request"."rejection_reason") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "gdpr_request" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_account_settings" ADD COLUMN "gdpr_export_link_ttl_days" smallint DEFAULT 7 NOT NULL;--> statement-breakpoint
ALTER TABLE "gdpr_request" ADD CONSTRAINT "gdpr_request_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gdpr_request" ADD CONSTRAINT "gdpr_request_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gdpr_request" ADD CONSTRAINT "gdpr_request_export_asset_id_asset_id_fk" FOREIGN KEY ("export_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_gdpr_open_customer" ON "gdpr_request" USING btree ("environment_id","type","customer_id") WHERE "gdpr_request"."status" IN ('pending','scheduled','processing');--> statement-breakpoint
CREATE UNIQUE INDEX "uq_gdpr_open_email" ON "gdpr_request" USING btree ("environment_id","type","subject_email") WHERE "gdpr_request"."status" IN ('pending','scheduled','processing') AND "gdpr_request"."customer_id" IS NULL;--> statement-breakpoint
CREATE INDEX "ix_gdpr_status" ON "gdpr_request" USING btree ("environment_id","status","scheduled_for");--> statement-breakpoint
CREATE INDEX "ix_gdpr_customer" ON "gdpr_request" USING btree ("environment_id","customer_id");--> statement-breakpoint
ALTER TABLE "customer_account_settings" ADD CONSTRAINT "cas_gdpr_export_ttl" CHECK ("customer_account_settings"."gdpr_export_link_ttl_days" BETWEEN 1 AND 7);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "gdpr_request" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
-- Customers deleted before F14.10 get the erasure request their deletion announced.
INSERT INTO "gdpr_request" ("id", "environment_id", "type", "status", "source", "customer_id", "subject_email", "scheduled_for")
SELECT gen_random_uuid(), c."environment_id", 'erasure', 'scheduled',
  CASE c."updated_by_type" WHEN 'customer' THEN 'customer' WHEN 'user' THEN 'staff' ELSE 'api' END,
  c."id", c."email", COALESCE(c."erasure_scheduled_for", now())
FROM "customer" c WHERE c."status" = 'deleted';
