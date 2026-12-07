CREATE TABLE "integration_connection" (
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
	"integration_definition_id" uuid NOT NULL,
	"definition_key" text NOT NULL,
	"definition_version" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"status_reason" text,
	"mode" text NOT NULL,
	"channel_ids" uuid[],
	"app_id" uuid,
	"credentials_ref" text,
	"credentials_hint" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"credentials_updated_at" timestamp with time zone,
	"credentials_expire_at" timestamp with time zone,
	"oauth_access_expires_at" timestamp with time zone,
	"oauth_scopes" text[],
	"external_account_id" text,
	"external_account_name" text,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enabled_capabilities" text[],
	"health_status" text DEFAULT 'unknown' NOT NULL,
	"health_message" text,
	"health_checked_at" timestamp with time zone,
	"health_state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"auth_failure_since" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"last_error_at" timestamp with time zone,
	"last_error" jsonb,
	"inbound_token_hash" "bytea",
	"inbound_secret_ref" text,
	"inbound_registered_at" timestamp with time zone,
	"disabled_at" timestamp with time zone,
	"disabled_reason" text,
	"connected_at" timestamp with time zone,
	"connected_by_type" text,
	"connected_by_id" uuid,
	"alert_muted_until" timestamp with time zone,
	"debug_logging_until" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "integration_connection_name_length" CHECK (char_length("integration_connection"."name") BETWEEN 1 AND 100),
	CONSTRAINT "integration_connection_status_enum" CHECK ("integration_connection"."status" IN ('draft', 'pending_authorization', 'validating', 'active', 'reauthorization_required', 'suspended', 'disabled')),
	CONSTRAINT "integration_connection_mode_enum" CHECK ("integration_connection"."mode" IN ('test', 'live')),
	CONSTRAINT "integration_connection_health_enum" CHECK ("integration_connection"."health_status" IN ('unknown', 'healthy', 'degraded', 'error')),
	CONSTRAINT "integration_connection_status_reason_length" CHECK (char_length("integration_connection"."status_reason") <= 500)
);
--> statement-breakpoint
ALTER TABLE "integration_connection" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "integration_definition" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"vendor" text NOT NULL,
	"category" text NOT NULL,
	"secondary_categories" text[] DEFAULT '{}'::text[] NOT NULL,
	"provider_type" text NOT NULL,
	"environment_id" uuid,
	"app_identifier" text,
	"short_description" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"logo_url" text NOT NULL,
	"website_url" text,
	"docs_url" text,
	"support_url" text,
	"pricing_url" text,
	"regions" text[] DEFAULT '{GLOBAL}'::text[] NOT NULL,
	"supported_countries" text[],
	"supported_currencies" text[],
	"capabilities" text[] NOT NULL,
	"auth_type" text NOT NULL,
	"auth_config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"credentials_schema" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"settings_schema" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"streams" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"mapping_types" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"inbound_webhook" jsonb,
	"health_check" jsonb DEFAULT '{"interval_seconds":900,"method":"health_check"}'::jsonb NOT NULL,
	"rate_limit" jsonb,
	"supports_test_mode" boolean DEFAULT false NOT NULL,
	"test_mode_strategy" text DEFAULT 'none' NOT NULL,
	"allow_multiple_connections" boolean DEFAULT true NOT NULL,
	"is_channel_scoped" boolean DEFAULT false NOT NULL,
	"required_entitlement" text,
	"release_stage" text DEFAULT 'ga' NOT NULL,
	"catalog_priority" text,
	"definition_version" text DEFAULT '1.0.0' NOT NULL,
	"is_listed" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_definition_key_format" CHECK ("integration_definition"."key" ~ '^[a-z][a-z0-9_]{1,63}$'),
	CONSTRAINT "integration_definition_category_enum" CHECK ("integration_definition"."category" IN ('payment', 'shipping', 'tax', 'fiscalization', 'email', 'sms', 'push', 'whatsapp', 'viber', 'erp', 'oms', 'wms', 'accounting', 'invoicing', 'marketplace', 'product_feed', 'analytics', 'data_warehouse', 'session_replay', 'fraud', 'address_validation', 'search', 'cms', 'helpdesk', 'pim', 'dam', 'exchange_rates', 'machine_translation', 'chat')),
	CONSTRAINT "integration_definition_app_identifier" CHECK (("integration_definition"."provider_type" = 'app') = ("integration_definition"."app_identifier" IS NOT NULL)),
	CONSTRAINT "integration_definition_logo_https" CHECK ("integration_definition"."logo_url" LIKE 'https://%')
);
--> statement-breakpoint
CREATE TABLE "integration_log" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"sync_job_id" uuid,
	"kind" text NOT NULL,
	"level" text DEFAULT 'info' NOT NULL,
	"method" text,
	"direction" text NOT NULL,
	"http_method" text,
	"url" text,
	"status_code" smallint,
	"duration_ms" integer,
	"request" jsonb,
	"response" jsonb,
	"error_code" text,
	"error_message" text,
	"provider_error_code" text,
	"retryable" boolean,
	"entity_type" text,
	"entity_id" uuid,
	"external_id" text,
	"correlation_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_log_kind_enum" CHECK ("integration_log"."kind" IN ('api_call', 'inbound_webhook', 'health_check', 'oauth_refresh', 'credential_test', 'record_error', 'conflict', 'info', 'alert')),
	CONSTRAINT "integration_log_level_enum" CHECK ("integration_log"."level" IN ('debug', 'info', 'warn', 'error'))
);
--> statement-breakpoint
ALTER TABLE "integration_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "integration_connection" ADD CONSTRAINT "integration_connection_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_connection" ADD CONSTRAINT "integration_connection_integration_definition_id_integration_definition_id_fk" FOREIGN KEY ("integration_definition_id") REFERENCES "public"."integration_definition"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_definition" ADD CONSTRAINT "integration_definition_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_log" ADD CONSTRAINT "integration_log_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_log" ADD CONSTRAINT "integration_log_connection_id_integration_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."integration_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_integration_connection_name" ON "integration_connection" USING btree ("environment_id","name") WHERE "integration_connection"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_integration_connection_inbound_token" ON "integration_connection" USING btree ("inbound_token_hash");--> statement-breakpoint
CREATE INDEX "ix_integration_connection_definition" ON "integration_connection" USING btree ("environment_id","definition_key") WHERE "integration_connection"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "ix_integration_connection_status" ON "integration_connection" USING btree ("environment_id","status");--> statement-breakpoint
CREATE INDEX "ix_integration_connection_health" ON "integration_connection" USING btree ("environment_id","health_status");--> statement-breakpoint
CREATE INDEX "ix_integration_connection_oauth_expiry" ON "integration_connection" USING btree ("oauth_access_expires_at") WHERE "integration_connection"."status" = 'active';--> statement-breakpoint
CREATE INDEX "ix_integration_connection_credentials_expiry" ON "integration_connection" USING btree ("credentials_expire_at") WHERE "integration_connection"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "ux_integration_definition_key" ON "integration_definition" USING btree ("key") WHERE "integration_definition"."environment_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_integration_definition_env_key" ON "integration_definition" USING btree ("environment_id","key") WHERE "integration_definition"."environment_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_integration_definition_category" ON "integration_definition" USING btree ("category","is_listed");--> statement-breakpoint
CREATE INDEX "ix_integration_definition_regions" ON "integration_definition" USING gin ("regions");--> statement-breakpoint
CREATE INDEX "ix_integration_definition_capabilities" ON "integration_definition" USING gin ("capabilities");--> statement-breakpoint
CREATE INDEX "ix_integration_log_connection" ON "integration_log" USING btree ("environment_id","connection_id","created_at" desc);--> statement-breakpoint
CREATE INDEX "ix_integration_log_job" ON "integration_log" USING btree ("environment_id","sync_job_id");--> statement-breakpoint
CREATE INDEX "ix_integration_log_level" ON "integration_log" USING btree ("environment_id","level","created_at" desc) WHERE "integration_log"."level" IN ('warn', 'error');--> statement-breakpoint
CREATE INDEX "ix_integration_log_entity" ON "integration_log" USING btree ("environment_id","entity_id");--> statement-breakpoint
CREATE INDEX "ix_integration_log_correlation" ON "integration_log" USING btree ("environment_id","correlation_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "integration_connection" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "integration_log" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));