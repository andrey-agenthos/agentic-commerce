CREATE TABLE "audit_log_entry" (
	"id" uuid NOT NULL,
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"store_id" uuid,
	"environment_id" uuid,
	"region_code" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"category" text NOT NULL,
	"operation" text NOT NULL,
	"action" text NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" text,
	"resource_display" text,
	"parent_resource_type" text,
	"parent_resource_id" text,
	"outcome" text DEFAULT 'success' NOT NULL,
	"error_code" text,
	"changes" jsonb,
	"context" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"actor_display" text,
	"impersonator_user_id" uuid,
	"support_access_grant_id" uuid,
	"session_id" uuid,
	"api_key_id" uuid,
	"personal_access_token_id" uuid,
	"app_id" uuid,
	"oauth_client_id" uuid,
	"mcp_session_id" uuid,
	"channel_id" uuid,
	"ip" "inet",
	"user_agent" text,
	"geo_country" char(2),
	"request_id" text,
	"hash_prev" "bytea",
	"hash" "bytea" NOT NULL,
	CONSTRAINT "audit_log_entry_id_occurred_at_pk" PRIMARY KEY("id","occurred_at"),
	CONSTRAINT "audit_log_entry_display_length" CHECK (char_length("audit_log_entry"."resource_display") <= 256 and char_length("audit_log_entry"."actor_display") <= 256),
	CONSTRAINT "audit_log_entry_user_agent_length" CHECK (char_length("audit_log_entry"."user_agent") <= 512)
) PARTITION BY RANGE ("occurred_at");
--> statement-breakpoint
ALTER TABLE "audit_log_entry" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "ix_audit_org_time" ON "audit_log_entry" USING btree ("organization_id","occurred_at" DESC);--> statement-breakpoint
CREATE INDEX "ix_audit_env_time" ON "audit_log_entry" USING btree ("organization_id","environment_id","occurred_at" DESC);--> statement-breakpoint
CREATE INDEX "ix_audit_actor" ON "audit_log_entry" USING btree ("organization_id","actor_type","actor_id","occurred_at" DESC);--> statement-breakpoint
CREATE INDEX "ix_audit_resource" ON "audit_log_entry" USING btree ("organization_id","resource_type","resource_id","occurred_at" DESC);--> statement-breakpoint
CREATE INDEX "ix_audit_operation" ON "audit_log_entry" USING btree ("organization_id","operation","occurred_at" DESC);--> statement-breakpoint
CREATE INDEX "ix_audit_impersonator" ON "audit_log_entry" USING btree ("organization_id","impersonator_user_id") WHERE "audit_log_entry"."impersonator_user_id" is not null;--> statement-breakpoint
CREATE INDEX "ix_audit_chain" ON "audit_log_entry" USING btree ("organization_id","region_code","occurred_at" DESC,"id" DESC);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "audit_log_entry" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));
--> statement-breakpoint
-- audit_log_entry is partitioned monthly (F02 5.12). Each partition needs its own RLS policy
-- (06 TN-02/TN-04); SECURITY DEFINER lets the worker (commerce_app) add partitions.
CREATE FUNCTION create_audit_log_entry_partition(month date) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  first_day date := date_trunc('month', month)::date;
  next_day date := (date_trunc('month', month) + interval '1 month')::date;
  partition_name text := 'audit_log_entry_' || to_char(first_day, 'YYYY_MM');
  check_expr text := '(organization_id = (SELECT nullif(current_setting(''app.organization_id'', true), '''')::uuid))';
BEGIN
  IF to_regclass(format('public.%I', partition_name)) IS NOT NULL THEN
    RETURN partition_name;
  END IF;
  EXECUTE format(
    'CREATE TABLE public.%I PARTITION OF public.audit_log_entry FOR VALUES FROM (%L) TO (%L)',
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
REVOKE ALL ON FUNCTION create_audit_log_entry_partition(date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION create_audit_log_entry_partition(date) TO commerce_app, commerce_platform;
--> statement-breakpoint
-- A default partition so an insert never fails (like security_event); it carries the same policy.
CREATE TABLE "audit_log_entry_default" PARTITION OF "audit_log_entry" DEFAULT;
--> statement-breakpoint
ALTER TABLE "audit_log_entry_default" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "audit_log_entry_default" AS PERMISSIVE FOR ALL USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));
--> statement-breakpoint
-- 25 months from the month before this migration; the worker keeps later months ahead.
DO $$
BEGIN
  FOR i IN -1..23 LOOP
    PERFORM create_audit_log_entry_partition((date_trunc('month', now()) + make_interval(months => i))::date);
  END LOOP;
END $$;
--> statement-breakpoint
-- Entries are immutable (BR-F02-92): no UPDATE on any partition. Deletes are the retention purge's.
CREATE FUNCTION audit_log_entry_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log_entry is append-only' USING ERRCODE = 'restrict_violation';
END $$;
--> statement-breakpoint
CREATE TRIGGER audit_log_entry_no_update BEFORE UPDATE ON "audit_log_entry"
  FOR EACH ROW EXECUTE FUNCTION audit_log_entry_immutable();
