CREATE TABLE "upload_session" (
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
	"flow" text NOT NULL,
	"status" text DEFAULT 'created' NOT NULL,
	"asset_id" uuid,
	"replace_asset_id" uuid,
	"parent_session_id" uuid,
	"intended_kind" text,
	"filename" text,
	"declared_mime_type" text,
	"declared_bytes" bigint,
	"declared_checksum_sha256" char(64),
	"received_bytes" bigint DEFAULT 0 NOT NULL,
	"part_size_bytes" integer,
	"part_count" integer,
	"parts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"storage_upload_id" text,
	"staging_key" text,
	"source_url" text,
	"source_headers" jsonb,
	"target_folder_id" uuid,
	"visibility" text,
	"asset_defaults" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"zip_options" jsonb,
	"zip_stats" jsonb,
	"app_action" jsonb,
	"dedupe_result" jsonb,
	"client" jsonb,
	"error_code" text,
	"error_message" text,
	"expires_at" timestamp with time zone DEFAULT now() + interval '24 hours' NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "upload_session_flow_enum" CHECK ("upload_session"."flow" IN ('direct', 'multipart', 'url_import', 'zip_import', 'api_inline', 'app_result', 'storefront')),
	CONSTRAINT "upload_session_status_enum" CHECK ("upload_session"."status" IN ('created', 'uploading', 'uploaded', 'verifying', 'completed', 'failed', 'expired', 'canceled', 'awaiting_app')),
	CONSTRAINT "upload_session_filename_length" CHECK (char_length("upload_session"."filename") <= 255),
	CONSTRAINT "upload_session_declared_bytes" CHECK ("upload_session"."declared_bytes" > 0),
	CONSTRAINT "upload_session_part_count" CHECK ("upload_session"."part_count" between 1 and 10000),
	CONSTRAINT "upload_session_source_url_length" CHECK (char_length("upload_session"."source_url") <= 2048)
);
--> statement-breakpoint
ALTER TABLE "upload_session" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "upload_session" ADD CONSTRAINT "upload_session_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_session" ADD CONSTRAINT "upload_session_asset_id_asset_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_session" ADD CONSTRAINT "upload_session_replace_asset_id_asset_id_fk" FOREIGN KEY ("replace_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_session" ADD CONSTRAINT "upload_session_parent_session_id_upload_session_id_fk" FOREIGN KEY ("parent_session_id") REFERENCES "public"."upload_session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_session" ADD CONSTRAINT "upload_session_target_folder_id_asset_folder_id_fk" FOREIGN KEY ("target_folder_id") REFERENCES "public"."asset_folder"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "upload_session_env_status_expiry_idx" ON "upload_session" USING btree ("environment_id","status","expires_at");--> statement-breakpoint
CREATE INDEX "upload_session_env_parent_idx" ON "upload_session" USING btree ("environment_id","parent_session_id");--> statement-breakpoint
CREATE INDEX "upload_session_env_creator_idx" ON "upload_session" USING btree ("environment_id","created_by_id","created_at");--> statement-breakpoint
CREATE INDEX "upload_session_env_checksum_idx" ON "upload_session" USING btree ("environment_id","declared_checksum_sha256");--> statement-breakpoint
ALTER TABLE "asset_version" ADD CONSTRAINT "asset_version_upload_session_id_upload_session_id_fk" FOREIGN KEY ("upload_session_id") REFERENCES "public"."upload_session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "upload_session" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));