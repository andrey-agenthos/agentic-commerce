CREATE TABLE "variant_price_history" (
	"id" uuid NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"currency" char(3) NOT NULL,
	"price_kind" text NOT NULL,
	"amount" numeric(19, 4),
	"previous_amount" numeric(19, 4),
	"effective_amount" numeric(19, 4),
	"valid_from" timestamp with time zone DEFAULT now() NOT NULL,
	"valid_to" timestamp with time zone,
	"source" text NOT NULL,
	"promotion_id" uuid,
	"actor_type" text,
	"actor_id" uuid,
	"correlation_id" text,
	CONSTRAINT "variant_price_history_id_valid_from_pk" PRIMARY KEY("id","valid_from"),
	CONSTRAINT "variant_price_history_kind_enum" CHECK ("variant_price_history"."price_kind" IN ('price', 'discounted_price', 'compare_at')),
	CONSTRAINT "variant_price_history_source_enum" CHECK ("variant_price_history"."source" IN ('manual', 'api', 'import', 'bulk', 'price_rule', 'promotion', 'app', 'system'))
) PARTITION BY RANGE ("valid_from");
--> statement-breakpoint
ALTER TABLE "variant_price_history" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "variant_price_history" ADD CONSTRAINT "variant_price_history_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_price_history" ADD CONSTRAINT "variant_price_history_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_vph_lookup" ON "variant_price_history" USING btree ("environment_id","variant_id","channel_id","price_kind","valid_from" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ix_vph_effective" ON "variant_price_history" USING btree ("environment_id","variant_id","channel_id","valid_from","effective_amount","valid_to");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "variant_price_history" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));
--> statement-breakpoint
-- variant_price_history is partitioned monthly by valid_from (F07 5.7). Each partition needs its
-- own RLS policy (06 TN-02/TN-04); SECURITY DEFINER lets the worker (commerce_app) add partitions
-- without owning the schema; the function does nothing else.
CREATE FUNCTION create_variant_price_history_partition(month date) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  first_day date := date_trunc('month', month)::date;
  next_day date := (date_trunc('month', month) + interval '1 month')::date;
  partition_name text := 'variant_price_history_' || to_char(first_day, 'YYYY_MM');
  check_expr text := '(environment_id = (SELECT nullif(current_setting(''app.environment_id'', true), '''')::uuid))';
BEGIN
  IF to_regclass(format('public.%I', partition_name)) IS NOT NULL THEN
    RETURN partition_name;
  END IF;
  EXECUTE format(
    'CREATE TABLE public.%I PARTITION OF public.variant_price_history FOR VALUES FROM (%L) TO (%L)',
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
REVOKE ALL ON FUNCTION create_variant_price_history_partition(date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION create_variant_price_history_partition(date) TO commerce_app, commerce_platform;
--> statement-breakpoint
-- The 400-day retention window back (history can be backfilled), this month and the next twelve;
-- the worker keeps the window moving forward.
SELECT create_variant_price_history_partition((date_trunc('month', now()) + make_interval(months => n))::date)
  FROM generate_series(-14, 12) AS n;
