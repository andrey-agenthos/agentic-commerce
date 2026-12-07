CREATE TABLE "discount_code_batch" (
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
	"target" text NOT NULL,
	"kind" text NOT NULL,
	"voucher_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"params" jsonb NOT NULL,
	"source_asset_id" uuid,
	"requested_count" integer NOT NULL,
	"created_count" integer DEFAULT 0 NOT NULL,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"error_report_asset_id" uuid,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"error" text,
	CONSTRAINT "discount_code_batch_target" CHECK ("discount_code_batch"."target" IN ('voucher_code','gift_card')),
	CONSTRAINT "discount_code_batch_kind" CHECK ("discount_code_batch"."kind" IN ('generate','import')),
	CONSTRAINT "discount_code_batch_status" CHECK ("discount_code_batch"."status" IN ('pending','running','completed','failed','cancelled')),
	CONSTRAINT "discount_code_batch_voucher" CHECK (("discount_code_batch"."target" = 'voucher_code') = ("discount_code_batch"."voucher_id" IS NOT NULL)),
	CONSTRAINT "discount_code_batch_requested" CHECK ("discount_code_batch"."requested_count" BETWEEN 1 AND 1000000)
);
--> statement-breakpoint
ALTER TABLE "discount_code_batch" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "discount_daily_stat" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"stat_date" date NOT NULL,
	"channel_id" uuid NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"currency" char(3) NOT NULL,
	"orders_count" integer DEFAULT 0 NOT NULL,
	"redemptions_count" integer DEFAULT 0 NOT NULL,
	"cancelled_count" integer DEFAULT 0 NOT NULL,
	"units_discounted" integer DEFAULT 0 NOT NULL,
	"discount_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"gross_revenue_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"net_revenue_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"new_customers_count" integer DEFAULT 0 NOT NULL,
	"refunded_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discount_daily_stat_environment_id_stat_date_channel_id_source_type_source_id_pk" PRIMARY KEY("environment_id","stat_date","channel_id","source_type","source_id"),
	CONSTRAINT "discount_daily_stat_source" CHECK ("discount_daily_stat"."source_type" IN ('promotion','voucher'))
);
--> statement-breakpoint
ALTER TABLE "discount_daily_stat" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "discount_settings" (
	"environment_id" uuid PRIMARY KEY DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"max_codes_per_checkout" smallint DEFAULT 1 NOT NULL,
	"voucher_reservation_ttl_minutes" smallint DEFAULT 30 NOT NULL,
	"release_redemption_on_order_cancel" boolean DEFAULT true NOT NULL,
	"keep_inactive_codes_attached" boolean DEFAULT true NOT NULL,
	"near_miss_max_gap_percent" smallint DEFAULT 50 NOT NULL,
	"near_miss_max_hints" smallint DEFAULT 3 NOT NULL,
	"exclusive_scenario_limit" smallint DEFAULT 5 NOT NULL,
	"catalogue_price_cache_enabled" boolean DEFAULT true NOT NULL,
	"gift_cards_discountable" boolean DEFAULT false NOT NULL,
	"gift_card_code_length" smallint DEFAULT 16 NOT NULL,
	"gift_card_code_prefix" text,
	"gift_card_code_group_size" smallint DEFAULT 4 NOT NULL,
	"gift_card_require_pin" boolean DEFAULT false NOT NULL,
	"gift_card_expiry_type" text DEFAULT 'never' NOT NULL,
	"gift_card_expiry_period_value" smallint,
	"gift_card_expiry_period_unit" text DEFAULT 'month',
	"gift_card_expiry_fixed_date" date,
	"gift_card_min_expiry_months" smallint,
	"promotional_gift_card_expiry_months" smallint,
	"gift_card_issue_on" text DEFAULT 'payment' NOT NULL,
	"gift_card_open_amount_limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"gift_card_max_balance" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"gift_card_expiry_reminder_days" smallint[] DEFAULT '{30,7}'::smallint[] NOT NULL,
	"balance_check_rate_limit_per_ip_per_hour" smallint DEFAULT 20 NOT NULL,
	"store_credit_enabled" boolean DEFAULT true NOT NULL,
	"store_credit_default_expiry_months" smallint,
	"store_credit_refund_expiry_months" smallint,
	"store_credit_reason_codes" jsonb DEFAULT '[{"code":"late_delivery","label":"Late delivery"},{"code":"damaged_item","label":"Damaged item"},{"code":"service_recovery","label":"Service recovery"},{"code":"price_match","label":"Price match"},{"code":"return_resolution","label":"Return resolution"},{"code":"loyalty_conversion","label":"Loyalty conversion"},{"code":"migration","label":"Migration"},{"code":"other","label":"Other"}]'::jsonb NOT NULL,
	"store_credit_adjust_approval_threshold" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_type" text,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "discount_settings_codes" CHECK ("discount_settings"."max_codes_per_checkout" BETWEEN 1 AND 5),
	CONSTRAINT "discount_settings_ttl" CHECK ("discount_settings"."voucher_reservation_ttl_minutes" BETWEEN 5 AND 1440),
	CONSTRAINT "discount_settings_gap" CHECK ("discount_settings"."near_miss_max_gap_percent" BETWEEN 1 AND 100),
	CONSTRAINT "discount_settings_hints" CHECK ("discount_settings"."near_miss_max_hints" BETWEEN 0 AND 10),
	CONSTRAINT "discount_settings_scenarios" CHECK ("discount_settings"."exclusive_scenario_limit" BETWEEN 1 AND 10),
	CONSTRAINT "discount_settings_code_length" CHECK ("discount_settings"."gift_card_code_length" BETWEEN 12 AND 32),
	CONSTRAINT "discount_settings_code_prefix" CHECK ("discount_settings"."gift_card_code_prefix" IS NULL OR "discount_settings"."gift_card_code_prefix" ~ '^[A-Z0-9]{1,6}$'),
	CONSTRAINT "discount_settings_group_size" CHECK ("discount_settings"."gift_card_code_group_size" IN (0,4,5)),
	CONSTRAINT "discount_settings_expiry_type" CHECK ("discount_settings"."gift_card_expiry_type" IN ('never','period','fixed_date')),
	CONSTRAINT "discount_settings_expiry_period" CHECK (("discount_settings"."gift_card_expiry_type" <> 'period' OR "discount_settings"."gift_card_expiry_period_value" IS NOT NULL) AND ("discount_settings"."gift_card_expiry_period_value" IS NULL OR "discount_settings"."gift_card_expiry_period_value" BETWEEN 1 AND 3650)),
	CONSTRAINT "discount_settings_expiry_unit" CHECK ("discount_settings"."gift_card_expiry_period_unit" IS NULL OR "discount_settings"."gift_card_expiry_period_unit" IN ('day','week','month','year')),
	CONSTRAINT "discount_settings_expiry_fixed" CHECK ("discount_settings"."gift_card_expiry_type" <> 'fixed_date' OR "discount_settings"."gift_card_expiry_fixed_date" IS NOT NULL),
	CONSTRAINT "discount_settings_min_expiry" CHECK ("discount_settings"."gift_card_min_expiry_months" IS NULL OR "discount_settings"."gift_card_min_expiry_months" BETWEEN 0 AND 120),
	CONSTRAINT "discount_settings_promo_expiry" CHECK ("discount_settings"."promotional_gift_card_expiry_months" IS NULL OR "discount_settings"."promotional_gift_card_expiry_months" BETWEEN 1 AND 120),
	CONSTRAINT "discount_settings_issue_on" CHECK ("discount_settings"."gift_card_issue_on" IN ('payment','fulfillment')),
	CONSTRAINT "discount_settings_rate_limit" CHECK ("discount_settings"."balance_check_rate_limit_per_ip_per_hour" BETWEEN 5 AND 200),
	CONSTRAINT "discount_settings_credit_expiry" CHECK (("discount_settings"."store_credit_default_expiry_months" IS NULL OR "discount_settings"."store_credit_default_expiry_months" BETWEEN 1 AND 120) AND ("discount_settings"."store_credit_refund_expiry_months" IS NULL OR "discount_settings"."store_credit_refund_expiry_months" BETWEEN 1 AND 120)),
	CONSTRAINT "discount_settings_reason_codes" CHECK (jsonb_typeof("discount_settings"."store_credit_reason_codes") = 'array' AND jsonb_array_length("discount_settings"."store_credit_reason_codes") <= 50)
);
--> statement-breakpoint
ALTER TABLE "discount_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "gift_card" (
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
	"code_hash" "bytea" NOT NULL,
	"code_ciphertext" "bytea" NOT NULL,
	"code_last4" char(4) NOT NULL,
	"code_prefix" text,
	"pin_hash" text,
	"currency" char(3) NOT NULL,
	"initial_balance_amount" numeric(19, 4) NOT NULL,
	"current_balance_amount" numeric(19, 4) NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"is_promotional" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone,
	"source" text NOT NULL,
	"source_order_id" uuid,
	"source_order_line_id" uuid,
	"source_variant_id" uuid,
	"bought_in_channel_id" uuid,
	"usable_channel_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"issued_to_customer_id" uuid,
	"issued_to_email" "citext",
	"recipient_name" text,
	"recipient_email" "citext",
	"sender_name" text,
	"personal_message" text,
	"send_at" timestamp with time zone,
	"delivery_status" text DEFAULT 'not_required' NOT NULL,
	"last_sent_at" timestamp with time zone,
	"send_count" integer DEFAULT 0 NOT NULL,
	"batch_id" uuid,
	"activated_at" timestamp with time zone,
	"deactivated_at" timestamp with time zone,
	"deactivation_reason" text,
	"last_used_at" timestamp with time zone,
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"external_reference" text,
	CONSTRAINT "gift_card_initial_positive" CHECK ("gift_card"."initial_balance_amount" > 0),
	CONSTRAINT "gift_card_balance_non_negative" CHECK ("gift_card"."current_balance_amount" >= 0),
	CONSTRAINT "gift_card_status_valid" CHECK ("gift_card"."status" IN ('pending','active','deactivated','expired')),
	CONSTRAINT "gift_card_source_valid" CHECK ("source" IN ('purchase','manual','bulk','automation','refund','return_resolution','loyalty','import','api','replacement')),
	CONSTRAINT "gift_card_delivery_valid" CHECK ("gift_card"."delivery_status" IN ('not_required','pending','scheduled','sent','failed','bounced')),
	CONSTRAINT "gift_card_message_length" CHECK (char_length("gift_card"."personal_message") <= 500),
	CONSTRAINT "gift_card_reason_length" CHECK (char_length("gift_card"."deactivation_reason") <= 500)
);
--> statement-breakpoint
ALTER TABLE "gift_card" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "gift_card_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"gift_card_id" uuid NOT NULL,
	"type" text NOT NULL,
	"balance_delta_amount" numeric(19, 4),
	"balance_after_amount" numeric(19, 4),
	"currency" char(3) NOT NULL,
	"order_id" uuid,
	"checkout_id" uuid,
	"order_refund_id" uuid,
	"actor_type" text,
	"actor_id" uuid,
	"reason" text,
	"note" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"idempotency_key" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gift_card_event_type_valid" CHECK ("type" IN ('issued','bought','activated','deactivated','balance_adjusted','used_in_order','refunded_in_order','reversed','expiry_updated','expired','tags_updated','sent_to_customer','resent','delivery_failed','note_added','assigned_to_customer','unassigned_from_customer','code_revealed','updated')),
	CONSTRAINT "gift_card_event_after" CHECK ("gift_card_event"."balance_after_amount" IS NULL OR "gift_card_event"."balance_after_amount" >= 0),
	CONSTRAINT "gift_card_event_reason" CHECK (char_length("gift_card_event"."reason") <= 500),
	CONSTRAINT "gift_card_event_note" CHECK (char_length("gift_card_event"."note") <= 2000)
);
--> statement-breakpoint
ALTER TABLE "gift_card_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "gift_card_tag" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"gift_card_id" uuid NOT NULL,
	"name" "citext" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gift_card_tag_gift_card_id_name_pk" PRIMARY KEY("gift_card_id","name"),
	CONSTRAINT "gift_card_tag_length" CHECK (char_length("gift_card_tag"."name"::text) BETWEEN 1 AND 50)
);
--> statement-breakpoint
ALTER TABLE "gift_card_tag" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "promotion" (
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
	"description" jsonb,
	"storefront_label" text,
	"near_miss_template" text,
	"type" text NOT NULL,
	"template_key" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"end_reason" text,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"priority" integer DEFAULT 0 NOT NULL,
	"is_code_gated" boolean DEFAULT false NOT NULL,
	"is_exclusive" boolean DEFAULT false NOT NULL,
	"combines_with_catalogue" boolean DEFAULT true NOT NULL,
	"combines_with_line" boolean DEFAULT true NOT NULL,
	"combines_with_order" boolean DEFAULT true NOT NULL,
	"combines_with_voucher" boolean DEFAULT true NOT NULL,
	"combines_with_shipping" boolean DEFAULT true NOT NULL,
	"eligible_customer_group_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"excluded_customer_group_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"eligible_segment_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"eligible_loyalty_tier_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"first_order_only" boolean DEFAULT false NOT NULL,
	"requires_login" boolean DEFAULT false NOT NULL,
	"max_redemptions" integer,
	"max_redemptions_per_customer" integer,
	"max_applications_per_order" integer,
	"budget_amounts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"budget_overflow" text DEFAULT 'cap' NOT NULL,
	"redemption_count" integer DEFAULT 0 NOT NULL,
	"discount_totals" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"exclude_discounted_items" boolean DEFAULT false NOT NULL,
	"exclude_price_list_items" boolean DEFAULT true NOT NULL,
	"exclude_predicate" jsonb,
	"show_on_storefront" boolean DEFAULT true NOT NULL,
	"near_miss_enabled" boolean DEFAULT true NOT NULL,
	"external_reference" text,
	CONSTRAINT "promotion_name_length" CHECK (char_length("promotion"."name") BETWEEN 1 AND 250),
	CONSTRAINT "promotion_label_length" CHECK (char_length("promotion"."storefront_label") <= 60),
	CONSTRAINT "promotion_near_miss_length" CHECK (char_length("promotion"."near_miss_template") <= 200),
	CONSTRAINT "promotion_type_valid" CHECK ("type" IN ('catalogue','order','shipping','buy_x_get_y','tiered','bundle')),
	CONSTRAINT "promotion_status_valid" CHECK ("status" IN ('draft','scheduled','active','paused','ended','archived')),
	CONSTRAINT "promotion_end_reason_valid" CHECK ("promotion"."end_reason" IS NULL OR "end_reason" IN ('schedule','manual','budget_exhausted','redemption_limit_reached')),
	CONSTRAINT "promotion_window" CHECK ("promotion"."ends_at" IS NULL OR "promotion"."starts_at" IS NULL OR "promotion"."ends_at" > "promotion"."starts_at"),
	CONSTRAINT "promotion_priority_range" CHECK ("promotion"."priority" BETWEEN 0 AND 1000),
	CONSTRAINT "promotion_overflow_valid" CHECK ("promotion"."budget_overflow" IN ('cap','skip')),
	CONSTRAINT "promotion_limits_positive" CHECK (coalesce("promotion"."max_redemptions", 1) >= 1 AND coalesce("promotion"."max_redemptions_per_customer", 1) >= 1 AND coalesce("promotion"."max_applications_per_order", 1) >= 1),
	CONSTRAINT "promotion_redemption_count" CHECK ("promotion"."redemption_count" >= 0),
	CONSTRAINT "promotion_group_arrays_limit" CHECK (cardinality("promotion"."eligible_customer_group_ids") <= 50 AND cardinality("promotion"."excluded_customer_group_ids") <= 50 AND cardinality("promotion"."eligible_segment_ids") <= 20 AND cardinality("promotion"."eligible_loyalty_tier_ids") <= 20)
);
--> statement-breakpoint
ALTER TABLE "promotion" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "promotion_bundle_group" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"promotion_rule_id" uuid NOT NULL,
	"label" text NOT NULL,
	"role" text DEFAULT 'both' NOT NULL,
	"selector" jsonb NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"reward_value_override" numeric(7, 4),
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "promotion_bundle_group_label" CHECK (char_length("promotion_bundle_group"."label") BETWEEN 1 AND 80),
	CONSTRAINT "promotion_bundle_group_role" CHECK ("promotion_bundle_group"."role" IN ('qualifier','reward','both')),
	CONSTRAINT "promotion_bundle_group_quantity" CHECK ("promotion_bundle_group"."quantity" BETWEEN 1 AND 100),
	CONSTRAINT "promotion_bundle_group_override" CHECK ("promotion_bundle_group"."reward_value_override" IS NULL OR ("promotion_bundle_group"."reward_value_override" > 0 AND "promotion_bundle_group"."reward_value_override" <= 100))
);
--> statement-breakpoint
ALTER TABLE "promotion_bundle_group" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "promotion_redemption" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"promotion_id" uuid NOT NULL,
	"promotion_rule_id" uuid,
	"channel_id" uuid NOT NULL,
	"currency" char(3) NOT NULL,
	"checkout_id" uuid,
	"order_id" uuid,
	"customer_id" uuid,
	"customer_email" "citext",
	"discount_amount" numeric(19, 4) NOT NULL,
	"application_count" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'reserved' NOT NULL,
	"reserved_until" timestamp with time zone,
	"redeemed_at" timestamp with time zone,
	"released_at" timestamp with time zone,
	"release_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "promotion_redemption_amount" CHECK ("promotion_redemption"."discount_amount" >= 0),
	CONSTRAINT "promotion_redemption_count" CHECK ("promotion_redemption"."application_count" >= 1),
	CONSTRAINT "promotion_redemption_status" CHECK ("status" IN ('reserved','redeemed','released')),
	CONSTRAINT "promotion_redemption_reason" CHECK ("promotion_redemption"."release_reason" IS NULL OR "release_reason" IN ('checkout_expired','discount_removed','order_cancelled','order_expired','payment_failed','manual','draft_deleted'))
);
--> statement-breakpoint
ALTER TABLE "promotion_redemption" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "promotion_rule" (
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
	"promotion_id" uuid NOT NULL,
	"name" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"catalogue_predicate" jsonb,
	"order_predicate" jsonb,
	"reward_type" text NOT NULL,
	"reward_value_type" text,
	"reward_value" numeric(19, 4),
	"tier_basis" text,
	"tier_mode" text DEFAULT 'all_units',
	"bundle_reward_mode" text,
	"repeat" boolean DEFAULT true NOT NULL,
	"unit_selection" text DEFAULT 'most_expensive_first' NOT NULL,
	"reward_unit_selection" text DEFAULT 'cheapest_first' NOT NULL,
	"gift_variant_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"gift_quantity" integer DEFAULT 1 NOT NULL,
	"gift_selection" text DEFAULT 'first_available' NOT NULL,
	"shipping_method_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"shipping_country_codes" char(2)[] DEFAULT '{}'::char(2)[] NOT NULL,
	CONSTRAINT "promotion_rule_name_length" CHECK (char_length("promotion_rule"."name") <= 120),
	CONSTRAINT "promotion_rule_reward_type" CHECK ("reward_type" IN ('item_discount','subtotal_discount','shipping_discount','gift')),
	CONSTRAINT "promotion_rule_reward_value_type" CHECK ("promotion_rule"."reward_value_type" IS NULL OR "reward_value_type" IN ('percentage','fixed','fixed_price')),
	CONSTRAINT "promotion_rule_gift_value_null" CHECK (("promotion_rule"."reward_type" = 'gift') = ("promotion_rule"."reward_value_type" IS NULL)),
	CONSTRAINT "promotion_rule_percentage_range" CHECK ("promotion_rule"."reward_value" IS NULL OR ("promotion_rule"."reward_value" > 0 AND "promotion_rule"."reward_value" <= 100)),
	CONSTRAINT "promotion_rule_tier_basis" CHECK ("promotion_rule"."tier_basis" IS NULL OR "promotion_rule"."tier_basis" IN ('quantity','subtotal')),
	CONSTRAINT "promotion_rule_tier_mode" CHECK ("promotion_rule"."tier_mode" IS NULL OR "promotion_rule"."tier_mode" IN ('all_units','incremental')),
	CONSTRAINT "promotion_rule_bundle_mode" CHECK ("promotion_rule"."bundle_reward_mode" IS NULL OR "promotion_rule"."bundle_reward_mode" IN ('per_item','fixed_off_instance','fixed_instance_price')),
	CONSTRAINT "promotion_rule_selection" CHECK ("promotion_rule"."unit_selection" IN ('most_expensive_first','cheapest_first') AND "promotion_rule"."reward_unit_selection" IN ('most_expensive_first','cheapest_first')),
	CONSTRAINT "promotion_rule_gift_quantity" CHECK ("promotion_rule"."gift_quantity" BETWEEN 1 AND 10),
	CONSTRAINT "promotion_rule_gift_selection" CHECK ("promotion_rule"."gift_selection" IN ('first_available','customer_choice')),
	CONSTRAINT "promotion_rule_gift_variants_limit" CHECK (cardinality("promotion_rule"."gift_variant_ids") <= 10)
);
--> statement-breakpoint
ALTER TABLE "promotion_rule" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "promotion_rule_channel" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"promotion_rule_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"currency" char(3) NOT NULL,
	"reward_value" numeric(19, 4),
	"max_discount_amount" numeric(19, 4),
	"tiers" jsonb,
	"bundle_price_amount" numeric(19, 4),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "promotion_rule_channel_promotion_rule_id_channel_id_pk" PRIMARY KEY("promotion_rule_id","channel_id"),
	CONSTRAINT "promotion_rule_channel_cap" CHECK ("promotion_rule_channel"."max_discount_amount" IS NULL OR "promotion_rule_channel"."max_discount_amount" > 0),
	CONSTRAINT "promotion_rule_channel_bundle" CHECK ("promotion_rule_channel"."bundle_price_amount" IS NULL OR "promotion_rule_channel"."bundle_price_amount" > 0),
	CONSTRAINT "promotion_rule_channel_value" CHECK ("promotion_rule_channel"."reward_value" IS NULL OR "promotion_rule_channel"."reward_value" >= 0),
	CONSTRAINT "promotion_rule_channel_tiers" CHECK ("promotion_rule_channel"."tiers" IS NULL OR (jsonb_typeof("promotion_rule_channel"."tiers") = 'array' AND jsonb_array_length("promotion_rule_channel"."tiers") BETWEEN 1 AND 10))
);
--> statement-breakpoint
ALTER TABLE "promotion_rule_channel" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "promotion_rule_variant" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"promotion_rule_id" uuid NOT NULL,
	"bundle_group_id" uuid,
	"variant_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"promotion_id" uuid NOT NULL,
	"is_excluded" boolean DEFAULT false NOT NULL,
	"matched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "promotion_rule_variant" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "promotion_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"promotion_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text,
	"description" jsonb,
	"storefront_label" text,
	"near_miss_template" text,
	"group_labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "promotion_translation_promotion_id_locale_pk" PRIMARY KEY("promotion_id","locale"),
	CONSTRAINT "promotion_translation_name_length" CHECK (char_length("promotion_translation"."name") <= 250),
	CONSTRAINT "promotion_translation_label_length" CHECK (char_length("promotion_translation"."storefront_label") <= 60)
);
--> statement-breakpoint
ALTER TABLE "promotion_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "store_credit_account" (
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
	"customer_id" uuid NOT NULL,
	"currency" char(3) NOT NULL,
	"balance_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"lifetime_credited_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"lifetime_debited_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"next_expiry_at" timestamp with time zone,
	"last_activity_at" timestamp with time zone,
	CONSTRAINT "store_credit_account_balance" CHECK ("store_credit_account"."balance_amount" >= 0),
	CONSTRAINT "store_credit_account_status" CHECK ("store_credit_account"."status" IN ('active','frozen','closed'))
);
--> statement-breakpoint
ALTER TABLE "store_credit_account" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "store_credit_transaction" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"type" text NOT NULL,
	"source" text NOT NULL,
	"amount" numeric(19, 4) NOT NULL,
	"currency" char(3) NOT NULL,
	"balance_after_amount" numeric(19, 4) NOT NULL,
	"lot_expires_at" timestamp with time zone,
	"lot_remaining_amount" numeric(19, 4),
	"lot_allocations" jsonb,
	"reverses_transaction_id" uuid,
	"order_id" uuid,
	"checkout_id" uuid,
	"order_refund_id" uuid,
	"order_return_id" uuid,
	"loyalty_redemption_id" uuid,
	"gift_card_id" uuid,
	"reason_code" text,
	"note" text,
	"customer_visible_note" text,
	"actor_type" text,
	"actor_id" uuid,
	"idempotency_key" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_credit_transaction_type" CHECK ("store_credit_transaction"."type" IN ('credit','debit','expiry','reversal','adjustment')),
	CONSTRAINT "store_credit_transaction_source" CHECK ("source" IN ('refund','return_resolution','goodwill','loyalty_conversion','gift_card_conversion','promotion','order_payment','order_cancellation','refund_of_spend','expiry','manual_adjustment','migration')),
	CONSTRAINT "store_credit_transaction_amount" CHECK ("store_credit_transaction"."amount" <> 0),
	CONSTRAINT "store_credit_transaction_balance" CHECK ("store_credit_transaction"."balance_after_amount" >= 0),
	CONSTRAINT "store_credit_transaction_lot" CHECK ("store_credit_transaction"."lot_remaining_amount" IS NULL OR ("store_credit_transaction"."lot_remaining_amount" >= 0 AND "store_credit_transaction"."lot_remaining_amount" <= "store_credit_transaction"."amount")),
	CONSTRAINT "store_credit_transaction_note" CHECK (char_length("store_credit_transaction"."note") <= 1000 AND char_length("store_credit_transaction"."customer_visible_note") <= 200),
	CONSTRAINT "store_credit_transaction_reason" CHECK (char_length("store_credit_transaction"."reason_code") <= 64)
);
--> statement-breakpoint
ALTER TABLE "store_credit_transaction" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "voucher" (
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
	"description" jsonb,
	"type" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"end_reason" text,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"source" text DEFAULT 'manual' NOT NULL,
	"code_mode" text DEFAULT 'shared' NOT NULL,
	"reward_value_type" text,
	"reward_value" numeric(19, 4),
	"item_application" text DEFAULT 'eligible_subtotal' NOT NULL,
	"max_discounted_units" integer,
	"applicability_predicate" jsonb,
	"gift_variant_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"gift_quantity" integer DEFAULT 1 NOT NULL,
	"promotion_id" uuid,
	"shipping_country_codes" char(2)[] DEFAULT '{}'::char(2)[] NOT NULL,
	"shipping_method_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"usage_limit" integer,
	"usage_count" integer DEFAULT 0 NOT NULL,
	"default_code_max_uses" integer,
	"max_uses_per_customer" integer,
	"new_customers_only" boolean DEFAULT false NOT NULL,
	"staff_only" boolean DEFAULT false NOT NULL,
	"requires_login" boolean DEFAULT false NOT NULL,
	"min_quantity" integer,
	"eligible_customer_group_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"excluded_customer_group_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"eligible_segment_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"eligible_loyalty_tier_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"combines_with_catalogue" boolean DEFAULT true NOT NULL,
	"combines_with_line" boolean DEFAULT true NOT NULL,
	"combines_with_order_promotions" boolean DEFAULT true NOT NULL,
	"combines_with_other_vouchers" boolean DEFAULT false NOT NULL,
	"combines_with_shipping" boolean DEFAULT true NOT NULL,
	"exclude_discounted_items" boolean DEFAULT false NOT NULL,
	"exclude_price_list_items" boolean DEFAULT true NOT NULL,
	"budget_amounts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"budget_overflow" text DEFAULT 'cap' NOT NULL,
	"discount_totals" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"personal_code_settings" jsonb,
	"show_in_customer_wallet" boolean DEFAULT true NOT NULL,
	"external_reference" text,
	CONSTRAINT "voucher_name_length" CHECK (char_length("voucher"."name") BETWEEN 1 AND 250),
	CONSTRAINT "voucher_type_valid" CHECK ("type" IN ('entire_order','specific_items','shipping','free_gift','promotion')),
	CONSTRAINT "voucher_status_valid" CHECK ("status" IN ('draft','scheduled','active','paused','ended','archived')),
	CONSTRAINT "voucher_end_reason_valid" CHECK ("voucher"."end_reason" IS NULL OR "end_reason" IN ('schedule','manual','budget_exhausted','redemption_limit_reached')),
	CONSTRAINT "voucher_window" CHECK ("voucher"."ends_at" IS NULL OR "voucher"."starts_at" IS NULL OR "voucher"."ends_at" > "voucher"."starts_at"),
	CONSTRAINT "voucher_source_valid" CHECK ("source" IN ('manual','automation','loyalty','referral','api','import')),
	CONSTRAINT "voucher_code_mode" CHECK ("voucher"."code_mode" IN ('shared','unique')),
	CONSTRAINT "voucher_item_application" CHECK ("voucher"."item_application" IN ('each_unit','eligible_subtotal','cheapest_unit')),
	CONSTRAINT "voucher_priority_range" CHECK ("voucher"."priority" BETWEEN 0 AND 1000),
	CONSTRAINT "voucher_overflow_valid" CHECK ("voucher"."budget_overflow" IN ('cap','skip')),
	CONSTRAINT "voucher_promotion_link" CHECK (("voucher"."type" = 'promotion') = ("voucher"."promotion_id" IS NOT NULL)),
	CONSTRAINT "voucher_usage_count" CHECK ("voucher"."usage_count" >= 0),
	CONSTRAINT "voucher_gift_quantity" CHECK ("voucher"."gift_quantity" BETWEEN 1 AND 10),
	CONSTRAINT "voucher_limits_positive" CHECK (coalesce("voucher"."usage_limit", 1) >= 1 AND coalesce("voucher"."default_code_max_uses", 1) >= 1 AND coalesce("voucher"."max_uses_per_customer", 1) >= 1 AND coalesce("voucher"."min_quantity", 1) >= 1 AND coalesce("voucher"."max_discounted_units", 1) >= 1)
);
--> statement-breakpoint
ALTER TABLE "voucher" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "voucher_applicability" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"voucher_id" uuid NOT NULL,
	"mode" text DEFAULT 'include' NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"include_descendants" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voucher_applicability_mode" CHECK ("voucher_applicability"."mode" IN ('include','exclude')),
	CONSTRAINT "voucher_applicability_entity" CHECK ("voucher_applicability"."entity_type" IN ('product','variant','category','collection','brand','product_type','tag'))
);
--> statement-breakpoint
ALTER TABLE "voucher_applicability" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "voucher_channel_listing" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"voucher_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"currency" char(3) NOT NULL,
	"reward_value" numeric(19, 4),
	"max_discount_amount" numeric(19, 4),
	"min_spent_amount" numeric(19, 4),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voucher_channel_listing_voucher_id_channel_id_pk" PRIMARY KEY("voucher_id","channel_id"),
	CONSTRAINT "voucher_channel_listing_cap" CHECK ("voucher_channel_listing"."max_discount_amount" IS NULL OR "voucher_channel_listing"."max_discount_amount" > 0),
	CONSTRAINT "voucher_channel_listing_min" CHECK ("voucher_channel_listing"."min_spent_amount" IS NULL OR "voucher_channel_listing"."min_spent_amount" >= 0)
);
--> statement-breakpoint
ALTER TABLE "voucher_channel_listing" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "voucher_code" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"voucher_id" uuid NOT NULL,
	"code" "citext" NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"max_uses" integer,
	"use_count" integer DEFAULT 0 NOT NULL,
	"assigned_customer_id" uuid,
	"assigned_email" "citext",
	"issued_source" text DEFAULT 'manual' NOT NULL,
	"issued_by_type" text,
	"issued_by_id" uuid,
	"issue_reference" text,
	"batch_id" uuid,
	"starts_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"first_used_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"deactivated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "voucher_code_format" CHECK (char_length("voucher_code"."code"::text) BETWEEN 4 AND 64 AND "voucher_code"."code"::text ~ '^[A-Za-z0-9_-]+$'),
	CONSTRAINT "voucher_code_max_uses" CHECK ("voucher_code"."max_uses" IS NULL OR "voucher_code"."max_uses" >= 1),
	CONSTRAINT "voucher_code_use_count" CHECK ("voucher_code"."use_count" >= 0),
	CONSTRAINT "voucher_code_source" CHECK ("issued_source" IN ('manual','generated','imported','api','automation','loyalty','referral')),
	CONSTRAINT "voucher_code_issue_reference" CHECK (char_length("voucher_code"."issue_reference") <= 128)
);
--> statement-breakpoint
ALTER TABLE "voucher_code" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "voucher_redemption" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"voucher_id" uuid NOT NULL,
	"voucher_code_id" uuid NOT NULL,
	"code" text NOT NULL,
	"channel_id" uuid NOT NULL,
	"currency" char(3) NOT NULL,
	"checkout_id" uuid,
	"order_id" uuid,
	"customer_id" uuid,
	"customer_email" "citext",
	"discount_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'reserved' NOT NULL,
	"reserved_until" timestamp with time zone,
	"redeemed_at" timestamp with time zone,
	"released_at" timestamp with time zone,
	"release_reason" text,
	"is_draft_order" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voucher_redemption_amount" CHECK ("voucher_redemption"."discount_amount" >= 0),
	CONSTRAINT "voucher_redemption_status" CHECK ("status" IN ('reserved','redeemed','released')),
	CONSTRAINT "voucher_redemption_reason" CHECK ("voucher_redemption"."release_reason" IS NULL OR "release_reason" IN ('checkout_expired','discount_removed','order_cancelled','order_expired','payment_failed','manual','draft_deleted'))
);
--> statement-breakpoint
ALTER TABLE "voucher_redemption" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "discount_code_batch" ADD CONSTRAINT "discount_code_batch_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_code_batch" ADD CONSTRAINT "discount_code_batch_voucher_id_voucher_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."voucher"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_code_batch" ADD CONSTRAINT "discount_code_batch_source_asset_id_asset_id_fk" FOREIGN KEY ("source_asset_id") REFERENCES "public"."asset"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_code_batch" ADD CONSTRAINT "discount_code_batch_error_report_asset_id_asset_id_fk" FOREIGN KEY ("error_report_asset_id") REFERENCES "public"."asset"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_daily_stat" ADD CONSTRAINT "discount_daily_stat_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_daily_stat" ADD CONSTRAINT "discount_daily_stat_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_settings" ADD CONSTRAINT "discount_settings_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gift_card" ADD CONSTRAINT "gift_card_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gift_card" ADD CONSTRAINT "gift_card_source_variant_id_product_variant_id_fk" FOREIGN KEY ("source_variant_id") REFERENCES "public"."product_variant"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gift_card" ADD CONSTRAINT "gift_card_bought_in_channel_id_channel_id_fk" FOREIGN KEY ("bought_in_channel_id") REFERENCES "public"."channel"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gift_card" ADD CONSTRAINT "gift_card_issued_to_customer_id_customer_id_fk" FOREIGN KEY ("issued_to_customer_id") REFERENCES "public"."customer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gift_card" ADD CONSTRAINT "gift_card_batch_id_discount_code_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."discount_code_batch"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gift_card_event" ADD CONSTRAINT "gift_card_event_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gift_card_event" ADD CONSTRAINT "gift_card_event_gift_card_id_gift_card_id_fk" FOREIGN KEY ("gift_card_id") REFERENCES "public"."gift_card"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gift_card_tag" ADD CONSTRAINT "gift_card_tag_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gift_card_tag" ADD CONSTRAINT "gift_card_tag_gift_card_id_gift_card_id_fk" FOREIGN KEY ("gift_card_id") REFERENCES "public"."gift_card"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion" ADD CONSTRAINT "promotion_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_bundle_group" ADD CONSTRAINT "promotion_bundle_group_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_bundle_group" ADD CONSTRAINT "promotion_bundle_group_promotion_rule_id_promotion_rule_id_fk" FOREIGN KEY ("promotion_rule_id") REFERENCES "public"."promotion_rule"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_redemption" ADD CONSTRAINT "promotion_redemption_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_redemption" ADD CONSTRAINT "promotion_redemption_promotion_id_promotion_id_fk" FOREIGN KEY ("promotion_id") REFERENCES "public"."promotion"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_redemption" ADD CONSTRAINT "promotion_redemption_promotion_rule_id_promotion_rule_id_fk" FOREIGN KEY ("promotion_rule_id") REFERENCES "public"."promotion_rule"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_redemption" ADD CONSTRAINT "promotion_redemption_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_redemption" ADD CONSTRAINT "promotion_redemption_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_rule" ADD CONSTRAINT "promotion_rule_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_rule" ADD CONSTRAINT "promotion_rule_promotion_id_promotion_id_fk" FOREIGN KEY ("promotion_id") REFERENCES "public"."promotion"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_rule_channel" ADD CONSTRAINT "promotion_rule_channel_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_rule_channel" ADD CONSTRAINT "promotion_rule_channel_promotion_rule_id_promotion_rule_id_fk" FOREIGN KEY ("promotion_rule_id") REFERENCES "public"."promotion_rule"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_rule_channel" ADD CONSTRAINT "promotion_rule_channel_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_rule_variant" ADD CONSTRAINT "promotion_rule_variant_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_rule_variant" ADD CONSTRAINT "promotion_rule_variant_promotion_rule_id_promotion_rule_id_fk" FOREIGN KEY ("promotion_rule_id") REFERENCES "public"."promotion_rule"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_rule_variant" ADD CONSTRAINT "promotion_rule_variant_bundle_group_id_promotion_bundle_group_id_fk" FOREIGN KEY ("bundle_group_id") REFERENCES "public"."promotion_bundle_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_rule_variant" ADD CONSTRAINT "promotion_rule_variant_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_rule_variant" ADD CONSTRAINT "promotion_rule_variant_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_rule_variant" ADD CONSTRAINT "promotion_rule_variant_promotion_id_promotion_id_fk" FOREIGN KEY ("promotion_id") REFERENCES "public"."promotion"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_translation" ADD CONSTRAINT "promotion_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_translation" ADD CONSTRAINT "promotion_translation_promotion_id_promotion_id_fk" FOREIGN KEY ("promotion_id") REFERENCES "public"."promotion"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_credit_account" ADD CONSTRAINT "store_credit_account_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_credit_account" ADD CONSTRAINT "store_credit_account_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_credit_transaction" ADD CONSTRAINT "store_credit_transaction_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_credit_transaction" ADD CONSTRAINT "store_credit_transaction_account_id_store_credit_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."store_credit_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_credit_transaction" ADD CONSTRAINT "store_credit_transaction_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_credit_transaction" ADD CONSTRAINT "store_credit_transaction_gift_card_id_gift_card_id_fk" FOREIGN KEY ("gift_card_id") REFERENCES "public"."gift_card"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher" ADD CONSTRAINT "voucher_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher" ADD CONSTRAINT "voucher_promotion_id_promotion_id_fk" FOREIGN KEY ("promotion_id") REFERENCES "public"."promotion"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_applicability" ADD CONSTRAINT "voucher_applicability_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_applicability" ADD CONSTRAINT "voucher_applicability_voucher_id_voucher_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."voucher"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_channel_listing" ADD CONSTRAINT "voucher_channel_listing_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_channel_listing" ADD CONSTRAINT "voucher_channel_listing_voucher_id_voucher_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."voucher"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_channel_listing" ADD CONSTRAINT "voucher_channel_listing_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_code" ADD CONSTRAINT "voucher_code_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_code" ADD CONSTRAINT "voucher_code_voucher_id_voucher_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."voucher"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_code" ADD CONSTRAINT "voucher_code_assigned_customer_id_customer_id_fk" FOREIGN KEY ("assigned_customer_id") REFERENCES "public"."customer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_code" ADD CONSTRAINT "voucher_code_batch_id_discount_code_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."discount_code_batch"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_redemption" ADD CONSTRAINT "voucher_redemption_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_redemption" ADD CONSTRAINT "voucher_redemption_voucher_id_voucher_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."voucher"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_redemption" ADD CONSTRAINT "voucher_redemption_voucher_code_id_voucher_code_id_fk" FOREIGN KEY ("voucher_code_id") REFERENCES "public"."voucher_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_redemption" ADD CONSTRAINT "voucher_redemption_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_redemption" ADD CONSTRAINT "voucher_redemption_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_discount_code_batch_voucher" ON "discount_code_batch" USING btree ("environment_id","voucher_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ix_discount_code_batch_status" ON "discount_code_batch" USING btree ("environment_id","target","status");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_gift_card_code" ON "gift_card" USING btree ("environment_id","code_hash");--> statement-breakpoint
CREATE INDEX "ix_gift_card_last4" ON "gift_card" USING btree ("environment_id","code_last4");--> statement-breakpoint
CREATE INDEX "ix_gift_card_status_expiry" ON "gift_card" USING btree ("environment_id","status","expires_at");--> statement-breakpoint
CREATE INDEX "ix_gift_card_customer" ON "gift_card" USING btree ("environment_id","issued_to_customer_id");--> statement-breakpoint
CREATE INDEX "ix_gift_card_issued_email" ON "gift_card" USING btree ("environment_id","issued_to_email");--> statement-breakpoint
CREATE INDEX "ix_gift_card_recipient" ON "gift_card" USING btree ("environment_id","recipient_email");--> statement-breakpoint
CREATE INDEX "ix_gift_card_order" ON "gift_card" USING btree ("environment_id","source_order_id");--> statement-breakpoint
CREATE INDEX "ix_gift_card_delivery" ON "gift_card" USING btree ("environment_id","delivery_status","send_at") WHERE "gift_card"."delivery_status" = 'scheduled';--> statement-breakpoint
CREATE INDEX "ix_gift_card_liability" ON "gift_card" USING btree ("environment_id","currency","status");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_gift_card_extref" ON "gift_card" USING btree ("environment_id","external_reference") WHERE "gift_card"."external_reference" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_gift_card_event_idempotency" ON "gift_card_event" USING btree ("environment_id","gift_card_id","idempotency_key") WHERE "gift_card_event"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_gift_card_event_card" ON "gift_card_event" USING btree ("environment_id","gift_card_id","occurred_at");--> statement-breakpoint
CREATE INDEX "ix_gift_card_event_order" ON "gift_card_event" USING btree ("environment_id","order_id");--> statement-breakpoint
CREATE INDEX "ix_gift_card_tag_name" ON "gift_card_tag" USING btree ("environment_id","name");--> statement-breakpoint
CREATE INDEX "ix_promotion_status_start" ON "promotion" USING btree ("environment_id","status","starts_at");--> statement-breakpoint
CREATE INDEX "ix_promotion_status_end" ON "promotion" USING btree ("environment_id","status","ends_at");--> statement-breakpoint
CREATE INDEX "ix_promotion_type_status" ON "promotion" USING btree ("environment_id","type","status");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_promotion_extref" ON "promotion" USING btree ("environment_id","external_reference") WHERE "promotion"."external_reference" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_promotion_groups" ON "promotion" USING gin ("environment_id","eligible_customer_group_ids");--> statement-breakpoint
CREATE INDEX "ix_promotion_name_trgm" ON "promotion" USING gin ("environment_id","name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "ix_promotion_bundle_group_order" ON "promotion_bundle_group" USING btree ("environment_id","promotion_rule_id","sort_order");--> statement-breakpoint
CREATE INDEX "ix_promotion_redemption_status" ON "promotion_redemption" USING btree ("environment_id","promotion_id","status");--> statement-breakpoint
CREATE INDEX "ix_promotion_redemption_customer" ON "promotion_redemption" USING btree ("environment_id","promotion_id","customer_id") WHERE "promotion_redemption"."status" <> 'released';--> statement-breakpoint
CREATE INDEX "ix_promotion_redemption_email" ON "promotion_redemption" USING btree ("environment_id","promotion_id","customer_email") WHERE "promotion_redemption"."status" <> 'released';--> statement-breakpoint
CREATE INDEX "ix_promotion_redemption_checkout" ON "promotion_redemption" USING btree ("environment_id","checkout_id");--> statement-breakpoint
CREATE INDEX "ix_promotion_redemption_order" ON "promotion_redemption" USING btree ("environment_id","order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_promotion_redemption_reserved" ON "promotion_redemption" USING btree ("environment_id","promotion_id","checkout_id") WHERE "promotion_redemption"."status" = 'reserved';--> statement-breakpoint
CREATE INDEX "ix_promotion_rule_order" ON "promotion_rule" USING btree ("environment_id","promotion_id","sort_order");--> statement-breakpoint
CREATE INDEX "ix_promotion_rule_channel" ON "promotion_rule_channel" USING btree ("environment_id","channel_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_promotion_rule_variant" ON "promotion_rule_variant" USING btree ("environment_id","promotion_rule_id",coalesce("bundle_group_id", '00000000-0000-0000-0000-000000000000'::uuid),"variant_id");--> statement-breakpoint
CREATE INDEX "ix_promotion_rule_variant_variant" ON "promotion_rule_variant" USING btree ("environment_id","variant_id");--> statement-breakpoint
CREATE INDEX "ix_promotion_rule_variant_product" ON "promotion_rule_variant" USING btree ("environment_id","product_id");--> statement-breakpoint
CREATE INDEX "ix_promotion_rule_variant_promotion" ON "promotion_rule_variant" USING btree ("environment_id","promotion_id");--> statement-breakpoint
CREATE INDEX "ix_promotion_translation_locale" ON "promotion_translation" USING btree ("environment_id","locale");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_store_credit_account" ON "store_credit_account" USING btree ("environment_id","customer_id","currency");--> statement-breakpoint
CREATE INDEX "ix_store_credit_account_status" ON "store_credit_account" USING btree ("environment_id","status");--> statement-breakpoint
CREATE INDEX "ix_store_credit_account_expiry" ON "store_credit_account" USING btree ("environment_id","next_expiry_at") WHERE "store_credit_account"."balance_amount" > 0;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_store_credit_transaction_idempotency" ON "store_credit_transaction" USING btree ("environment_id","account_id","idempotency_key") WHERE "store_credit_transaction"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_store_credit_transaction_account" ON "store_credit_transaction" USING btree ("environment_id","account_id","occurred_at");--> statement-breakpoint
CREATE INDEX "ix_store_credit_transaction_lots" ON "store_credit_transaction" USING btree ("environment_id","account_id","lot_expires_at") WHERE "store_credit_transaction"."type" = 'credit' AND "store_credit_transaction"."lot_remaining_amount" > 0;--> statement-breakpoint
CREATE INDEX "ix_store_credit_transaction_order" ON "store_credit_transaction" USING btree ("environment_id","order_id");--> statement-breakpoint
CREATE INDEX "ix_voucher_status_end" ON "voucher" USING btree ("environment_id","status","ends_at");--> statement-breakpoint
CREATE INDEX "ix_voucher_type" ON "voucher" USING btree ("environment_id","type");--> statement-breakpoint
CREATE INDEX "ix_voucher_promotion" ON "voucher" USING btree ("environment_id","promotion_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_voucher_extref" ON "voucher" USING btree ("environment_id","external_reference") WHERE "voucher"."external_reference" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_voucher_name_trgm" ON "voucher" USING gin ("environment_id","name" gin_trgm_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "ux_voucher_applicability" ON "voucher_applicability" USING btree ("environment_id","voucher_id","mode","entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "ix_voucher_applicability_entity" ON "voucher_applicability" USING btree ("environment_id","entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "ix_voucher_channel_listing_channel" ON "voucher_channel_listing" USING btree ("environment_id","channel_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_voucher_code" ON "voucher_code" USING btree ("environment_id",upper("code"::text));--> statement-breakpoint
CREATE UNIQUE INDEX "ux_voucher_code_issue_ref" ON "voucher_code" USING btree ("environment_id","voucher_id","issue_reference") WHERE "voucher_code"."issue_reference" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_voucher_code_voucher" ON "voucher_code" USING btree ("environment_id","voucher_id","is_active");--> statement-breakpoint
CREATE INDEX "ix_voucher_code_customer" ON "voucher_code" USING btree ("environment_id","assigned_customer_id");--> statement-breakpoint
CREATE INDEX "ix_voucher_code_email" ON "voucher_code" USING btree ("environment_id","assigned_email");--> statement-breakpoint
CREATE INDEX "ix_voucher_code_batch" ON "voucher_code" USING btree ("environment_id","batch_id");--> statement-breakpoint
CREATE INDEX "ix_voucher_redemption_voucher" ON "voucher_redemption" USING btree ("environment_id","voucher_id","status");--> statement-breakpoint
CREATE INDEX "ix_voucher_redemption_code" ON "voucher_redemption" USING btree ("environment_id","voucher_code_id","status");--> statement-breakpoint
CREATE INDEX "ix_voucher_redemption_customer" ON "voucher_redemption" USING btree ("environment_id","voucher_id","customer_id") WHERE "voucher_redemption"."status" <> 'released';--> statement-breakpoint
CREATE INDEX "ix_voucher_redemption_email" ON "voucher_redemption" USING btree ("environment_id","voucher_id","customer_email") WHERE "voucher_redemption"."status" <> 'released';--> statement-breakpoint
CREATE INDEX "ix_voucher_redemption_order" ON "voucher_redemption" USING btree ("environment_id","order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_voucher_redemption_reserved" ON "voucher_redemption" USING btree ("environment_id","voucher_code_id","checkout_id") WHERE "voucher_redemption"."status" = 'reserved';--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "discount_code_batch" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "discount_daily_stat" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "discount_settings" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "gift_card" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "gift_card_event" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "gift_card_tag" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "promotion" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "promotion_bundle_group" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "promotion_redemption" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "promotion_rule" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "promotion_rule_channel" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "promotion_rule_variant" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "promotion_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "store_credit_account" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "store_credit_transaction" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "voucher" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "voucher_applicability" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "voucher_channel_listing" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "voucher_code" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "voucher_redemption" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));