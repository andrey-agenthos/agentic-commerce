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
CREATE UNIQUE INDEX "developer_settings_environment_uq" ON "developer_settings" USING btree ("environment_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "developer_settings" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));