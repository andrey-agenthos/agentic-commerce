CREATE TABLE "api_key" (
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
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"store_id" uuid,
	"environment_id" uuid,
	"kind" text NOT NULL,
	"mode" text,
	"name" text NOT NULL,
	"description" text,
	"token_prefix" text NOT NULL,
	"token_hint" text NOT NULL,
	"secret_hash" "bytea",
	"hash_key_id" text,
	"publishable_token" text,
	"permissions" text[],
	"channel_ids" uuid[],
	"default_channel_id" uuid,
	"allowed_origins" text[],
	"ip_allowlist" "cidr"[],
	"environment_ids" uuid[],
	"env_permissions" text[],
	"api_version" text,
	"status" text DEFAULT 'active' NOT NULL,
	"expires_at" timestamp with time zone,
	"rotated_from_id" uuid,
	"rotated_to_id" uuid,
	"overlap_ends_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"last_used_ip" "inet",
	"last_used_user_agent" text,
	"expiry_notified_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by_type" text,
	"revoked_by_id" uuid,
	"revoke_reason" text,
	CONSTRAINT "api_key_kind_environment" CHECK (("api_key"."kind" = 'org_secret') = ("api_key"."environment_id" IS NULL)),
	CONSTRAINT "api_key_secret_or_publishable" CHECK (("api_key"."kind" = 'publishable') = ("api_key"."publishable_token" IS NOT NULL) AND ("api_key"."kind" = 'publishable') = ("api_key"."secret_hash" IS NULL)),
	CONSTRAINT "api_key_name_length" CHECK (char_length("api_key"."name") BETWEEN 1 AND 100),
	CONSTRAINT "api_key_description_length" CHECK (char_length("api_key"."description") <= 500),
	CONSTRAINT "api_key_ip_allowlist_size" CHECK (cardinality("api_key"."ip_allowlist") <= 50),
	CONSTRAINT "api_key_allowed_origins_size" CHECK (cardinality("api_key"."allowed_origins") <= 50)
);
--> statement-breakpoint
ALTER TABLE "api_key" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "api_key_secret_hash_uq" ON "api_key" USING btree ("secret_hash") WHERE "api_key"."secret_hash" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "api_key_publishable_token_uq" ON "api_key" USING btree ("publishable_token") WHERE "api_key"."publishable_token" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "api_key_name_uq" ON "api_key" USING btree ("organization_id",coalesce("environment_id", '00000000-0000-0000-0000-000000000000'::uuid),"name") WHERE "api_key"."status" <> 'revoked';--> statement-breakpoint
CREATE INDEX "api_key_org_env_status_idx" ON "api_key" USING btree ("organization_id","environment_id","status");--> statement-breakpoint
CREATE INDEX "api_key_env_kind_status_idx" ON "api_key" USING btree ("environment_id","kind","status");--> statement-breakpoint
CREATE INDEX "api_key_expiry_scan_idx" ON "api_key" USING btree ("expires_at") WHERE "api_key"."status" IN ('active', 'rolling_expiry');--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "api_key" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));