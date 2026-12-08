CREATE TABLE "developer_settings" (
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
	"default_api_version" text,
	"storefront_traffic_enabled" boolean DEFAULT true NOT NULL,
	"admin_allowed_origins" text[] DEFAULT '{}'::text[] NOT NULL,
	"api_ip_allowlist" text[],
	"request_log_sample_rate" numeric(5, 4) DEFAULT '0.0100' NOT NULL,
	"request_log_debug_until" timestamp with time zone,
	"mcp_enabled" boolean DEFAULT true NOT NULL,
	"mcp_default_toolsets" text[] DEFAULT '{essentials}'::text[] NOT NULL,
	"mcp_confirmation_policy" text DEFAULT 'destructive_and_bulk' NOT NULL,
	"mcp_allow_key_auth" boolean DEFAULT true NOT NULL,
	"mcp_calls_per_minute" integer,
	"app_install_allowed_domains" text[],
	"webhook_allow_http" boolean DEFAULT false NOT NULL,
	"storefront_cache_enabled" boolean DEFAULT true NOT NULL,
	"storefront_cache_ttl_seconds" integer DEFAULT 300 NOT NULL,
	"storefront_cache_swr_seconds" integer DEFAULT 60 NOT NULL,
	"developer_contact_emails" text[] DEFAULT '{}'::text[] NOT NULL
);
--> statement-breakpoint
ALTER TABLE "developer_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "api_request_log" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"environment_id" uuid,
	"surface" text NOT NULL,
	"operation" text,
	"http_method" text NOT NULL,
	"path" text NOT NULL,
	"api_version" text,
	"status_code" smallint NOT NULL,
	"error_code" text,
	"duration_ms" integer NOT NULL,
	"query_cost" integer,
	"rate_limited" boolean DEFAULT false NOT NULL,
	"credential_type" text NOT NULL,
	"credential_id" uuid,
	"user_account_id" uuid,
	"app_id" uuid,
	"mcp_session_id" uuid,
	"channel_id" uuid,
	"client_request_id" text,
	"idempotency_key" text,
	"ip" "inet",
	"user_agent" text,
	"origin" text,
	"request_body" jsonb,
	"response_body" jsonb,
	"sampled_reason" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "api_request_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "developer_settings_environment_uq" ON "developer_settings" USING btree ("environment_id");--> statement-breakpoint
CREATE INDEX "api_request_log_env_started_idx" ON "api_request_log" USING btree ("environment_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "api_request_log_status_idx" ON "api_request_log" USING btree ("environment_id","status_code","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "api_request_log_credential_idx" ON "api_request_log" USING btree ("environment_id","credential_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "api_request_log_operation_idx" ON "api_request_log" USING btree ("environment_id","operation","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "api_request_log_client_request_idx" ON "api_request_log" USING btree ("client_request_id");--> statement-breakpoint
CREATE INDEX "api_request_log_org_started_idx" ON "api_request_log" USING btree ("organization_id","started_at");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "developer_settings" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "api_request_log" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));