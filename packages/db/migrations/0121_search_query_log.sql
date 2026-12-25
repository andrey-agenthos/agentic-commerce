CREATE TABLE "analytics_daily_search" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"local_date" date NOT NULL,
	"channel_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"query_normalized" text NOT NULL,
	"source" text NOT NULL,
	"searches" integer DEFAULT 0 NOT NULL,
	"unique_sessions" integer DEFAULT 0 NOT NULL,
	"zero_result_searches" integer DEFAULT 0 NOT NULL,
	"searches_with_click" integer DEFAULT 0 NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	"sum_first_click_position" integer DEFAULT 0 NOT NULL,
	"searches_with_add_to_cart" integer DEFAULT 0 NOT NULL,
	"orders" integer DEFAULT 0 NOT NULL,
	"revenue_rc" numeric(19, 4) DEFAULT '0' NOT NULL,
	"sum_result_count" bigint DEFAULT 0 NOT NULL,
	"refinements" integer DEFAULT 0 NOT NULL,
	"redirects" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "analytics_daily_search_environment_id_local_date_channel_id_locale_query_normalized_source_pk" PRIMARY KEY("environment_id","local_date","channel_id","locale","query_normalized","source"),
	CONSTRAINT "analytics_daily_search_source" CHECK ("analytics_daily_search"."source" in ('search', 'browse', 'suggest')),
	CONSTRAINT "analytics_daily_search_query_length" CHECK (length("analytics_daily_search"."query_normalized") <= 200)
);
--> statement-breakpoint
ALTER TABLE "analytics_daily_search" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "search_query_log" (
	"id" uuid NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"local_date" date NOT NULL,
	"channel_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"source" text NOT NULL,
	"query_raw" text,
	"query_normalized" text,
	"context_type" text DEFAULT 'none' NOT NULL,
	"context_id" uuid,
	"filters" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sort" text NOT NULL,
	"page" integer DEFAULT 1 NOT NULL,
	"per_page" integer NOT NULL,
	"result_count" integer NOT NULL,
	"is_zero_result" boolean NOT NULL,
	"corrected_query" text,
	"fallback_used" text DEFAULT 'none' NOT NULL,
	"redirect_id" uuid,
	"applied_rule_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"engine" text NOT NULL,
	"index_id" uuid,
	"latency_ms" integer NOT NULL,
	"visitor_id" text,
	"customer_id" uuid,
	"session_id" text,
	"ip_truncated" "inet",
	"user_agent_family" text,
	"is_bot" boolean DEFAULT false NOT NULL,
	"click_count" smallint DEFAULT 0 NOT NULL,
	"first_click_position" smallint,
	"first_click_at" timestamp with time zone,
	"clicked_product_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"add_to_cart_count" smallint DEFAULT 0 NOT NULL,
	"attributed_order_id" uuid,
	"attributed_revenue_rc" numeric(19, 4),
	CONSTRAINT "search_query_log_id_created_at_pk" PRIMARY KEY("id","created_at"),
	CONSTRAINT "search_query_log_source" CHECK ("search_query_log"."source" in ('search','browse','suggest','admin_preview','api')),
	CONSTRAINT "search_query_log_context" CHECK ("search_query_log"."context_type" in ('none','category','collection','brand')),
	CONSTRAINT "search_query_log_fallback" CHECK ("search_query_log"."fallback_used" in ('none','relaxed','corrected','popular','category')),
	CONSTRAINT "search_query_log_lengths" CHECK (coalesce(length("search_query_log"."query_raw"), 0) <= 512 and coalesce(length("search_query_log"."query_normalized"), 0) <= 512 and coalesce(length("search_query_log"."session_id"), 0) <= 100 and coalesce(length("search_query_log"."user_agent_family"), 0) <= 64)
) PARTITION BY RANGE ("created_at");
--> statement-breakpoint
ALTER TABLE "search_query_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "analytics_daily_search" ADD CONSTRAINT "analytics_daily_search_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_query_log" ADD CONSTRAINT "search_query_log_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_query_log" ADD CONSTRAINT "search_query_log_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "search_query_log_created_idx" ON "search_query_log" USING btree ("environment_id","created_at");--> statement-breakpoint
CREATE INDEX "search_query_log_daily_idx" ON "search_query_log" USING btree ("environment_id","local_date","channel_id","query_normalized");--> statement-breakpoint
CREATE INDEX "search_query_log_session_idx" ON "search_query_log" USING btree ("environment_id","session_id","created_at");--> statement-breakpoint
CREATE INDEX "search_query_log_customer_idx" ON "search_query_log" USING btree ("environment_id","customer_id") WHERE "search_query_log"."customer_id" is not null;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "analytics_daily_search" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "search_query_log" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));
--> statement-breakpoint
-- search_query_log is partitioned monthly by created_at (F22 5.1.5). Each partition needs its own
-- RLS policy (06 TN-02/TN-04); SECURITY DEFINER lets the worker (commerce_app) add partitions
-- without owning the schema; the function does nothing else.
CREATE FUNCTION create_search_query_log_partition(month date) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  first_day date := date_trunc('month', month)::date;
  next_day date := (date_trunc('month', month) + interval '1 month')::date;
  partition_name text := 'search_query_log_' || to_char(first_day, 'YYYY_MM');
  check_expr text := '(environment_id = (SELECT nullif(current_setting(''app.environment_id'', true), '''')::uuid))';
BEGIN
  IF to_regclass(format('public.%I', partition_name)) IS NOT NULL THEN
    RETURN partition_name;
  END IF;
  EXECUTE format(
    'CREATE TABLE public.%I PARTITION OF public.search_query_log FOR VALUES FROM (%L) TO (%L)',
    partition_name,
    first_day::text || ' 00:00:00+00',
    next_day::text || ' 00:00:00+00');
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', partition_name);
  EXECUTE format(
    'CREATE POLICY tenant_isolation ON public.%I AS PERMISSIVE FOR ALL USING %s WITH CHECK %s',
    partition_name, check_expr, check_expr);
  RETURN partition_name;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION create_search_query_log_partition(date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION create_search_query_log_partition(date) TO commerce_app, commerce_platform;
--> statement-breakpoint
-- Last month, this month and the next twelve; the worker keeps the window moving forward.
SELECT create_search_query_log_partition((date_trunc('month', now()) + make_interval(months => n))::date)
  FROM generate_series(-1, 12) AS n;
