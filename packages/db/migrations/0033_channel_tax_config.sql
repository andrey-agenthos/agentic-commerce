CREATE TABLE "channel_tax_config" (
	"channel_id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"charge_taxes" boolean DEFAULT true NOT NULL,
	"prices_entered_with_tax" boolean NOT NULL,
	"display_gross_prices" boolean NOT NULL,
	"gross_price_basis" text DEFAULT 'stable_gross' NOT NULL,
	"zero_rated_gross_handling" text DEFAULT 'remove_reference_tax' NOT NULL,
	"strategy" text DEFAULT 'flat_rates' NOT NULL,
	"tax_app_id" uuid,
	"tax_integration_connection_id" uuid,
	"tax_app_failure_policy" text,
	"shipping_tax_mode" text,
	"reverse_charge_enabled" boolean,
	"country_exceptions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	"updated_by_type" text,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"private_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "channel_tax_config_strategy_enum" CHECK ("channel_tax_config"."strategy" IN ('flat_rates', 'tax_app')),
	CONSTRAINT "channel_tax_config_gross_basis_enum" CHECK ("channel_tax_config"."gross_price_basis" IN ('stable_gross', 'stable_net')),
	CONSTRAINT "channel_tax_config_zero_rated_enum" CHECK ("channel_tax_config"."zero_rated_gross_handling" IN ('remove_reference_tax', 'keep_gross')),
	CONSTRAINT "channel_tax_config_failure_policy_enum" CHECK ("channel_tax_config"."tax_app_failure_policy" is null or "channel_tax_config"."tax_app_failure_policy" in ('block', 'fallback_flat_rates')),
	CONSTRAINT "channel_tax_config_shipping_mode_enum" CHECK ("channel_tax_config"."shipping_tax_mode" is null or "channel_tax_config"."shipping_tax_mode" in ('tax_class', 'weighted_by_lines')),
	CONSTRAINT "channel_tax_config_one_provider" CHECK ("channel_tax_config"."tax_app_id" is null or "channel_tax_config"."tax_integration_connection_id" is null),
	CONSTRAINT "channel_tax_config_exceptions_array" CHECK (jsonb_typeof("channel_tax_config"."country_exceptions") = 'array')
);
--> statement-breakpoint
ALTER TABLE "channel_tax_config" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "channel_tax_config" ADD CONSTRAINT "channel_tax_config_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_tax_config" ADD CONSTRAINT "channel_tax_config_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_ctc_env" ON "channel_tax_config" USING btree ("environment_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "channel_tax_config" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));