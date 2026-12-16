CREATE TABLE "channel_price_lock" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"locked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_by_type" text,
	"locked_by_id" uuid,
	CONSTRAINT "channel_price_lock_environment_id_channel_id_variant_id_pk" PRIMARY KEY("environment_id","channel_id","variant_id"),
	CONSTRAINT "channel_price_lock_reason_enum" CHECK ("channel_price_lock"."reason" IN ('manual_edit', 'explicit', 'import')),
	CONSTRAINT "channel_price_lock_note_length" CHECK (char_length("channel_price_lock"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "channel_price_lock" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "channel_price_rule" (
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
	"name" text NOT NULL,
	"source_channel_id" uuid NOT NULL,
	"target_channel_id" uuid NOT NULL,
	"rate_source" text DEFAULT 'exchange_rate' NOT NULL,
	"fixed_rate" numeric(20, 10),
	"rate_adjust_percent" numeric(7, 4) DEFAULT '0' NOT NULL,
	"markup_percent" numeric(7, 4) DEFAULT '0' NOT NULL,
	"rounding" text DEFAULT 'up_to_99' NOT NULL,
	"custom_ending" numeric(6, 4),
	"rounding_min_price" numeric(19, 4) DEFAULT '0' NOT NULL,
	"apply_to_compare_at" boolean DEFAULT true NOT NULL,
	"convert_cost" boolean DEFAULT true NOT NULL,
	"min_margin_percent" numeric(7, 4),
	"margin_policy" text DEFAULT 'raise_to_min_margin' NOT NULL,
	"scope" jsonb DEFAULT '{"all":true}'::jsonb NOT NULL,
	"create_missing_listings" boolean DEFAULT false NOT NULL,
	"publish_created_listings" boolean DEFAULT false NOT NULL,
	"mode" text DEFAULT 'auto_sync' NOT NULL,
	"sync_on" text[] DEFAULT '{source_price_changed,exchange_rate_updated}'::text[] NOT NULL,
	"lock_on_manual_edit" boolean DEFAULT true NOT NULL,
	"max_rate_change_guard_percent" numeric(7, 4) DEFAULT '10' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"paused_reason" text,
	"last_run_id" uuid,
	"last_run_at" timestamp with time zone,
	"last_rate" numeric(20, 10),
	"failed_runs" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "channel_price_rule_rate_source_enum" CHECK ("channel_price_rule"."rate_source" IN ('fixed', 'exchange_rate')),
	CONSTRAINT "channel_price_rule_rounding_enum" CHECK ("channel_price_rule"."rounding" IN ('none', 'nearest_minor', 'nearest_unit', 'up_to_99', 'up_to_95', 'up_to_90', 'up_to_00', 'nearest_5', 'nearest_10', 'custom_ending')),
	CONSTRAINT "channel_price_rule_margin_policy_enum" CHECK ("channel_price_rule"."margin_policy" IN ('raise_to_min_margin', 'skip', 'apply_and_flag')),
	CONSTRAINT "channel_price_rule_mode_enum" CHECK ("channel_price_rule"."mode" IN ('auto_sync', 'one_time')),
	CONSTRAINT "channel_price_rule_status_enum" CHECK ("channel_price_rule"."status" IN ('draft', 'active', 'paused')),
	CONSTRAINT "channel_price_rule_name_length" CHECK (char_length("channel_price_rule"."name") between 1 and 100),
	CONSTRAINT "channel_price_rule_channels" CHECK ("channel_price_rule"."source_channel_id" <> "channel_price_rule"."target_channel_id"),
	CONSTRAINT "channel_price_rule_fixed_rate" CHECK (("channel_price_rule"."rate_source" <> 'fixed' or "channel_price_rule"."fixed_rate" is not null) and ("channel_price_rule"."fixed_rate" is null or "channel_price_rule"."fixed_rate" > 0)),
	CONSTRAINT "channel_price_rule_custom_ending" CHECK (("channel_price_rule"."rounding" = 'custom_ending') = ("channel_price_rule"."custom_ending" is not null)
        and ("channel_price_rule"."custom_ending" is null or ("channel_price_rule"."custom_ending" >= 0 and "channel_price_rule"."custom_ending" < 100))),
	CONSTRAINT "channel_price_rule_ranges" CHECK ("channel_price_rule"."rate_adjust_percent" between -50 and 50
        and "channel_price_rule"."markup_percent" between -90 and 1000
        and ("channel_price_rule"."min_margin_percent" is null or "channel_price_rule"."min_margin_percent" between 0 and 99)
        and "channel_price_rule"."max_rate_change_guard_percent" between 0 and 100
        and "channel_price_rule"."rounding_min_price" >= 0),
	CONSTRAINT "channel_price_rule_sync_on" CHECK ("channel_price_rule"."sync_on" <@ array['source_price_changed', 'exchange_rate_updated', 'daily']::text[]),
	CONSTRAINT "channel_price_rule_scope_object" CHECK (jsonb_typeof("channel_price_rule"."scope") = 'object')
);
--> statement-breakpoint
ALTER TABLE "channel_price_rule" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "channel_price_rule_run" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"channel_price_rule_id" uuid NOT NULL,
	"trigger" text NOT NULL,
	"dry_run" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"rate_used" numeric(20, 10),
	"rate_effective_from" timestamp with time zone,
	"variant_ids" uuid[],
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"diff_asset_id" uuid,
	"diff_csv" text,
	"bulk_operation_id" uuid,
	"errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	CONSTRAINT "channel_price_rule_run_trigger_enum" CHECK ("channel_price_rule_run"."trigger" IN ('manual', 'source_price_changed', 'exchange_rate_updated', 'daily', 'rule_activated', 'channel_create')),
	CONSTRAINT "channel_price_rule_run_status_enum" CHECK ("channel_price_rule_run"."status" IN ('queued', 'running', 'completed', 'completed_with_warnings', 'failed', 'cancelled')),
	CONSTRAINT "channel_price_rule_run_variant_limit" CHECK ("channel_price_rule_run"."variant_ids" is null or cardinality("channel_price_rule_run"."variant_ids") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "channel_price_rule_run" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "channel_price_rule_signal" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"kind" text NOT NULL,
	"channel_id" uuid,
	"variant_id" uuid,
	"cause" text,
	"base_currency" text,
	"quote_currency" text,
	"anomaly" boolean DEFAULT false NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_price_rule_signal_kind_enum" CHECK ("channel_price_rule_signal"."kind" IN ('price_changed', 'rate_updated'))
);
--> statement-breakpoint
ALTER TABLE "channel_price_rule_signal" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "channel_price_lock" ADD CONSTRAINT "channel_price_lock_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_price_lock" ADD CONSTRAINT "channel_price_lock_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_price_lock" ADD CONSTRAINT "channel_price_lock_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_price_rule" ADD CONSTRAINT "channel_price_rule_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_price_rule" ADD CONSTRAINT "channel_price_rule_source_channel_id_channel_id_fk" FOREIGN KEY ("source_channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_price_rule" ADD CONSTRAINT "channel_price_rule_target_channel_id_channel_id_fk" FOREIGN KEY ("target_channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_price_rule_run" ADD CONSTRAINT "channel_price_rule_run_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_price_rule_run" ADD CONSTRAINT "channel_price_rule_run_channel_price_rule_id_channel_price_rule_id_fk" FOREIGN KEY ("channel_price_rule_id") REFERENCES "public"."channel_price_rule"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_price_rule_run" ADD CONSTRAINT "channel_price_rule_run_diff_asset_id_asset_id_fk" FOREIGN KEY ("diff_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_price_rule_signal" ADD CONSTRAINT "channel_price_rule_signal_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_cpr_target" ON "channel_price_rule" USING btree ("environment_id","target_channel_id") WHERE "channel_price_rule"."status" <> 'draft';--> statement-breakpoint
CREATE INDEX "ix_cpr_source" ON "channel_price_rule" USING btree ("environment_id","source_channel_id","status");--> statement-breakpoint
CREATE INDEX "ix_cprr_rule" ON "channel_price_rule_run" USING btree ("environment_id","channel_price_rule_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ix_cprs_requested" ON "channel_price_rule_signal" USING btree ("environment_id","requested_at");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "channel_price_lock" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "channel_price_rule" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "channel_price_rule_run" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "channel_price_rule_signal" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));