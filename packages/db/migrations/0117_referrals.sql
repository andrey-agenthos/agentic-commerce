CREATE TABLE "referral" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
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
	"referral_program_id" uuid NOT NULL,
	"referral_code_id" uuid NOT NULL,
	"referrer_customer_id" uuid NOT NULL,
	"referee_customer_id" uuid,
	"referee_email" "citext",
	"referee_email_normalized" "citext",
	"source" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"qualifying_order_id" uuid,
	"order_currency" char(3),
	"qualifies_at" timestamp with time zone,
	"qualified_at" timestamp with time zone,
	"rewarded_at" timestamp with time zone,
	"rejected_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"fraud_score" smallint DEFAULT 0 NOT NULL,
	"fraud_signals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"review_decision" text,
	"reviewed_by_type" text,
	"reviewed_by_id" text,
	"review_note" text,
	"rejected_reason" text,
	"referrer_reward_snapshot" jsonb,
	"referee_reward_snapshot" jsonb,
	"referrer_ledger_entry_id" uuid,
	"referee_ledger_entry_id" uuid,
	"referrer_voucher_code_id" uuid,
	"referee_voucher_code_id" uuid,
	"referee_voucher_code" text,
	"referrer_store_credit_amount" numeric(19, 4),
	"referee_store_credit_amount" numeric(19, 4),
	"store_credit_currency" char(3),
	"referee_reward_issued_at" timestamp with time zone,
	CONSTRAINT "referral_source" CHECK ("referral"."source" in ('link', 'code_at_signup', 'code_at_checkout', 'email_invite', 'admin')),
	CONSTRAINT "referral_status" CHECK ("referral"."status" in ('pending', 'awaiting_qualification', 'on_hold', 'qualified', 'rewarded', 'rejected', 'expired')),
	CONSTRAINT "referral_rejected_reason" CHECK ("referral"."rejected_reason" is null or "referral"."rejected_reason" in ('self_referral', 'existing_customer', 'fraud', 'order_cancelled', 'order_refunded', 'below_minimum', 'cap_reached', 'expired', 'manual')),
	CONSTRAINT "referral_fraud_score" CHECK ("referral"."fraud_score" between 0 and 100),
	CONSTRAINT "referral_review" CHECK (("referral"."review_decision" is null or "referral"."review_decision" in ('approved', 'rejected')) and ("referral"."review_note" is null or length("referral"."review_note") <= 1000))
);
--> statement-breakpoint
ALTER TABLE "referral" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "referral_code" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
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
	"referral_program_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"code" "citext" NOT NULL,
	"is_vanity" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"click_count" integer DEFAULT 0 NOT NULL,
	"signup_count" integer DEFAULT 0 NOT NULL,
	"qualified_count" integer DEFAULT 0 NOT NULL,
	"rewarded_count" integer DEFAULT 0 NOT NULL,
	"last_click_at" timestamp with time zone,
	CONSTRAINT "referral_code_status" CHECK ("referral_code"."status" in ('active', 'disabled')),
	CONSTRAINT "referral_code_format" CHECK ("referral_code"."code" ~ '^[A-Za-z0-9-]{4,32}$')
);
--> statement-breakpoint
ALTER TABLE "referral_code" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "referral_program" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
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
	"loyalty_program_id" uuid,
	"status" text DEFAULT 'draft' NOT NULL,
	"referrer_reward" jsonb NOT NULL,
	"referee_reward" jsonb NOT NULL,
	"referee_reward_timing" text DEFAULT 'on_signup' NOT NULL,
	"min_order_by_currency" jsonb,
	"require_return_window_passed" boolean DEFAULT true NOT NULL,
	"qualification_window_days" integer DEFAULT 60 NOT NULL,
	"new_customers_only" boolean DEFAULT true NOT NULL,
	"max_rewards_per_referrer" integer,
	"cap_period" text,
	"fraud_settings" jsonb NOT NULL,
	"code_prefix" text,
	"code_length" smallint DEFAULT 8 NOT NULL,
	"allow_vanity_codes" boolean DEFAULT false NOT NULL,
	"share_url_template" text DEFAULT '{storefront_url}/?ref={code}' NOT NULL,
	"share_message" text,
	"allow_invites_by_email" boolean DEFAULT false NOT NULL,
	"terms_url" text,
	CONSTRAINT "referral_program_status" CHECK ("referral_program"."status" in ('draft', 'active', 'paused', 'archived')),
	CONSTRAINT "referral_program_timing" CHECK ("referral_program"."referee_reward_timing" in ('on_signup', 'on_qualification')),
	CONSTRAINT "referral_program_cap" CHECK (("referral_program"."cap_period" is null or "referral_program"."cap_period" in ('month', 'year', 'lifetime')) and ("referral_program"."max_rewards_per_referrer" is null or "referral_program"."max_rewards_per_referrer" >= 1)),
	CONSTRAINT "referral_program_numbers" CHECK ("referral_program"."qualification_window_days" between 1 and 365 and "referral_program"."code_length" between 6 and 16),
	CONSTRAINT "referral_program_text" CHECK (("referral_program"."code_prefix" is null or "referral_program"."code_prefix" ~ '^[A-Z0-9]{0,6}$') and position('{code}' in "referral_program"."share_url_template") > 0 and ("referral_program"."share_message" is null or length("referral_program"."share_message") <= 500))
);
--> statement-breakpoint
ALTER TABLE "referral_program" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_referral_program_id_referral_program_id_fk" FOREIGN KEY ("referral_program_id") REFERENCES "public"."referral_program"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_referral_code_id_referral_code_id_fk" FOREIGN KEY ("referral_code_id") REFERENCES "public"."referral_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_referrer_customer_id_customer_id_fk" FOREIGN KEY ("referrer_customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_referee_customer_id_customer_id_fk" FOREIGN KEY ("referee_customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_referrer_ledger_entry_id_loyalty_points_ledger_id_fk" FOREIGN KEY ("referrer_ledger_entry_id") REFERENCES "public"."loyalty_points_ledger"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_referee_ledger_entry_id_loyalty_points_ledger_id_fk" FOREIGN KEY ("referee_ledger_entry_id") REFERENCES "public"."loyalty_points_ledger"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_referrer_voucher_code_id_voucher_code_id_fk" FOREIGN KEY ("referrer_voucher_code_id") REFERENCES "public"."voucher_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_referee_voucher_code_id_voucher_code_id_fk" FOREIGN KEY ("referee_voucher_code_id") REFERENCES "public"."voucher_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_code" ADD CONSTRAINT "referral_code_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_code" ADD CONSTRAINT "referral_code_referral_program_id_referral_program_id_fk" FOREIGN KEY ("referral_program_id") REFERENCES "public"."referral_program"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_code" ADD CONSTRAINT "referral_code_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_program" ADD CONSTRAINT "referral_program_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_program" ADD CONSTRAINT "referral_program_loyalty_program_id_loyalty_program_id_fk" FOREIGN KEY ("loyalty_program_id") REFERENCES "public"."loyalty_program"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "referral_live_referee" ON "referral" USING btree ("environment_id","referee_customer_id") WHERE "referral"."referee_customer_id" is not null and "referral"."status" not in ('rejected', 'expired');--> statement-breakpoint
CREATE UNIQUE INDEX "referral_live_email" ON "referral" USING btree ("environment_id","referee_email_normalized") WHERE "referral"."status" not in ('rejected', 'expired');--> statement-breakpoint
CREATE INDEX "referral_referrer" ON "referral" USING btree ("environment_id","referrer_customer_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "referral_due" ON "referral" USING btree ("environment_id","status","qualifies_at");--> statement-breakpoint
CREATE INDEX "referral_on_hold" ON "referral" USING btree ("environment_id","status") WHERE "referral"."status" = 'on_hold';--> statement-breakpoint
CREATE UNIQUE INDEX "referral_code_code" ON "referral_code" USING btree ("environment_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "referral_code_customer" ON "referral_code" USING btree ("environment_id","referral_program_id","customer_id") WHERE "referral_code"."status" = 'active' and "referral_code"."is_vanity" = false;--> statement-breakpoint
CREATE INDEX "referral_code_by_customer" ON "referral_code" USING btree ("environment_id","customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "referral_program_live" ON "referral_program" USING btree ("environment_id") WHERE "referral_program"."status" <> 'archived';--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "referral" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "referral_code" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "referral_program" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));