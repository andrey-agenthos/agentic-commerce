CREATE TABLE "loyalty_earn_rule" (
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
	"program_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"rule_type" text NOT NULL,
	"award_mode" text NOT NULL,
	"points_fixed" integer,
	"points_per_unit_override" numeric(12, 4),
	"multiplier" numeric(6, 3),
	"scope" text DEFAULT 'order' NOT NULL,
	"conditions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"stacking" text DEFAULT 'max' NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"cap_count_per_member" integer,
	"cap_points_per_member" integer,
	"cap_period" text,
	"budget_points_total" bigint,
	"awarded_points_total" bigint DEFAULT 0 NOT NULL,
	"awarded_count" bigint DEFAULT 0 NOT NULL,
	"pending_override" text DEFAULT 'program_default' NOT NULL,
	"expiry_months_override" integer,
	"show_in_storefront" boolean DEFAULT true NOT NULL,
	"storefront_action" jsonb,
	"is_system" boolean DEFAULT false NOT NULL,
	CONSTRAINT "loyalty_earn_rule_type" CHECK ("loyalty_earn_rule"."rule_type" in ('purchase', 'signup', 'newsletter_opt_in', 'first_order', 'review', 'photo_review', 'birthday', 'account_anniversary', 'social_follow', 'custom_event')),
	CONSTRAINT "loyalty_earn_rule_mode" CHECK ("loyalty_earn_rule"."award_mode" in ('fixed', 'per_currency_unit', 'multiplier')),
	CONSTRAINT "loyalty_earn_rule_values" CHECK (("loyalty_earn_rule"."points_fixed" is null or "loyalty_earn_rule"."points_fixed" between 1 and 1000000)
        and ("loyalty_earn_rule"."multiplier" is null or "loyalty_earn_rule"."multiplier" between 1.001 and 10)
        and ("loyalty_earn_rule"."points_per_unit_override" is null or "loyalty_earn_rule"."points_per_unit_override" > 0)
        and ("loyalty_earn_rule"."ends_at" is null or "loyalty_earn_rule"."starts_at" is null or "loyalty_earn_rule"."ends_at" > "loyalty_earn_rule"."starts_at")
        and ("loyalty_earn_rule"."priority" between 0 and 10000)
        and ("loyalty_earn_rule"."expiry_months_override" is null or "loyalty_earn_rule"."expiry_months_override" between 1 and 120)),
	CONSTRAINT "loyalty_earn_rule_cap" CHECK (("loyalty_earn_rule"."cap_count_per_member" is null and "loyalty_earn_rule"."cap_points_per_member" is null) or "loyalty_earn_rule"."cap_period" is not null)
);
--> statement-breakpoint
ALTER TABLE "loyalty_earn_rule" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "loyalty_earn_rule" ADD CONSTRAINT "loyalty_earn_rule_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_earn_rule" ADD CONSTRAINT "loyalty_earn_rule_program_id_loyalty_program_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."loyalty_program"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "loyalty_earn_rule_type" ON "loyalty_earn_rule" USING btree ("environment_id","program_id","rule_type","is_active");--> statement-breakpoint
CREATE INDEX "loyalty_earn_rule_window" ON "loyalty_earn_rule" USING btree ("environment_id","starts_at","ends_at");--> statement-breakpoint
CREATE UNIQUE INDEX "loyalty_earn_rule_system" ON "loyalty_earn_rule" USING btree ("environment_id","program_id") WHERE "loyalty_earn_rule"."is_system";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "loyalty_earn_rule" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
INSERT INTO "loyalty_earn_rule" ("id", "environment_id", "program_id", "name", "rule_type", "award_mode", "is_system")
SELECT gen_random_uuid(), p."environment_id", p."id", 'purchase', 'purchase', 'per_currency_unit', true FROM "loyalty_program" p;
