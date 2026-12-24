CREATE TABLE "loyalty_redemption" (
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
	"member_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"reward_id" uuid,
	"redemption_type" text NOT NULL,
	"status" text NOT NULL,
	"points" integer NOT NULL,
	"points_restored" integer DEFAULT 0 NOT NULL,
	"channel_id" uuid,
	"currency" char(3),
	"discount_amount" numeric(19, 4),
	"point_value_amount" numeric(19, 4),
	"checkout_id" uuid,
	"order_id" uuid,
	"voucher_code_id" uuid,
	"issued_code" text,
	"gift_card_id" uuid,
	"store_credit_account_id" uuid,
	"selected_variant_id" uuid,
	"hold_expires_at" timestamp with time zone,
	"issued_expires_at" timestamp with time zone,
	"ledger_entry_id" uuid,
	"idempotency_key" text NOT NULL,
	"fulfilled_note" text,
	"cancel_reason" text,
	CONSTRAINT "loyalty_redemption_type" CHECK ("loyalty_redemption"."redemption_type" in ('checkout_points', 'checkout_reward', 'account_voucher', 'gift_card', 'store_credit', 'custom')),
	CONSTRAINT "loyalty_redemption_status" CHECK ("loyalty_redemption"."status" in ('held', 'committed', 'issued', 'used', 'pending_fulfillment', 'fulfilled', 'released', 'expired', 'cancelled', 'reversed', 'partially_reversed')),
	CONSTRAINT "loyalty_redemption_points" CHECK ("loyalty_redemption"."points" > 0 and "loyalty_redemption"."points_restored" between 0 and "loyalty_redemption"."points"),
	CONSTRAINT "loyalty_redemption_text" CHECK (("loyalty_redemption"."fulfilled_note" is null or length("loyalty_redemption"."fulfilled_note") <= 1000) and ("loyalty_redemption"."cancel_reason" is null or length("loyalty_redemption"."cancel_reason") <= 500))
);
--> statement-breakpoint
ALTER TABLE "loyalty_redemption" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "loyalty_reward" (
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
	"reward_type" text NOT NULL,
	"points_cost" integer NOT NULL,
	"value_by_currency" jsonb,
	"percent_value" numeric(7, 4),
	"max_discount_by_currency" jsonb,
	"free_product_variant_ids" uuid[],
	"voucher_template_id" uuid,
	"voucher_validity_days" integer DEFAULT 90 NOT NULL,
	"min_order_by_currency" jsonb,
	"redeem_in" text DEFAULT 'both' NOT NULL,
	"channel_ids" uuid[],
	"tier_ids" uuid[],
	"min_tier_rank" smallint,
	"max_per_member" integer,
	"limit_period" text,
	"stock_total" integer,
	"redeemed_count" integer DEFAULT 0 NOT NULL,
	"refund_points_on_expiry" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"sort" integer DEFAULT 0 NOT NULL,
	"fulfillment_instructions" text,
	CONSTRAINT "loyalty_reward_type" CHECK ("loyalty_reward"."reward_type" in ('fixed_amount_off', 'percent_off', 'free_shipping', 'free_product', 'gift_card', 'store_credit', 'custom')),
	CONSTRAINT "loyalty_reward_redeem_in" CHECK ("loyalty_reward"."redeem_in" in ('account', 'checkout', 'both')),
	CONSTRAINT "loyalty_reward_status" CHECK ("loyalty_reward"."status" in ('active', 'inactive', 'archived')),
	CONSTRAINT "loyalty_reward_limit_period" CHECK ("loyalty_reward"."limit_period" is null or "loyalty_reward"."limit_period" in ('day', 'week', 'month', 'year', 'lifetime')),
	CONSTRAINT "loyalty_reward_numbers" CHECK ("loyalty_reward"."points_cost" between 1 and 10000000 and "loyalty_reward"."voucher_validity_days" between 1 and 730 and ("loyalty_reward"."percent_value" is null or "loyalty_reward"."percent_value" between 0.01 and 100) and ("loyalty_reward"."max_per_member" is null or "loyalty_reward"."max_per_member" >= 1) and ("loyalty_reward"."stock_total" is null or "loyalty_reward"."stock_total" >= 0) and "loyalty_reward"."redeemed_count" >= 0),
	CONSTRAINT "loyalty_reward_text" CHECK (length("loyalty_reward"."name") between 1 and 120 and ("loyalty_reward"."description" is null or length("loyalty_reward"."description") <= 1000) and ("loyalty_reward"."fulfillment_instructions" is null or length("loyalty_reward"."fulfillment_instructions") <= 2000))
);
--> statement-breakpoint
ALTER TABLE "loyalty_reward" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "loyalty_redemption" ADD CONSTRAINT "loyalty_redemption_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_redemption" ADD CONSTRAINT "loyalty_redemption_program_id_loyalty_program_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."loyalty_program"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_redemption" ADD CONSTRAINT "loyalty_redemption_member_id_loyalty_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."loyalty_member"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_redemption" ADD CONSTRAINT "loyalty_redemption_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_redemption" ADD CONSTRAINT "loyalty_redemption_reward_id_loyalty_reward_id_fk" FOREIGN KEY ("reward_id") REFERENCES "public"."loyalty_reward"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_redemption" ADD CONSTRAINT "loyalty_redemption_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_redemption" ADD CONSTRAINT "loyalty_redemption_voucher_code_id_voucher_code_id_fk" FOREIGN KEY ("voucher_code_id") REFERENCES "public"."voucher_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_redemption" ADD CONSTRAINT "loyalty_redemption_gift_card_id_gift_card_id_fk" FOREIGN KEY ("gift_card_id") REFERENCES "public"."gift_card"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_redemption" ADD CONSTRAINT "loyalty_redemption_store_credit_account_id_store_credit_account_id_fk" FOREIGN KEY ("store_credit_account_id") REFERENCES "public"."store_credit_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_redemption" ADD CONSTRAINT "loyalty_redemption_ledger_entry_id_loyalty_points_ledger_id_fk" FOREIGN KEY ("ledger_entry_id") REFERENCES "public"."loyalty_points_ledger"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_reward" ADD CONSTRAINT "loyalty_reward_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_reward" ADD CONSTRAINT "loyalty_reward_program_id_loyalty_program_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."loyalty_program"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_reward" ADD CONSTRAINT "loyalty_reward_voucher_template_id_voucher_id_fk" FOREIGN KEY ("voucher_template_id") REFERENCES "public"."voucher"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "loyalty_redemption_key" ON "loyalty_redemption" USING btree ("environment_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "loyalty_redemption_held" ON "loyalty_redemption" USING btree ("environment_id","checkout_id","redemption_type",coalesce("reward_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "loyalty_redemption"."status" = 'held';--> statement-breakpoint
CREATE INDEX "loyalty_redemption_member" ON "loyalty_redemption" USING btree ("environment_id","member_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "loyalty_redemption_hold" ON "loyalty_redemption" USING btree ("environment_id","status","hold_expires_at") WHERE "loyalty_redemption"."status" = 'held';--> statement-breakpoint
CREATE INDEX "loyalty_redemption_voucher_code" ON "loyalty_redemption" USING btree ("environment_id","voucher_code_id");--> statement-breakpoint
CREATE INDEX "loyalty_redemption_order" ON "loyalty_redemption" USING btree ("environment_id","order_id");--> statement-breakpoint
CREATE INDEX "loyalty_redemption_reward" ON "loyalty_redemption" USING btree ("environment_id","reward_id","member_id");--> statement-breakpoint
CREATE INDEX "loyalty_reward_program" ON "loyalty_reward" USING btree ("environment_id","program_id","status","sort");--> statement-breakpoint
CREATE INDEX "loyalty_reward_cost" ON "loyalty_reward" USING btree ("environment_id","points_cost");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "loyalty_redemption" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "loyalty_reward" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));