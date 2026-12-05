CREATE TABLE "mcp_session" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"environment_id" uuid,
	"endpoint" text NOT NULL,
	"auth_type" text NOT NULL,
	"user_account_id" uuid,
	"api_key_id" uuid,
	"pat_id" uuid,
	"oauth_client_id" uuid,
	"oauth_token_family_id" uuid,
	"client_name" text,
	"client_version" text,
	"protocol_version" text NOT NULL,
	"client_capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"toolsets" text[] NOT NULL,
	"read_only" boolean DEFAULT false NOT NULL,
	"granted_permissions" text[] NOT NULL,
	"narrowed_permissions" text[],
	"status" text DEFAULT 'active' NOT NULL,
	"end_reason" text,
	"tool_call_count" integer DEFAULT 0 NOT NULL,
	"mutation_count" integer DEFAULT 0 NOT NULL,
	"error_count" integer DEFAULT 0 NOT NULL,
	"ip" "inet",
	"user_agent" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "mcp_session" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "mcp_tool_call" (
	"id" uuid NOT NULL,
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"environment_id" uuid,
	"mcp_session_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"tool_name" text NOT NULL,
	"operation_names" text[] NOT NULL,
	"is_composite" boolean DEFAULT false NOT NULL,
	"kind" text NOT NULL,
	"arguments" jsonb NOT NULL,
	"arguments_hash" "bytea" NOT NULL,
	"dry_run" boolean DEFAULT false NOT NULL,
	"confirmation" text DEFAULT 'not_required' NOT NULL,
	"status" text NOT NULL,
	"error_code" text,
	"result_summary" jsonb,
	"result_bytes" integer,
	"domain_event_count" integer DEFAULT 0 NOT NULL,
	"audit_log_entry_ids" uuid[],
	"request_id" text NOT NULL,
	"cost_units" integer DEFAULT 1 NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"duration_ms" integer,
	CONSTRAINT "mcp_tool_call_id_started_at_pk" PRIMARY KEY("id","started_at")
) PARTITION BY RANGE ("started_at");
--> statement-breakpoint
ALTER TABLE "mcp_tool_call" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "mcp_session_started_idx" ON "mcp_session" USING btree ("organization_id","environment_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "mcp_session_status_idx" ON "mcp_session" USING btree ("environment_id","status","last_activity_at");--> statement-breakpoint
CREATE INDEX "mcp_session_user_idx" ON "mcp_session" USING btree ("user_account_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "mcp_tool_call_started_idx" ON "mcp_tool_call" USING btree ("organization_id","environment_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "mcp_tool_call_session_idx" ON "mcp_tool_call" USING btree ("mcp_session_id","sequence");--> statement-breakpoint
CREATE INDEX "mcp_tool_call_tool_idx" ON "mcp_tool_call" USING btree ("environment_id","tool_name","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "mcp_session" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "mcp_tool_call" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));
--> statement-breakpoint
-- mcp_tool_call is partitioned by month (F04 5.16). Each partition needs its own RLS policy
-- (06 TN-02/TN-04); SECURITY DEFINER lets the worker (commerce_app) add partitions.
CREATE FUNCTION create_mcp_tool_call_partition(month date) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  first_day date := date_trunc('month', month)::date;
  next_day date := (date_trunc('month', month) + interval '1 month')::date;
  partition_name text := 'mcp_tool_call_' || to_char(first_day, 'YYYY_MM');
  check_expr text := '(organization_id = (SELECT nullif(current_setting(''app.organization_id'', true), '''')::uuid))';
BEGIN
  IF to_regclass(format('public.%I', partition_name)) IS NOT NULL THEN
    RETURN partition_name;
  END IF;
  EXECUTE format(
    'CREATE TABLE public.%I PARTITION OF public.mcp_tool_call FOR VALUES FROM (%L) TO (%L)',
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
REVOKE ALL ON FUNCTION create_mcp_tool_call_partition(date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION create_mcp_tool_call_partition(date) TO commerce_app, commerce_platform;
