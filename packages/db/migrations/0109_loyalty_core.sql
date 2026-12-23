CREATE TABLE "loyalty_member" (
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
	"customer_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"enrolled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"enrollment_source" text NOT NULL,
	"suspended_reason" text,
	"opted_out_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"balance_available" integer DEFAULT 0 NOT NULL,
	"balance_pending" integer DEFAULT 0 NOT NULL,
	"balance_held" integer DEFAULT 0 NOT NULL,
	"points_debt" integer DEFAULT 0 NOT NULL,
	"lifetime_points_earned" bigint DEFAULT 0 NOT NULL,
	"lifetime_points_redeemed" bigint DEFAULT 0 NOT NULL,
	"lifetime_points_expired" bigint DEFAULT 0 NOT NULL,
	"tier_id" uuid,
	"tier_achieved_at" timestamp with time zone,
	"tier_valid_until" date,
	"tier_grace_until" date,
	"tier_locked_until" date,
	"tier_qualifying_value" numeric(19, 4) DEFAULT '0' NOT NULL,
	"tier_qualifying_period_start" date,
	"next_expiry_on" date,
	"next_expiry_points" integer,
	"last_activity_at" timestamp with time zone,
	"birth_date_changed_at" timestamp with time zone,
	"last_birthday_award_year" smallint,
	"first_order_awarded" boolean DEFAULT false NOT NULL,
	"newsletter_awarded" boolean DEFAULT false NOT NULL,
	CONSTRAINT "loyalty_member_status" CHECK ("loyalty_member"."status" in ('active', 'suspended', 'opted_out', 'closed')),
	CONSTRAINT "loyalty_member_enrollment_source" CHECK ("loyalty_member"."enrollment_source" in ('auto_signup', 'storefront_opt_in', 'admin', 'import', 'journey', 'checkout', 'referral', 'api')),
	CONSTRAINT "loyalty_member_balances" CHECK ("loyalty_member"."balance_pending" >= 0 and "loyalty_member"."balance_held" >= 0 and "loyalty_member"."points_debt" >= 0)
);
--> statement-breakpoint
ALTER TABLE "loyalty_member" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "loyalty_program" (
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
	"status" text DEFAULT 'draft' NOT NULL,
	"points_name" text DEFAULT 'points' NOT NULL,
	"points_name_singular" text DEFAULT 'point' NOT NULL,
	"enrollment_mode" text DEFAULT 'automatic' NOT NULL,
	"require_marketing_consent_to_enroll" boolean DEFAULT false NOT NULL,
	"allow_guest_earning_claim" boolean DEFAULT true NOT NULL,
	"guest_claim_lookback_days" integer DEFAULT 90 NOT NULL,
	"earn_basis_tax_mode" text DEFAULT 'net' NOT NULL,
	"earn_include_shipping" boolean DEFAULT false NOT NULL,
	"earn_exclude_gift_card_tender" boolean DEFAULT true NOT NULL,
	"earn_exclude_store_credit_tender" boolean DEFAULT false NOT NULL,
	"earn_excluded_product_kinds" text[] DEFAULT '{gift_card}'::text[] NOT NULL,
	"earn_trigger" text DEFAULT 'order_paid' NOT NULL,
	"rounding_mode" text DEFAULT 'floor' NOT NULL,
	"pending_mode" text DEFAULT 'return_window' NOT NULL,
	"pending_days" integer DEFAULT 0 NOT NULL,
	"delivery_fallback_days" integer DEFAULT 14 NOT NULL,
	"expiry_policy" text DEFAULT 'fixed_lot' NOT NULL,
	"expiry_months" integer DEFAULT 12,
	"inactivity_months" integer,
	"inactivity_activity_types" text[] DEFAULT '{earn_purchase,redeem}'::text[] NOT NULL,
	"expiry_warning_days" integer[] DEFAULT '{30,7}'::integer[] NOT NULL,
	"negative_balance_policy" text DEFAULT 'allow_debt' NOT NULL,
	"max_points_per_order" integer,
	"max_balance" integer,
	"restore_points_on_order_cancel" boolean DEFAULT true NOT NULL,
	"restore_points_on_refund" boolean DEFAULT true NOT NULL,
	"restored_expired_grace_days" integer DEFAULT 30 NOT NULL,
	"tier_metric" text DEFAULT 'points' NOT NULL,
	"tier_period" text DEFAULT 'rolling_12_months' NOT NULL,
	"tier_count_adjustments" boolean DEFAULT false NOT NULL,
	"tier_spend_currency" char(3),
	"tier_retention_months" integer DEFAULT 12 NOT NULL,
	"tier_grace_days" integer DEFAULT 30 NOT NULL,
	"tier_downgrade_mode" text DEFAULT 'to_qualified' NOT NULL,
	"liability_currency" char(3) NOT NULL,
	"liability_point_value_amount" numeric(19, 4) NOT NULL,
	"expected_breakage_percent" numeric(7, 4),
	"terms_url" text,
	"description" jsonb,
	"launched_at" timestamp with time zone,
	"paused_at" timestamp with time zone,
	CONSTRAINT "loyalty_program_status" CHECK ("loyalty_program"."status" in ('draft', 'active', 'paused', 'archived')),
	CONSTRAINT "loyalty_program_enrollment_mode" CHECK ("loyalty_program"."enrollment_mode" in ('automatic', 'opt_in')),
	CONSTRAINT "loyalty_program_ranges" CHECK ("loyalty_program"."guest_claim_lookback_days" between 0 and 365 and "loyalty_program"."pending_days" between 0 and 365
        and "loyalty_program"."delivery_fallback_days" between 1 and 90 and "loyalty_program"."tier_retention_months" between 1 and 36
        and "loyalty_program"."tier_grace_days" between 0 and 365 and "loyalty_program"."restored_expired_grace_days" between 0 and 365
        and "loyalty_program"."liability_point_value_amount" > 0),
	CONSTRAINT "loyalty_program_expiry" CHECK (("loyalty_program"."expiry_policy" <> 'fixed_lot' or "loyalty_program"."expiry_months" between 1 and 120)
        and ("loyalty_program"."expiry_policy" <> 'inactivity' or "loyalty_program"."inactivity_months" between 1 and 60)),
	CONSTRAINT "loyalty_program_tier_currency" CHECK ("loyalty_program"."tier_metric" <> 'spend' or "loyalty_program"."tier_spend_currency" is not null)
);
--> statement-breakpoint
ALTER TABLE "loyalty_program" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "loyalty_program_channel" (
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
	"channel_id" uuid NOT NULL,
	"currency" char(3) NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"is_redemption_enabled" boolean DEFAULT true NOT NULL,
	"earn_points_per_unit" numeric(12, 4) DEFAULT '1' NOT NULL,
	"point_value_amount" numeric(19, 4) NOT NULL,
	"min_redeem_points" integer DEFAULT 0 NOT NULL,
	"redeem_step_points" integer DEFAULT 1 NOT NULL,
	"max_redeem_percent_of_order" numeric(7, 4) DEFAULT '100' NOT NULL,
	"min_order_amount_for_redeem" numeric(19, 4),
	CONSTRAINT "loyalty_program_channel_ranges" CHECK ("loyalty_program_channel"."earn_points_per_unit" > 0 and "loyalty_program_channel"."earn_points_per_unit" <= 10000
        and "loyalty_program_channel"."point_value_amount" > 0 and "loyalty_program_channel"."min_redeem_points" >= 0
        and "loyalty_program_channel"."redeem_step_points" >= 1
        and "loyalty_program_channel"."max_redeem_percent_of_order" between 0 and 100
        and ("loyalty_program_channel"."min_order_amount_for_redeem" is null or "loyalty_program_channel"."min_order_amount_for_redeem" >= 0))
);
--> statement-breakpoint
ALTER TABLE "loyalty_program_channel" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "loyalty_member" ADD CONSTRAINT "loyalty_member_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_member" ADD CONSTRAINT "loyalty_member_program_id_loyalty_program_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."loyalty_program"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_member" ADD CONSTRAINT "loyalty_member_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_program" ADD CONSTRAINT "loyalty_program_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_program_channel" ADD CONSTRAINT "loyalty_program_channel_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_program_channel" ADD CONSTRAINT "loyalty_program_channel_program_id_loyalty_program_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."loyalty_program"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_program_channel" ADD CONSTRAINT "loyalty_program_channel_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "loyalty_member_customer_unique" ON "loyalty_member" USING btree ("environment_id","program_id","customer_id");--> statement-breakpoint
CREATE INDEX "loyalty_member_tier" ON "loyalty_member" USING btree ("environment_id","tier_id");--> statement-breakpoint
CREATE INDEX "loyalty_member_status" ON "loyalty_member" USING btree ("environment_id","status");--> statement-breakpoint
CREATE INDEX "loyalty_member_next_expiry" ON "loyalty_member" USING btree ("environment_id","next_expiry_on") WHERE "loyalty_member"."next_expiry_on" is not null;--> statement-breakpoint
CREATE INDEX "loyalty_member_balance" ON "loyalty_member" USING btree ("environment_id","balance_available" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "loyalty_member_activity" ON "loyalty_member" USING btree ("environment_id","last_activity_at");--> statement-breakpoint
CREATE INDEX "loyalty_member_tier_valid" ON "loyalty_member" USING btree ("environment_id","tier_valid_until");--> statement-breakpoint
CREATE UNIQUE INDEX "loyalty_program_environment_unique" ON "loyalty_program" USING btree ("environment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "loyalty_program_channel_unique" ON "loyalty_program_channel" USING btree ("environment_id","program_id","channel_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "loyalty_member" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "loyalty_program" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "loyalty_program_channel" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));