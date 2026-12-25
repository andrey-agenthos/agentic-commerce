CREATE TABLE "loyalty_earn_rule_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"locale" text NOT NULL,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"earn_rule_id" uuid NOT NULL,
	"name" text,
	"description" text,
	CONSTRAINT "loyalty_earn_rule_translation_earn_rule_id_locale_pk" PRIMARY KEY("earn_rule_id","locale")
);
--> statement-breakpoint
ALTER TABLE "loyalty_earn_rule_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "loyalty_program_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"locale" text NOT NULL,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"program_id" uuid NOT NULL,
	"name" text,
	"points_name" text,
	"points_name_singular" text,
	CONSTRAINT "loyalty_program_translation_program_id_locale_pk" PRIMARY KEY("program_id","locale")
);
--> statement-breakpoint
ALTER TABLE "loyalty_program_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "loyalty_reward_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"locale" text NOT NULL,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reward_id" uuid NOT NULL,
	"name" text,
	"description" text,
	CONSTRAINT "loyalty_reward_translation_reward_id_locale_pk" PRIMARY KEY("reward_id","locale")
);
--> statement-breakpoint
ALTER TABLE "loyalty_reward_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "loyalty_tier_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"locale" text NOT NULL,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"tier_id" uuid NOT NULL,
	"name" text,
	"description" text,
	CONSTRAINT "loyalty_tier_translation_tier_id_locale_pk" PRIMARY KEY("tier_id","locale")
);
--> statement-breakpoint
ALTER TABLE "loyalty_tier_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "referral_program_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"locale" text NOT NULL,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"referral_program_id" uuid NOT NULL,
	"share_message" text,
	CONSTRAINT "referral_program_translation_referral_program_id_locale_pk" PRIMARY KEY("referral_program_id","locale")
);
--> statement-breakpoint
ALTER TABLE "referral_program_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "checkout_line" DROP CONSTRAINT "checkout_line_gift_source";--> statement-breakpoint
ALTER TABLE "checkout_line" ADD COLUMN "gift_loyalty_redemption_id" uuid;--> statement-breakpoint
ALTER TABLE "loyalty_reward" ADD COLUMN "image_asset_id" uuid;--> statement-breakpoint
ALTER TABLE "loyalty_tier" ADD COLUMN "icon_asset_id" uuid;--> statement-breakpoint
ALTER TABLE "loyalty_earn_rule_translation" ADD CONSTRAINT "loyalty_earn_rule_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_earn_rule_translation" ADD CONSTRAINT "loyalty_earn_rule_translation_earn_rule_id_loyalty_earn_rule_id_fk" FOREIGN KEY ("earn_rule_id") REFERENCES "public"."loyalty_earn_rule"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_program_translation" ADD CONSTRAINT "loyalty_program_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_program_translation" ADD CONSTRAINT "loyalty_program_translation_program_id_loyalty_program_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."loyalty_program"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_reward_translation" ADD CONSTRAINT "loyalty_reward_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_reward_translation" ADD CONSTRAINT "loyalty_reward_translation_reward_id_loyalty_reward_id_fk" FOREIGN KEY ("reward_id") REFERENCES "public"."loyalty_reward"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_tier_translation" ADD CONSTRAINT "loyalty_tier_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_tier_translation" ADD CONSTRAINT "loyalty_tier_translation_tier_id_loyalty_tier_id_fk" FOREIGN KEY ("tier_id") REFERENCES "public"."loyalty_tier"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_program_translation" ADD CONSTRAINT "referral_program_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_program_translation" ADD CONSTRAINT "referral_program_translation_referral_program_id_referral_program_id_fk" FOREIGN KEY ("referral_program_id") REFERENCES "public"."referral_program"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_reward" ADD CONSTRAINT "loyalty_reward_image_asset_id_asset_id_fk" FOREIGN KEY ("image_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_tier" ADD CONSTRAINT "loyalty_tier_icon_asset_id_asset_id_fk" FOREIGN KEY ("icon_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_checkout_loyalty_gift_line" ON "checkout_line" USING btree ("environment_id","checkout_id","gift_loyalty_redemption_id") WHERE "checkout_line"."is_gift" AND "checkout_line"."gift_loyalty_redemption_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "checkout_line" ADD CONSTRAINT "checkout_line_gift_source" CHECK (num_nonnulls("checkout_line"."gift_promotion_rule_id", "checkout_line"."gift_voucher_id", "checkout_line"."gift_loyalty_redemption_id") = CASE WHEN "checkout_line"."is_gift" THEN 1 ELSE 0 END);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "loyalty_earn_rule_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "loyalty_program_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "loyalty_reward_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "loyalty_tier_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "referral_program_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));