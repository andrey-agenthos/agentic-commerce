CREATE TABLE "analytics_daily_product" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"local_date" date NOT NULL,
	"channel_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"variant_id" uuid,
	"currency" char(3) NOT NULL,
	"views" integer DEFAULT 0 NOT NULL,
	"viewer_sessions" integer DEFAULT 0 NOT NULL,
	"list_impressions" integer DEFAULT 0 NOT NULL,
	"search_clicks" integer DEFAULT 0 NOT NULL,
	"recommendation_clicks" integer DEFAULT 0 NOT NULL,
	"add_to_cart_events" integer DEFAULT 0 NOT NULL,
	"add_to_cart_units" integer DEFAULT 0 NOT NULL,
	"remove_from_cart_units" integer DEFAULT 0 NOT NULL,
	"wishlist_adds" integer DEFAULT 0 NOT NULL,
	"orders_count" integer DEFAULT 0 NOT NULL,
	"units_sold" integer DEFAULT 0 NOT NULL,
	"units_returned" integer DEFAULT 0 NOT NULL,
	"gross_sales" numeric(19, 4) DEFAULT 0 NOT NULL,
	"discounts" numeric(19, 4) DEFAULT 0 NOT NULL,
	"returns" numeric(19, 4) DEFAULT 0 NOT NULL,
	"net_sales" numeric(19, 4) DEFAULT 0 NOT NULL,
	"cost_of_goods" numeric(19, 4) DEFAULT 0 NOT NULL,
	"out_of_stock_minutes" integer DEFAULT 0 NOT NULL,
	"is_out_of_stock_eod" boolean,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "adp_out_of_stock_minutes" CHECK ("analytics_daily_product"."out_of_stock_minutes" between 0 and 1440)
);
--> statement-breakpoint
ALTER TABLE "analytics_daily_product" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "analytics_sales_ledger" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"kind" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"local_date" date NOT NULL,
	"order_local_date" date NOT NULL,
	"order_id" uuid NOT NULL,
	"order_line_id" uuid,
	"source_ref_type" text NOT NULL,
	"source_ref_id" uuid,
	"source_event_id" uuid,
	"channel_id" uuid NOT NULL,
	"currency" char(3) NOT NULL,
	"variant_id" uuid,
	"product_id" uuid,
	"sku" text,
	"is_gift_card" boolean DEFAULT false NOT NULL,
	"is_free_gift" boolean DEFAULT false NOT NULL,
	"bundle_parent_line_id" uuid,
	"quantity" integer DEFAULT 0 NOT NULL,
	"gross_sales" numeric(19, 4) DEFAULT 0 NOT NULL,
	"discounts" numeric(19, 4) DEFAULT 0 NOT NULL,
	"returns" numeric(19, 4) DEFAULT 0 NOT NULL,
	"net_sales" numeric(19, 4) DEFAULT 0 NOT NULL,
	"shipping" numeric(19, 4) DEFAULT 0 NOT NULL,
	"taxes" numeric(19, 4) DEFAULT 0 NOT NULL,
	"total_sales" numeric(19, 4) DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asl_kind_enum" CHECK ("analytics_sales_ledger"."kind" in ('placed', 'edited', 'cancelled', 'returned', 'refund_adjustment', 'shipping_refund', 'correction')),
	CONSTRAINT "asl_source_ref_type_enum" CHECK ("analytics_sales_ledger"."source_ref_type" in ('order', 'order_edit', 'order_refund', 'order_return', 'cancellation', 'recompute')),
	CONSTRAINT "asl_returns_nonnegative" CHECK ("analytics_sales_ledger"."returns" >= 0)
);
--> statement-breakpoint
ALTER TABLE "analytics_sales_ledger" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "merchandising_settings" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"relation_types" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reason_labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"origin_weights" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"copurchase" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"coview" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ai" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"feedback" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"attribution" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"post_purchase" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cart_nudges" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"request_log_sample_rate" numeric(4, 3) DEFAULT '0.1' NOT NULL,
	"default_cache_ttl_seconds" integer DEFAULT 300 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_type" text,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "merchandising_settings_environment_id_pk" PRIMARY KEY("environment_id"),
	CONSTRAINT "merchandising_settings_sample_rate" CHECK ("merchandising_settings"."request_log_sample_rate" between 0 and 1)
);
--> statement-breakpoint
ALTER TABLE "merchandising_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "product_relation" (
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
	"source_product_id" uuid NOT NULL,
	"source_variant_id" uuid,
	"target_product_id" uuid NOT NULL,
	"target_variant_id" uuid,
	"relation_type" text NOT NULL,
	"origin" text NOT NULL,
	"origin_detail" text NOT NULL,
	"origin_scores" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text NOT NULL,
	"score" numeric(7, 6) DEFAULT '0' NOT NULL,
	"confidence" numeric(5, 4),
	"sort_order" integer,
	"is_pinned" boolean DEFAULT false NOT NULL,
	"reason_code" text,
	"reason_params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reason_text" text,
	"rule_id" uuid,
	"job_run_id" uuid,
	"inverse_relation_id" uuid,
	"channel_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"valid_from" timestamp with time zone,
	"valid_until" timestamp with time zone,
	"suggested_quantity" integer,
	"reviewed_by_type" text,
	"reviewed_by_id" uuid,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	"rejection_reason_code" text,
	"source_fingerprint" text,
	"impressions_30d" integer DEFAULT 0 NOT NULL,
	"clicks_30d" integer DEFAULT 0 NOT NULL,
	"add_to_carts_30d" integer DEFAULT 0 NOT NULL,
	"purchases_30d" integer DEFAULT 0 NOT NULL,
	"performance_factor" numeric(6, 4) DEFAULT '1' NOT NULL,
	CONSTRAINT "product_relation_type" CHECK ("product_relation"."relation_type" in ('complementary', 'accessory', 'add_on', 'spare_part', 'cross_sell', 'upsell', 'alternative', 'replacement', 'frequently_bought_together')),
	CONSTRAINT "product_relation_origin" CHECK ("product_relation"."origin" in ('manual', 'rule', 'algorithm', 'ai')),
	CONSTRAINT "product_relation_origin_detail" CHECK ("product_relation"."origin_detail" in ('manual', 'import', 'api', 'rule', 'copurchase', 'coview', 'embedding_similarity', 'llm', 'inverse')),
	CONSTRAINT "product_relation_status" CHECK ("product_relation"."status" in ('active', 'suggested', 'rejected')),
	CONSTRAINT "product_relation_reason_code" CHECK ("product_relation"."reason_code" is null or "product_relation"."reason_code" in ('completes_the_look', 'color_match', 'same_collection', 'same_brand', 'size_compatible', 'compatible_with', 'frequently_bought_together', 'customers_also_viewed', 'upgrade', 'premium_version', 'newer_model', 'refill', 'protection', 'service', 'similar_style', 'merchant_pick', 'ai_suggested')),
	CONSTRAINT "product_relation_rejection_reason" CHECK ("product_relation"."rejection_reason_code" is null or "product_relation"."rejection_reason_code" in ('not_complementary', 'wrong_style', 'wrong_size_or_fit', 'out_of_range_price', 'substitute_not_complement', 'low_quality', 'other')),
	CONSTRAINT "product_relation_score" CHECK ("product_relation"."score" between 0 and 1),
	CONSTRAINT "product_relation_confidence" CHECK ("product_relation"."confidence" is null or "product_relation"."confidence" between 0 and 1),
	CONSTRAINT "product_relation_sort" CHECK ("product_relation"."sort_order" is null or "product_relation"."sort_order" >= 0),
	CONSTRAINT "product_relation_quantity" CHECK ("product_relation"."suggested_quantity" is null or "product_relation"."suggested_quantity" between 1 and 20),
	CONSTRAINT "product_relation_validity" CHECK ("product_relation"."valid_from" is null or "product_relation"."valid_until" is null or "product_relation"."valid_until" > "product_relation"."valid_from"),
	CONSTRAINT "product_relation_self" CHECK ("product_relation"."source_product_id" <> "product_relation"."target_product_id" or "product_relation"."relation_type" = 'upsell'),
	CONSTRAINT "product_relation_reason_text" CHECK (char_length("product_relation"."reason_text") <= 500),
	CONSTRAINT "product_relation_review_note" CHECK (char_length("product_relation"."review_note") <= 500),
	CONSTRAINT "product_relation_performance" CHECK ("product_relation"."performance_factor" between 0.5 and 1.5)
);
--> statement-breakpoint
ALTER TABLE "product_relation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "recommendation_placement" (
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
	"key" text NOT NULL,
	"name" text NOT NULL,
	"title" text,
	"subtitle" text,
	"surface" text NOT NULL,
	"context_type" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"relation_types" text[] NOT NULL,
	"strategy" jsonb NOT NULL,
	"filters" jsonb NOT NULL,
	"diversity" jsonb DEFAULT '{"max_per_category":2,"max_per_brand":3}'::jsonb NOT NULL,
	"min_items" smallint DEFAULT 1 NOT NULL,
	"max_items" smallint DEFAULT 8 NOT NULL,
	"include_bundle_offers" boolean DEFAULT true NOT NULL,
	"include_reason_labels" boolean DEFAULT true NOT NULL,
	"channel_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"experiment" jsonb,
	"cache_ttl_seconds" integer DEFAULT 300 NOT NULL,
	"attribution_click_days" smallint,
	"attribution_view_hours" smallint,
	CONSTRAINT "recommendation_placement_key" CHECK ("recommendation_placement"."key" ~ '^[a-z0-9_]{2,64}$'),
	CONSTRAINT "recommendation_placement_name" CHECK (char_length("recommendation_placement"."name") between 1 and 120),
	CONSTRAINT "recommendation_placement_title" CHECK (char_length("recommendation_placement"."title") <= 80),
	CONSTRAINT "recommendation_placement_subtitle" CHECK (char_length("recommendation_placement"."subtitle") <= 160),
	CONSTRAINT "recommendation_placement_surface" CHECK ("recommendation_placement"."surface" in ('pdp', 'cart', 'checkout', 'post_purchase', 'email', 'category', 'search', 'home', 'account', 'custom')),
	CONSTRAINT "recommendation_placement_context" CHECK ("recommendation_placement"."context_type" in ('product', 'cart', 'order', 'customer', 'none')),
	CONSTRAINT "recommendation_placement_status" CHECK ("recommendation_placement"."status" in ('active', 'paused')),
	CONSTRAINT "recommendation_placement_min" CHECK ("recommendation_placement"."min_items" between 0 and 50),
	CONSTRAINT "recommendation_placement_max" CHECK ("recommendation_placement"."max_items" between 1 and 50),
	CONSTRAINT "recommendation_placement_ttl" CHECK ("recommendation_placement"."cache_ttl_seconds" between 0 and 86400),
	CONSTRAINT "recommendation_placement_click_days" CHECK ("recommendation_placement"."attribution_click_days" is null or "recommendation_placement"."attribution_click_days" between 1 and 30),
	CONSTRAINT "recommendation_placement_view_hours" CHECK ("recommendation_placement"."attribution_view_hours" is null or "recommendation_placement"."attribution_view_hours" between 0 and 168)
);
--> statement-breakpoint
ALTER TABLE "recommendation_placement" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "recommendation_placement_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"recommendation_placement_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"title" text,
	"subtitle" text,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recommendation_placement_translation_pk" PRIMARY KEY("recommendation_placement_id","locale"),
	CONSTRAINT "recommendation_placement_translation_title" CHECK (char_length("recommendation_placement_translation"."title") <= 80),
	CONSTRAINT "recommendation_placement_translation_subtitle" CHECK (char_length("recommendation_placement_translation"."subtitle") <= 160)
);
--> statement-breakpoint
ALTER TABLE "recommendation_placement_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "search_index" (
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
	"kind" text NOT NULL,
	"channel_id" uuid,
	"locale" text NOT NULL,
	"alias" text NOT NULL,
	"physical_name" text NOT NULL,
	"index_version" integer NOT NULL,
	"engine" text NOT NULL,
	"integration_connection_id" uuid,
	"status" text DEFAULT 'building' NOT NULL,
	"reason" text NOT NULL,
	"schema_hash" text NOT NULL,
	"settings_hash" text NOT NULL,
	"expected_document_count" integer,
	"document_count" integer DEFAULT 0 NOT NULL,
	"progress_pct" numeric(5, 2) DEFAULT '0' NOT NULL,
	"build_cursor" uuid,
	"watermark_at" timestamp with time zone,
	"build_started_at" timestamp with time zone,
	"build_completed_at" timestamp with time zone,
	"promoted_at" timestamp with time zone,
	"retired_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"error" jsonb,
	"triggered_by_type" text,
	"triggered_by_id" uuid,
	CONSTRAINT "search_index_kind" CHECK ("search_index"."kind" in ('storefront_products','admin')),
	CONSTRAINT "search_index_status" CHECK ("search_index"."status" in ('building','catching_up','validating','live','retired','failed','deleted')),
	CONSTRAINT "search_index_reason" CHECK ("search_index"."reason" in ('initial','settings_change','schema_change','engine_change','manual','recovery','channel_added')),
	CONSTRAINT "search_index_version_min" CHECK ("search_index"."index_version" >= 1),
	CONSTRAINT "search_index_progress" CHECK ("search_index"."progress_pct" between 0 and 100),
	CONSTRAINT "search_index_channel_scope" CHECK (("search_index"."kind" = 'admin') = ("search_index"."channel_id" is null))
);
--> statement-breakpoint
ALTER TABLE "search_index" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "search_index_task" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"index_kind" text DEFAULT 'storefront_products' NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"channel_id" uuid,
	"operation" text NOT NULL,
	"not_before" timestamp with time zone DEFAULT now() NOT NULL,
	"priority" smallint DEFAULT 5 NOT NULL,
	"enqueued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_event_id" uuid,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"last_error" text,
	CONSTRAINT "search_index_task_priority" CHECK ("search_index_task"."priority" between 0 and 9),
	CONSTRAINT "search_index_task_entity" CHECK ("search_index_task"."entity_type" in ('product','variant','category','collection','brand','tag','attribute','channel')),
	CONSTRAINT "search_index_task_operation" CHECK ("search_index_task"."operation" in ('upsert','delete','partial_price','partial_stock','partial_rating','partial_popularity','fan_out'))
);
--> statement-breakpoint
ALTER TABLE "search_index_task" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "search_merchandising_rule" (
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
	"status" text DEFAULT 'draft' NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"trigger_type" text NOT NULL,
	"query_match" text,
	"queries" text[] DEFAULT '{}'::text[] NOT NULL,
	"category_id" uuid,
	"include_subcategories" boolean DEFAULT true NOT NULL,
	"collection_id" uuid,
	"brand_id" uuid,
	"channel_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"locales" text[] DEFAULT '{}'::text[] NOT NULL,
	"segment_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"actions" jsonb NOT NULL,
	"stop_processing" boolean DEFAULT false NOT NULL,
	"last_matched_at" timestamp with time zone,
	"match_count_30d" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "search_merch_rule_name_length" CHECK (char_length("search_merchandising_rule"."name") between 1 and 120),
	CONSTRAINT "search_merch_rule_description_length" CHECK (char_length("search_merchandising_rule"."description") <= 1000),
	CONSTRAINT "search_merch_rule_status" CHECK ("search_merchandising_rule"."status" in ('draft','active','paused','archived')),
	CONSTRAINT "search_merch_rule_priority_range" CHECK ("search_merchandising_rule"."priority" between 0 and 10000),
	CONSTRAINT "search_merch_rule_trigger" CHECK ("search_merchandising_rule"."trigger_type" in ('query','category','collection','brand','all_searches','all_browse')),
	CONSTRAINT "search_merch_rule_query_match" CHECK ("search_merchandising_rule"."query_match" is null or "search_merchandising_rule"."query_match" in ('exact','phrase','contains_any')),
	CONSTRAINT "search_merch_rule_queries_count" CHECK (cardinality("search_merchandising_rule"."queries") <= 100),
	CONSTRAINT "search_merch_rule_trigger_target" CHECK (("search_merchandising_rule"."trigger_type" <> 'query' or ("search_merchandising_rule"."query_match" is not null and cardinality("search_merchandising_rule"."queries") >= 1))
       and ("search_merchandising_rule"."trigger_type" <> 'category' or "search_merchandising_rule"."category_id" is not null)
       and ("search_merchandising_rule"."trigger_type" <> 'collection' or "search_merchandising_rule"."collection_id" is not null)
       and ("search_merchandising_rule"."trigger_type" <> 'brand' or "search_merchandising_rule"."brand_id" is not null)),
	CONSTRAINT "search_merch_rule_window" CHECK ("search_merchandising_rule"."starts_at" is null or "search_merchandising_rule"."ends_at" is null or "search_merchandising_rule"."ends_at" > "search_merchandising_rule"."starts_at")
);
--> statement-breakpoint
ALTER TABLE "search_merchandising_rule" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "search_redirect" (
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
	"queries" text[] NOT NULL,
	"match_type" text DEFAULT 'exact' NOT NULL,
	"channel_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"locales" text[] DEFAULT '{}'::text[] NOT NULL,
	"target_type" text NOT NULL,
	"target_id" uuid,
	"target_url" text,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"hit_count" bigint DEFAULT 0 NOT NULL,
	"last_hit_at" timestamp with time zone,
	CONSTRAINT "search_redirect_name_length" CHECK (char_length("search_redirect"."name") between 1 and 120),
	CONSTRAINT "search_redirect_queries_count" CHECK (cardinality("search_redirect"."queries") between 1 and 50),
	CONSTRAINT "search_redirect_match_type" CHECK ("search_redirect"."match_type" in ('exact','phrase')),
	CONSTRAINT "search_redirect_target_type" CHECK ("search_redirect"."target_type" in ('url','product','category','collection','brand','page')),
	CONSTRAINT "search_redirect_target" CHECK (("search_redirect"."target_type" = 'url' and "search_redirect"."target_url" is not null and "search_redirect"."target_id" is null)
       or ("search_redirect"."target_type" <> 'url' and "search_redirect"."target_id" is not null and "search_redirect"."target_url" is null)),
	CONSTRAINT "search_redirect_url_length" CHECK (char_length("search_redirect"."target_url") <= 2048),
	CONSTRAINT "search_redirect_window" CHECK ("search_redirect"."starts_at" is null or "search_redirect"."ends_at" is null or "search_redirect"."ends_at" > "search_redirect"."starts_at")
);
--> statement-breakpoint
ALTER TABLE "search_redirect" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "search_settings" (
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
	"channel_id" uuid,
	"engine" text,
	"integration_connection_id" uuid,
	"searchable_fields" jsonb,
	"facets" jsonb,
	"sort_options" jsonb,
	"ranking" jsonb,
	"typo_tolerance" jsonb,
	"stop_words" jsonb,
	"zero_results" jsonb,
	"suggestions" jsonb,
	"pagination" jsonb,
	"query_log" jsonb,
	"analyzer_overrides" jsonb,
	"settings_hash" text NOT NULL,
	"reindex_required" boolean DEFAULT false NOT NULL,
	CONSTRAINT "search_settings_engine_scope" CHECK (("search_settings"."channel_id" is null) = ("search_settings"."engine" is not null)),
	CONSTRAINT "search_settings_engine_value" CHECK ("search_settings"."engine" is null or "search_settings"."engine" in ('built_in','integration')),
	CONSTRAINT "search_settings_integration_required" CHECK ("search_settings"."engine" is distinct from 'integration' or "search_settings"."integration_connection_id" is not null),
	CONSTRAINT "search_settings_query_log_default_row" CHECK ("search_settings"."channel_id" is null or "search_settings"."query_log" is null)
);
--> statement-breakpoint
ALTER TABLE "search_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "search_synonym" (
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
	"locale" text,
	"type" text NOT NULL,
	"terms" text[],
	"input_terms" text[],
	"synonyms" text[],
	"is_enabled" boolean DEFAULT true NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"note" text,
	CONSTRAINT "search_synonym_type" CHECK ("search_synonym"."type" in ('equivalent','one_way')),
	CONSTRAINT "search_synonym_source" CHECK ("search_synonym"."source" in ('manual','import','suggestion','mcp')),
	CONSTRAINT "search_synonym_shape" CHECK (("search_synonym"."type" = 'equivalent' and cardinality("search_synonym"."terms") between 2 and 20
            and "search_synonym"."input_terms" is null and "search_synonym"."synonyms" is null)
       or ("search_synonym"."type" = 'one_way' and "search_synonym"."terms" is null
            and cardinality("search_synonym"."input_terms") between 1 and 10
            and cardinality("search_synonym"."synonyms") between 1 and 20)),
	CONSTRAINT "search_synonym_note_length" CHECK (char_length("search_synonym"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "search_synonym" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "search_engine_alias" (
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
	"alias" text NOT NULL,
	"index_name" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "search_engine_alias" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "search_engine_document" (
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
	"index_name" text NOT NULL,
	"doc_id" text NOT NULL,
	"doc" jsonb NOT NULL,
	"tsv" "tsvector" NOT NULL,
	"exact_tsv" "tsvector" NOT NULL,
	"autocomplete" text DEFAULT '' NOT NULL,
	"identifiers" text[] DEFAULT '{}'::text[] NOT NULL
);
--> statement-breakpoint
ALTER TABLE "search_engine_document" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "search_engine_index" (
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
	"schema" jsonb NOT NULL,
	"settings" jsonb NOT NULL,
	CONSTRAINT "search_engine_index_name_unique" UNIQUE("environment_id","name")
);
--> statement-breakpoint
ALTER TABLE "search_engine_index" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "product_rating_summary" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"review_count" integer DEFAULT 0 NOT NULL,
	"rating_sum" integer DEFAULT 0 NOT NULL,
	"rating_average" numeric(3, 2) DEFAULT '0' NOT NULL,
	"bayesian_average" numeric(4, 3) DEFAULT '0' NOT NULL,
	"count_1" integer DEFAULT 0 NOT NULL,
	"count_2" integer DEFAULT 0 NOT NULL,
	"count_3" integer DEFAULT 0 NOT NULL,
	"count_4" integer DEFAULT 0 NOT NULL,
	"count_5" integer DEFAULT 0 NOT NULL,
	"verified_count" integer DEFAULT 0 NOT NULL,
	"with_media_count" integer DEFAULT 0 NOT NULL,
	"with_text_count" integer DEFAULT 0 NOT NULL,
	"last_published_at" timestamp with time zone,
	"recomputed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_rating_summary_pk" PRIMARY KEY("environment_id","product_id"),
	CONSTRAINT "product_rating_summary_counts_valid" CHECK ("product_rating_summary"."review_count" >= 0 AND "product_rating_summary"."rating_sum" >= 0 AND "product_rating_summary"."count_1" >= 0 AND "product_rating_summary"."count_2" >= 0 AND "product_rating_summary"."count_3" >= 0 AND "product_rating_summary"."count_4" >= 0 AND "product_rating_summary"."count_5" >= 0)
);
--> statement-breakpoint
ALTER TABLE "product_rating_summary" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "product_review" (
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
	"product_id" uuid NOT NULL,
	"variant_id" uuid,
	"customer_id" uuid,
	"author_email" "citext",
	"author_name" text NOT NULL,
	"author_location" text,
	"order_line_id" uuid,
	"is_verified_purchase" boolean DEFAULT false NOT NULL,
	"rating" smallint NOT NULL,
	"title" text,
	"body" text,
	"locale" text NOT NULL,
	"channel_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"moderation_reason" text,
	"moderation_note" text,
	"auto_moderation" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"moderated_by_type" text,
	"moderated_by_id" uuid,
	"moderated_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"is_featured" boolean DEFAULT false NOT NULL,
	"is_incentivized" boolean DEFAULT false NOT NULL,
	"helpful_count" integer DEFAULT 0 NOT NULL,
	"not_helpful_count" integer DEFAULT 0 NOT NULL,
	"report_count" integer DEFAULT 0 NOT NULL,
	"media_count" smallint DEFAULT 0 NOT NULL,
	"content_hash" text NOT NULL,
	"source" text DEFAULT 'storefront' NOT NULL,
	"submitted_ip" "inet",
	"submitted_user_agent" text,
	"edited_at" timestamp with time zone,
	"author_erased" boolean DEFAULT false NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "product_review_rating_range" CHECK ("product_review"."rating" BETWEEN 1 AND 5),
	CONSTRAINT "product_review_author_name_length" CHECK (char_length("product_review"."author_name") BETWEEN 1 AND 100),
	CONSTRAINT "product_review_author_location_length" CHECK ("product_review"."author_location" IS NULL OR char_length("product_review"."author_location") <= 100),
	CONSTRAINT "product_review_title_length" CHECK ("product_review"."title" IS NULL OR char_length("product_review"."title") <= 150),
	CONSTRAINT "product_review_body_length" CHECK ("product_review"."body" IS NULL OR char_length("product_review"."body") <= 5000),
	CONSTRAINT "product_review_status_valid" CHECK ("product_review"."status" IN ('pending','published','rejected')),
	CONSTRAINT "product_review_reason_valid" CHECK ("product_review"."moderation_reason" IS NULL OR "product_review"."moderation_reason" IN ('profanity','spam','off_topic','personal_info','duplicate','fake','reported','low_rating_review','unverified','external_moderation','other')),
	CONSTRAINT "product_review_source_valid" CHECK ("product_review"."source" IN ('storefront','review_request','admin','import','app')),
	CONSTRAINT "product_review_counts_valid" CHECK ("product_review"."helpful_count" >= 0 AND "product_review"."not_helpful_count" >= 0 AND "product_review"."report_count" >= 0 AND "product_review"."media_count" BETWEEN 0 AND 7),
	CONSTRAINT "product_review_user_agent_length" CHECK ("product_review"."submitted_user_agent" IS NULL OR char_length("product_review"."submitted_user_agent") <= 512),
	CONSTRAINT "product_review_note_length" CHECK ("product_review"."moderation_note" IS NULL OR char_length("product_review"."moderation_note") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "product_review" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "review_media" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"review_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"alt_text" text,
	"sort" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_media_kind_valid" CHECK ("review_media"."kind" IN ('image','video')),
	CONSTRAINT "review_media_status_valid" CHECK ("review_media"."status" IN ('pending','approved','rejected')),
	CONSTRAINT "review_media_alt_length" CHECK ("review_media"."alt_text" IS NULL OR char_length("review_media"."alt_text") <= 250)
);
--> statement-breakpoint
ALTER TABLE "review_media" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "review_reply" (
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
	"review_id" uuid NOT NULL,
	"body" text NOT NULL,
	"author_display_name" text NOT NULL,
	"is_public" boolean DEFAULT true NOT NULL,
	"published_at" timestamp with time zone,
	"customer_notified_at" timestamp with time zone,
	CONSTRAINT "review_reply_body_length" CHECK (char_length("review_reply"."body") BETWEEN 1 AND 3000),
	CONSTRAINT "review_reply_author_length" CHECK (char_length("review_reply"."author_display_name") BETWEEN 1 AND 100)
);
--> statement-breakpoint
ALTER TABLE "review_reply" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "review_report" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"review_id" uuid NOT NULL,
	"reporter_key" text NOT NULL,
	"customer_id" uuid,
	"reason" text NOT NULL,
	"comment" text,
	"status" text DEFAULT 'open' NOT NULL,
	"resolved_by_type" text,
	"resolved_by_id" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_report_reason_valid" CHECK ("review_report"."reason" IN ('spam','offensive','off_topic','fake','personal_info','other')),
	CONSTRAINT "review_report_status_valid" CHECK ("review_report"."status" IN ('open','dismissed','upheld')),
	CONSTRAINT "review_report_comment_length" CHECK ("review_report"."comment" IS NULL OR char_length("review_report"."comment") <= 500)
);
--> statement-breakpoint
ALTER TABLE "review_report" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "review_settings" (
	"environment_id" uuid PRIMARY KEY DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"reviews_enabled" boolean DEFAULT true NOT NULL,
	"allow_guest_reviews" boolean DEFAULT false NOT NULL,
	"require_verified_purchase" boolean DEFAULT false NOT NULL,
	"verified_requires_fulfillment" boolean DEFAULT true NOT NULL,
	"verified_excludes_refunded" boolean DEFAULT true NOT NULL,
	"min_body_length" smallint DEFAULT 0 NOT NULL,
	"max_body_length" smallint DEFAULT 5000 NOT NULL,
	"require_title" boolean DEFAULT false NOT NULL,
	"allow_media" boolean DEFAULT true NOT NULL,
	"max_images" smallint DEFAULT 6 NOT NULL,
	"allow_video" boolean DEFAULT false NOT NULL,
	"max_video_seconds" smallint DEFAULT 60 NOT NULL,
	"auto_publish_mode" text DEFAULT 'rules' NOT NULL,
	"auto_publish_rules" jsonb DEFAULT '{"publish_if":{"match":"all","conditions":[{"field":"is_verified_purchase","op":"eq","value":true},{"field":"rating","op":"gte","value":4},{"field":"profanity_matched","op":"eq","value":false},{"field":"spam_score","op":"lt","value":0.5},{"field":"has_media","op":"eq","value":false}]},"always_hold_if_author_flagged":true}'::jsonb NOT NULL,
	"profanity_filter_enabled" boolean DEFAULT true NOT NULL,
	"profanity_custom_words" text[] DEFAULT '{}' NOT NULL,
	"profanity_allow_words" text[] DEFAULT '{}' NOT NULL,
	"profanity_action" text DEFAULT 'hold' NOT NULL,
	"spam_filter_enabled" boolean DEFAULT true NOT NULL,
	"spam_hold_threshold" numeric(3, 2) DEFAULT '0.50' NOT NULL,
	"spam_reject_threshold" numeric(3, 2) DEFAULT '0.90' NOT NULL,
	"external_moderation_enabled" boolean DEFAULT false NOT NULL,
	"report_auto_hide_threshold" smallint DEFAULT 3 NOT NULL,
	"allow_author_edit" boolean DEFAULT true NOT NULL,
	"edit_window_days" smallint DEFAULT 30 NOT NULL,
	"request_enabled" boolean DEFAULT true NOT NULL,
	"request_delay_days" smallint DEFAULT 7 NOT NULL,
	"request_fallback_days_after_fulfilled" smallint DEFAULT 14 NOT NULL,
	"request_token_ttl_days" smallint DEFAULT 60 NOT NULL,
	"request_max_products" smallint DEFAULT 5 NOT NULL,
	"structured_data_enabled" boolean DEFAULT true NOT NULL,
	"structured_data_min_reviews" smallint DEFAULT 1 NOT NULL,
	"structured_data_max_reviews" smallint DEFAULT 5 NOT NULL,
	"display_name_format" text DEFAULT 'first_name_last_initial' NOT NULL,
	"bayesian_prior_weight" smallint DEFAULT 10 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "review_settings_body_lengths" CHECK ("review_settings"."min_body_length" BETWEEN 0 AND 1000 AND "review_settings"."max_body_length" BETWEEN 100 AND 5000 AND "review_settings"."min_body_length" <= "review_settings"."max_body_length"),
	CONSTRAINT "review_settings_media_limits" CHECK ("review_settings"."max_images" BETWEEN 0 AND 10 AND "review_settings"."max_video_seconds" BETWEEN 5 AND 300),
	CONSTRAINT "review_settings_mode_valid" CHECK ("review_settings"."auto_publish_mode" IN ('never','always','rules')),
	CONSTRAINT "review_settings_profanity_action_valid" CHECK ("review_settings"."profanity_action" IN ('hold','reject','mask')),
	CONSTRAINT "review_settings_spam_thresholds" CHECK ("review_settings"."spam_hold_threshold" BETWEEN 0 AND 1 AND "review_settings"."spam_reject_threshold" BETWEEN "review_settings"."spam_hold_threshold" AND 1),
	CONSTRAINT "review_settings_display_name_valid" CHECK ("review_settings"."display_name_format" IN ('first_name_last_initial','first_name','full_name','anonymous')),
	CONSTRAINT "review_settings_request_limits" CHECK ("review_settings"."request_delay_days" BETWEEN 0 AND 90 AND "review_settings"."request_fallback_days_after_fulfilled" BETWEEN 0 AND 120 AND "review_settings"."request_token_ttl_days" BETWEEN 7 AND 365 AND "review_settings"."request_max_products" BETWEEN 1 AND 20),
	CONSTRAINT "review_settings_structured_limits" CHECK ("review_settings"."structured_data_min_reviews" BETWEEN 1 AND 100 AND "review_settings"."structured_data_max_reviews" BETWEEN 0 AND 20),
	CONSTRAINT "review_settings_misc_limits" CHECK ("review_settings"."report_auto_hide_threshold" BETWEEN 0 AND 100 AND "review_settings"."edit_window_days" BETWEEN 0 AND 365 AND "review_settings"."bayesian_prior_weight" BETWEEN 0 AND 1000)
);
--> statement-breakpoint
ALTER TABLE "review_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "review_vote" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"review_id" uuid NOT NULL,
	"voter_key" text NOT NULL,
	"customer_id" uuid,
	"value" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_vote_value_valid" CHECK ("review_vote"."value" IN ('helpful','not_helpful'))
);
--> statement-breakpoint
ALTER TABLE "review_vote" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "server_rate_per_second" integer;--> statement-breakpoint
ALTER TABLE "attribute" ADD COLUMN "badge_in_storefront" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "product_type_attribute" ADD COLUMN "is_key_spec" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "product_type_variant_attribute" ADD COLUMN "is_key_spec" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "analytics_daily_product" ADD CONSTRAINT "analytics_daily_product_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_sales_ledger" ADD CONSTRAINT "analytics_sales_ledger_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchandising_settings" ADD CONSTRAINT "merchandising_settings_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_relation" ADD CONSTRAINT "product_relation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_relation" ADD CONSTRAINT "product_relation_source_product_id_product_id_fk" FOREIGN KEY ("source_product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_relation" ADD CONSTRAINT "product_relation_source_variant_id_product_variant_id_fk" FOREIGN KEY ("source_variant_id") REFERENCES "public"."product_variant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_relation" ADD CONSTRAINT "product_relation_target_product_id_product_id_fk" FOREIGN KEY ("target_product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_relation" ADD CONSTRAINT "product_relation_target_variant_id_product_variant_id_fk" FOREIGN KEY ("target_variant_id") REFERENCES "public"."product_variant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_relation" ADD CONSTRAINT "product_relation_inverse_relation_id_product_relation_id_fk" FOREIGN KEY ("inverse_relation_id") REFERENCES "public"."product_relation"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendation_placement" ADD CONSTRAINT "recommendation_placement_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendation_placement_translation" ADD CONSTRAINT "recommendation_placement_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendation_placement_translation" ADD CONSTRAINT "recommendation_placement_translation_placement_fk" FOREIGN KEY ("recommendation_placement_id") REFERENCES "public"."recommendation_placement"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_index" ADD CONSTRAINT "search_index_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_index" ADD CONSTRAINT "search_index_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_index" ADD CONSTRAINT "search_index_integration_connection_id_integration_connection_id_fk" FOREIGN KEY ("integration_connection_id") REFERENCES "public"."integration_connection"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_index_task" ADD CONSTRAINT "search_index_task_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_merchandising_rule" ADD CONSTRAINT "search_merchandising_rule_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_merchandising_rule" ADD CONSTRAINT "search_merch_rule_category_fk" FOREIGN KEY ("category_id") REFERENCES "public"."category"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_merchandising_rule" ADD CONSTRAINT "search_merch_rule_collection_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_merchandising_rule" ADD CONSTRAINT "search_merch_rule_brand_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brand"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_redirect" ADD CONSTRAINT "search_redirect_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_settings" ADD CONSTRAINT "search_settings_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_settings" ADD CONSTRAINT "search_settings_channel_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_settings" ADD CONSTRAINT "search_settings_integration_fk" FOREIGN KEY ("integration_connection_id") REFERENCES "public"."integration_connection"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_synonym" ADD CONSTRAINT "search_synonym_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_engine_alias" ADD CONSTRAINT "search_engine_alias_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_engine_alias" ADD CONSTRAINT "search_engine_alias_index_fk" FOREIGN KEY ("environment_id","index_name") REFERENCES "public"."search_engine_index"("environment_id","name") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_engine_document" ADD CONSTRAINT "search_engine_document_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_engine_document" ADD CONSTRAINT "search_engine_document_index_fk" FOREIGN KEY ("environment_id","index_name") REFERENCES "public"."search_engine_index"("environment_id","name") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_engine_index" ADD CONSTRAINT "search_engine_index_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_rating_summary" ADD CONSTRAINT "product_rating_summary_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_rating_summary" ADD CONSTRAINT "product_rating_summary_product_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_review" ADD CONSTRAINT "product_review_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_review" ADD CONSTRAINT "product_review_product_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_review" ADD CONSTRAINT "product_review_variant_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_review" ADD CONSTRAINT "product_review_customer_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_review" ADD CONSTRAINT "product_review_order_line_fk" FOREIGN KEY ("order_line_id") REFERENCES "public"."order_line"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_review" ADD CONSTRAINT "product_review_channel_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_media" ADD CONSTRAINT "review_media_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_media" ADD CONSTRAINT "review_media_review_fk" FOREIGN KEY ("review_id") REFERENCES "public"."product_review"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_media" ADD CONSTRAINT "review_media_asset_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."asset"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_reply" ADD CONSTRAINT "review_reply_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_reply" ADD CONSTRAINT "review_reply_review_fk" FOREIGN KEY ("review_id") REFERENCES "public"."product_review"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_report" ADD CONSTRAINT "review_report_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_report" ADD CONSTRAINT "review_report_review_fk" FOREIGN KEY ("review_id") REFERENCES "public"."product_review"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_report" ADD CONSTRAINT "review_report_customer_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_settings" ADD CONSTRAINT "review_settings_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_vote" ADD CONSTRAINT "review_vote_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_vote" ADD CONSTRAINT "review_vote_review_fk" FOREIGN KEY ("review_id") REFERENCES "public"."product_review"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_vote" ADD CONSTRAINT "review_vote_customer_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_adp_grain" ON "analytics_daily_product" USING btree ("environment_id","local_date","channel_id","product_id",coalesce("variant_id", '00000000-0000-0000-0000-000000000000'::uuid));--> statement-breakpoint
CREATE INDEX "ix_adp_product" ON "analytics_daily_product" USING btree ("environment_id","product_id","local_date");--> statement-breakpoint
CREATE INDEX "ix_adp_channel_date" ON "analytics_daily_product" USING btree ("environment_id","channel_id","local_date");--> statement-breakpoint
CREATE INDEX "ix_asl_date_channel" ON "analytics_sales_ledger" USING btree ("environment_id","local_date","channel_id");--> statement-breakpoint
CREATE INDEX "ix_asl_order" ON "analytics_sales_ledger" USING btree ("environment_id","order_id");--> statement-breakpoint
CREATE INDEX "ix_asl_product" ON "analytics_sales_ledger" USING btree ("environment_id","product_id","local_date");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_asl_source" ON "analytics_sales_ledger" USING btree ("environment_id","source_event_id",coalesce("order_line_id", '00000000-0000-0000-0000-000000000000'::uuid),"kind");--> statement-breakpoint
CREATE UNIQUE INDEX "product_relation_edge_unique" ON "product_relation" USING btree ("environment_id","source_product_id",coalesce("source_variant_id", '00000000-0000-0000-0000-000000000000'::uuid),"target_product_id",coalesce("target_variant_id", '00000000-0000-0000-0000-000000000000'::uuid),"relation_type");--> statement-breakpoint
CREATE INDEX "product_relation_read_idx" ON "product_relation" USING btree ("environment_id","source_product_id","relation_type","status","is_pinned" DESC,"sort_order","score" DESC);--> statement-breakpoint
CREATE INDEX "product_relation_target_idx" ON "product_relation" USING btree ("environment_id","target_product_id");--> statement-breakpoint
CREATE INDEX "product_relation_inbox_idx" ON "product_relation" USING btree ("environment_id","status","created_at" DESC) WHERE status = 'suggested';--> statement-breakpoint
CREATE INDEX "product_relation_rule_idx" ON "product_relation" USING btree ("environment_id","rule_id");--> statement-breakpoint
CREATE INDEX "product_relation_origin_idx" ON "product_relation" USING btree ("environment_id","origin_detail","status");--> statement-breakpoint
CREATE UNIQUE INDEX "recommendation_placement_key_unique" ON "recommendation_placement" USING btree ("environment_id","key");--> statement-breakpoint
CREATE INDEX "recommendation_placement_surface_idx" ON "recommendation_placement" USING btree ("environment_id","surface","status");--> statement-breakpoint
CREATE UNIQUE INDEX "search_index_physical_name_unique" ON "search_index" USING btree ("environment_id","physical_name");--> statement-breakpoint
CREATE UNIQUE INDEX "search_index_version_unique" ON "search_index" USING btree ("environment_id","kind",coalesce("channel_id", '00000000-0000-0000-0000-000000000000'::uuid),"locale","index_version");--> statement-breakpoint
CREATE UNIQUE INDEX "search_index_live_unique" ON "search_index" USING btree ("environment_id","kind",coalesce("channel_id", '00000000-0000-0000-0000-000000000000'::uuid),"locale") WHERE "search_index"."status" = 'live';--> statement-breakpoint
CREATE UNIQUE INDEX "search_index_building_unique" ON "search_index" USING btree ("environment_id","alias") WHERE "search_index"."status" in ('building', 'catching_up', 'validating');--> statement-breakpoint
CREATE INDEX "search_index_status_idx" ON "search_index" USING btree ("environment_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "search_index_task_coalesce" ON "search_index_task" USING btree ("environment_id","index_kind","entity_type","entity_id",coalesce("channel_id", '00000000-0000-0000-0000-000000000000'::uuid),"operation") WHERE "search_index_task"."locked_until" is null;--> statement-breakpoint
CREATE INDEX "search_index_task_due_idx" ON "search_index_task" USING btree ("not_before","priority");--> statement-breakpoint
CREATE INDEX "search_index_task_replay_idx" ON "search_index_task" USING btree ("channel_id","enqueued_at");--> statement-breakpoint
CREATE UNIQUE INDEX "search_merch_rule_name_unique" ON "search_merchandising_rule" USING btree ("environment_id","name") WHERE "search_merchandising_rule"."status" <> 'archived';--> statement-breakpoint
CREATE INDEX "search_merch_rule_priority_idx" ON "search_merchandising_rule" USING btree ("environment_id","status","priority");--> statement-breakpoint
CREATE INDEX "search_merch_rule_queries_idx" ON "search_merchandising_rule" USING gin ("queries");--> statement-breakpoint
CREATE INDEX "search_merch_rule_category_idx" ON "search_merchandising_rule" USING btree ("environment_id","category_id");--> statement-breakpoint
CREATE INDEX "search_merch_rule_window_idx" ON "search_merchandising_rule" USING btree ("environment_id","starts_at","ends_at");--> statement-breakpoint
CREATE INDEX "search_redirect_queries_idx" ON "search_redirect" USING gin ("queries");--> statement-breakpoint
CREATE INDEX "search_redirect_enabled_idx" ON "search_redirect" USING btree ("environment_id","is_enabled");--> statement-breakpoint
CREATE UNIQUE INDEX "search_settings_scope_unique" ON "search_settings" USING btree ("environment_id",coalesce("channel_id", '00000000-0000-0000-0000-000000000000'::uuid));--> statement-breakpoint
CREATE INDEX "search_synonym_locale_idx" ON "search_synonym" USING btree ("environment_id","locale","is_enabled");--> statement-breakpoint
CREATE INDEX "search_synonym_terms_idx" ON "search_synonym" USING gin ("terms");--> statement-breakpoint
CREATE INDEX "search_synonym_input_terms_idx" ON "search_synonym" USING gin ("input_terms");--> statement-breakpoint
CREATE UNIQUE INDEX "search_engine_alias_unique" ON "search_engine_alias" USING btree ("environment_id","alias");--> statement-breakpoint
CREATE UNIQUE INDEX "search_engine_document_unique" ON "search_engine_document" USING btree ("environment_id","index_name","doc_id");--> statement-breakpoint
CREATE INDEX "search_engine_document_tsv_idx" ON "search_engine_document" USING gin ("tsv");--> statement-breakpoint
CREATE INDEX "search_engine_document_trgm_idx" ON "search_engine_document" USING gin ("autocomplete" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "search_engine_document_identifiers_idx" ON "search_engine_document" USING gin ("identifiers");--> statement-breakpoint
CREATE INDEX "ix_rating_summary_bayesian" ON "product_rating_summary" USING btree ("environment_id","bayesian_average" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "ux_review_customer_product" ON "product_review" USING btree ("environment_id","product_id","customer_id") WHERE "product_review"."deleted_at" IS NULL AND "product_review"."customer_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_review_email_product" ON "product_review" USING btree ("environment_id","product_id","author_email") WHERE "product_review"."deleted_at" IS NULL AND "product_review"."customer_id" IS NULL AND "product_review"."author_email" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_review_product_status" ON "product_review" USING btree ("environment_id","product_id","status","published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ix_review_queue" ON "product_review" USING btree ("environment_id","status","created_at") WHERE "product_review"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "ix_review_customer" ON "product_review" USING btree ("environment_id","customer_id");--> statement-breakpoint
CREATE INDEX "ix_review_content_hash" ON "product_review" USING btree ("environment_id","content_hash");--> statement-breakpoint
CREATE INDEX "ix_review_media" ON "review_media" USING btree ("environment_id","review_id","sort");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_review_reply" ON "review_reply" USING btree ("review_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_review_report" ON "review_report" USING btree ("environment_id","review_id","reporter_key");--> statement-breakpoint
CREATE INDEX "ix_review_report_open" ON "review_report" USING btree ("environment_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_review_vote" ON "review_vote" USING btree ("environment_id","review_id","voter_key");--> statement-breakpoint
ALTER TABLE "api_key" ADD CONSTRAINT "api_key_server_rate_range" CHECK ("api_key"."server_rate_per_second" BETWEEN 1 AND 10000);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "analytics_daily_product" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "analytics_sales_ledger" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "merchandising_settings" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "product_relation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "recommendation_placement" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "recommendation_placement_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "search_index" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "search_index_task" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "search_merchandising_rule" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "search_redirect" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "search_settings" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "search_synonym" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "search_engine_alias" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "search_engine_document" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "search_engine_index" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "product_rating_summary" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "product_review" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "review_media" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "review_reply" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "review_report" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "review_settings" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "review_vote" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));