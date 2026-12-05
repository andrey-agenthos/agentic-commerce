CREATE TABLE "domain_event" (
	"id" uuid NOT NULL,
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"sequence" bigint,
	"type" text NOT NULL,
	"schema_version" smallint DEFAULT 1 NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"actor_via" jsonb,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"subject_sequence" bigint NOT NULL,
	"channel_id" uuid,
	"data" jsonb NOT NULL,
	"changes" jsonb,
	"correlation_id" text,
	"causation_id" uuid,
	"is_test" boolean DEFAULT false NOT NULL,
	"published_at" timestamp with time zone,
	"payload_bytes" integer NOT NULL,
	CONSTRAINT "domain_event_id_occurred_at_pk" PRIMARY KEY("id","occurred_at")
) PARTITION BY RANGE ("occurred_at");
--> statement-breakpoint
ALTER TABLE "domain_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "event_consumer_cursor" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"consumer_key" text NOT NULL,
	"last_sequence" bigint DEFAULT 0 NOT NULL,
	"last_event_at" timestamp with time zone,
	"status" text DEFAULT 'active' NOT NULL,
	"replay_from_sequence" bigint,
	"replay_to_sequence" bigint,
	"replay_requested_by_type" text,
	"replay_requested_by_id" uuid,
	"error_count" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"dead_letter_count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_consumer_cursor_environment_id_consumer_key_pk" PRIMARY KEY("environment_id","consumer_key")
);
--> statement-breakpoint
ALTER TABLE "event_consumer_cursor" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "event_sequence_counter" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"last_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "event_sequence_counter_environment_id_pk" PRIMARY KEY("environment_id")
);
--> statement-breakpoint
ALTER TABLE "event_sequence_counter" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "event_subject_counter" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"subject_id" uuid NOT NULL,
	"last_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "event_subject_counter_environment_id_subject_id_pk" PRIMARY KEY("environment_id","subject_id")
);
--> statement-breakpoint
ALTER TABLE "event_subject_counter" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "event_type_definition" (
	"type" text NOT NULL,
	"schema_version" smallint DEFAULT 1 NOT NULL,
	"emitter_module" text NOT NULL,
	"subject_type" text NOT NULL,
	"description" text NOT NULL,
	"json_schema" jsonb NOT NULL,
	"sample_payload" jsonb NOT NULL,
	"required_permission" text NOT NULL,
	"contains_pii" boolean DEFAULT false NOT NULL,
	"is_webhook_subscribable" boolean DEFAULT true NOT NULL,
	"is_channel_scoped" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"introduced_in_api_version" text NOT NULL,
	"deprecated_in_api_version" text,
	"sunset_on" date,
	"replaced_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_type_definition_type_schema_version_pk" PRIMARY KEY("type","schema_version")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "domain_event_sequence_uq" ON "domain_event" USING btree ("environment_id","sequence","occurred_at");--> statement-breakpoint
CREATE INDEX "domain_event_unpublished_idx" ON "domain_event" USING btree ("recorded_at","id") WHERE "domain_event"."published_at" IS NULL;--> statement-breakpoint
CREATE INDEX "domain_event_type_idx" ON "domain_event" USING btree ("environment_id","type","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "domain_event_subject_idx" ON "domain_event" USING btree ("environment_id","subject_id","subject_sequence");--> statement-breakpoint
CREATE INDEX "domain_event_correlation_idx" ON "domain_event" USING btree ("environment_id","correlation_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "domain_event" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "event_consumer_cursor" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "event_sequence_counter" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "event_subject_counter" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));
--> statement-breakpoint
-- domain_event is partitioned by month (F04 5.13). A partition is a table of its own, so it needs
-- its own RLS policy (06 TN-02/TN-04). SECURITY DEFINER lets the worker (commerce_app) add
-- partitions without owning the schema; the function does nothing else.
CREATE FUNCTION create_domain_event_partition(month date) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  first_day date := date_trunc('month', month)::date;
  next_day date := (date_trunc('month', month) + interval '1 month')::date;
  partition_name text := 'domain_event_' || to_char(first_day, 'YYYY_MM');
  check_expr text := '(environment_id = (SELECT nullif(current_setting(''app.environment_id'', true), '''')::uuid))';
BEGIN
  IF to_regclass(format('public.%I', partition_name)) IS NOT NULL THEN
    RETURN partition_name;
  END IF;
  EXECUTE format(
    'CREATE TABLE public.%I PARTITION OF public.domain_event FOR VALUES FROM (%L) TO (%L)',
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
REVOKE ALL ON FUNCTION create_domain_event_partition(date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION create_domain_event_partition(date) TO commerce_app, commerce_platform;
--> statement-breakpoint
-- The month before, this month and the next twelve; the worker keeps the window moving.
SELECT create_domain_event_partition((date_trunc('month', now()) + make_interval(months => n))::date)
  FROM generate_series(-1, 12) AS n;
