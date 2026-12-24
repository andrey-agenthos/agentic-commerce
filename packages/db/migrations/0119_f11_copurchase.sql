CREATE TABLE "copurchase_order" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"channel_id" uuid,
	"customer_key" text,
	"placed_at" timestamp with time zone NOT NULL,
	"is_void" boolean DEFAULT false NOT NULL,
	"lines" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"corrections" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"order_version" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "copurchase_order_pk" PRIMARY KEY("environment_id","order_id")
);
--> statement-breakpoint
ALTER TABLE "copurchase_order" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "copurchase_stat" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"signal" text NOT NULL,
	"level" text DEFAULT 'product' NOT NULL,
	"antecedent_id" uuid NOT NULL,
	"consequent_id" uuid NOT NULL,
	"window_days" smallint NOT NULL,
	"channel_id" uuid,
	"pair_count" numeric(14, 4) NOT NULL,
	"pair_count_raw" integer NOT NULL,
	"antecedent_count" numeric(14, 4) NOT NULL,
	"consequent_count" numeric(14, 4) NOT NULL,
	"total_count" numeric(16, 4) NOT NULL,
	"support" numeric(10, 8) NOT NULL,
	"confidence" numeric(7, 6) NOT NULL,
	"lift" numeric(12, 4) NOT NULL,
	"score" numeric(7, 6) NOT NULL,
	"seasonal_factor" numeric(6, 4),
	"substitution_index" numeric(10, 4),
	"classification" text,
	"computed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "copurchase_stat_signal" CHECK ("copurchase_stat"."signal" in ('co_purchase', 'co_view', 'co_cart', 'view_then_buy')),
	CONSTRAINT "copurchase_stat_level" CHECK ("copurchase_stat"."level" in ('product', 'category')),
	CONSTRAINT "copurchase_stat_classification" CHECK ("copurchase_stat"."classification" is null or "copurchase_stat"."classification" in ('complement', 'substitute', 'ambiguous', 'noise')),
	CONSTRAINT "copurchase_stat_score" CHECK ("copurchase_stat"."score" between 0 and 1),
	CONSTRAINT "copurchase_stat_seasonal" CHECK ("copurchase_stat"."seasonal_factor" is null or "copurchase_stat"."seasonal_factor" between 0.5 and 2)
);
--> statement-breakpoint
ALTER TABLE "copurchase_stat" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "copurchase_order" ADD CONSTRAINT "copurchase_order_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "copurchase_stat" ADD CONSTRAINT "copurchase_stat_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "copurchase_order_placed_idx" ON "copurchase_order" USING btree ("environment_id","placed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "copurchase_stat_pair_unique" ON "copurchase_stat" USING btree ("environment_id","signal","level","antecedent_id","consequent_id","window_days",coalesce("channel_id", '00000000-0000-0000-0000-000000000000'::uuid));--> statement-breakpoint
CREATE INDEX "copurchase_stat_top_idx" ON "copurchase_stat" USING btree ("environment_id","signal","level","antecedent_id","score" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "relation_rule_run_active_mining" ON "relation_rule_run" USING btree ("environment_id","job_type") WHERE status in ('queued', 'running') and job_type in ('copurchase_mining', 'coview_mining');--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "copurchase_order" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "copurchase_stat" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));