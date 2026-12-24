CREATE TABLE "relation_rule" (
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
	"description" text,
	"template_key" text DEFAULT 'custom' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"relation_type" text NOT NULL,
	"source_selector" jsonb NOT NULL,
	"target_selector" jsonb NOT NULL,
	"match_conditions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"match_mode" text DEFAULT 'all_required' NOT NULL,
	"min_match_score" numeric(5, 4) DEFAULT '0' NOT NULL,
	"ranking" jsonb DEFAULT '{"order_by":[{"key":"match_score","dir":"desc"}]}'::jsonb NOT NULL,
	"max_targets_per_source" smallint DEFAULT 12 NOT NULL,
	"max_targets_per_category" smallint,
	"target_variant_strategy" text DEFAULT 'product_only' NOT NULL,
	"variant_match_attributes" text[] DEFAULT '{}'::text[] NOT NULL,
	"apply_per_source_variant" boolean DEFAULT false NOT NULL,
	"bidirectional" boolean DEFAULT false NOT NULL,
	"output_status" text DEFAULT 'active' NOT NULL,
	"channel_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"reason_code" text,
	"last_run_id" uuid,
	"last_materialized_at" timestamp with time zone,
	"edge_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "relation_rule_name" CHECK (char_length("relation_rule"."name") between 1 and 200),
	CONSTRAINT "relation_rule_description" CHECK (char_length("relation_rule"."description") <= 2000),
	CONSTRAINT "relation_rule_template" CHECK ("relation_rule"."template_key" in ('category_map', 'attribute_match', 'compatibility_table', 'same_collection_look', 'product_upgrade', 'variant_upgrade', 'add_on_by_price_band', 'custom')),
	CONSTRAINT "relation_rule_status" CHECK ("relation_rule"."status" in ('draft', 'active', 'paused')),
	CONSTRAINT "relation_rule_priority" CHECK ("relation_rule"."priority" between 0 and 1000),
	CONSTRAINT "relation_rule_type" CHECK ("relation_rule"."relation_type" in ('complementary', 'accessory', 'add_on', 'spare_part', 'cross_sell', 'upsell', 'alternative', 'replacement', 'frequently_bought_together') and "relation_rule"."relation_type" <> 'frequently_bought_together'),
	CONSTRAINT "relation_rule_match_mode" CHECK ("relation_rule"."match_mode" in ('all_required', 'weighted')),
	CONSTRAINT "relation_rule_min_score" CHECK ("relation_rule"."min_match_score" between 0 and 1),
	CONSTRAINT "relation_rule_max_targets" CHECK ("relation_rule"."max_targets_per_source" between 1 and 50),
	CONSTRAINT "relation_rule_max_per_category" CHECK ("relation_rule"."max_targets_per_category" is null or "relation_rule"."max_targets_per_category" between 1 and 50),
	CONSTRAINT "relation_rule_variant_strategy" CHECK ("relation_rule"."target_variant_strategy" in ('product_only', 'matching_attributes', 'cheapest_available', 'default_variant')),
	CONSTRAINT "relation_rule_variant_attributes" CHECK (coalesce(array_length("relation_rule"."variant_match_attributes", 1), 0) <= 5),
	CONSTRAINT "relation_rule_output_status" CHECK ("relation_rule"."output_status" in ('active', 'suggested')),
	CONSTRAINT "relation_rule_reason_code" CHECK ("relation_rule"."reason_code" is null or "relation_rule"."reason_code" in ('completes_the_look', 'color_match', 'same_collection', 'same_brand', 'size_compatible', 'compatible_with', 'frequently_bought_together', 'customers_also_viewed', 'upgrade', 'premium_version', 'newer_model', 'refill', 'protection', 'service', 'similar_style', 'merchant_pick', 'ai_suggested')),
	CONSTRAINT "relation_rule_edge_count" CHECK ("relation_rule"."edge_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "relation_rule" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relation_rule_run" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"job_type" text NOT NULL,
	"rule_id" uuid,
	"trigger" text NOT NULL,
	"scope" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"progress" numeric(5, 2) DEFAULT '0' NOT NULL,
	"stats" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cost" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	CONSTRAINT "relation_rule_run_job_type" CHECK ("relation_rule_run"."job_type" in ('rule_materialization', 'copurchase_mining', 'coview_mining', 'embedding_refresh', 'ai_complement_suggestion', 'ai_category_map', 'score_refresh', 'relation_pruning', 'bundle_price_sync')),
	CONSTRAINT "relation_rule_run_trigger" CHECK ("relation_rule_run"."trigger" in ('manual', 'schedule', 'rule_change', 'product_change', 'settings_change', 'api')),
	CONSTRAINT "relation_rule_run_status" CHECK ("relation_rule_run"."status" in ('queued', 'running', 'completed', 'failed', 'cancelled')),
	CONSTRAINT "relation_rule_run_progress" CHECK ("relation_rule_run"."progress" between 0 and 100)
);
--> statement-breakpoint
ALTER TABLE "relation_rule_run" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "relation_rule" ADD CONSTRAINT "relation_rule_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relation_rule" ADD CONSTRAINT "relation_rule_last_run_id_relation_rule_run_id_fk" FOREIGN KEY ("last_run_id") REFERENCES "public"."relation_rule_run"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relation_rule_run" ADD CONSTRAINT "relation_rule_run_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relation_rule_run" ADD CONSTRAINT "relation_rule_run_rule_id_relation_rule_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."relation_rule"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "relation_rule_status_idx" ON "relation_rule" USING btree ("environment_id","status","priority" DESC);--> statement-breakpoint
CREATE INDEX "relation_rule_type_idx" ON "relation_rule" USING btree ("environment_id","relation_type");--> statement-breakpoint
CREATE INDEX "relation_rule_run_type_idx" ON "relation_rule_run" USING btree ("environment_id","job_type","created_at" DESC);--> statement-breakpoint
CREATE INDEX "relation_rule_run_rule_idx" ON "relation_rule_run" USING btree ("environment_id","rule_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "relation_rule_run_queue_idx" ON "relation_rule_run" USING btree ("environment_id","created_at") WHERE status in ('queued', 'running');--> statement-breakpoint
ALTER TABLE "product_relation" ADD CONSTRAINT "product_relation_rule_id_relation_rule_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."relation_rule"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_relation" ADD CONSTRAINT "product_relation_job_run_id_relation_rule_run_id_fk" FOREIGN KEY ("job_run_id") REFERENCES "public"."relation_rule_run"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "relation_rule" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "relation_rule_run" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));