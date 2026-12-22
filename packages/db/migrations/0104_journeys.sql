CREATE TABLE "journey" (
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
	"active_version_id" uuid,
	"draft_version_id" uuid,
	"trigger_type" text NOT NULL,
	"message_class" text DEFAULT 'marketing' NOT NULL,
	"transactional_justification" text,
	"priority" smallint DEFAULT 50 NOT NULL,
	"default_topic_id" uuid,
	"entry_stats" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"recipe_key" text,
	"recipe_version" integer,
	"recipe_settings" jsonb,
	"activated_at" timestamp with time zone,
	"paused_at" timestamp with time zone,
	"stopped_at" timestamp with time zone,
	"archived_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "journey" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "journey_enrollment" (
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
	"journey_id" uuid NOT NULL,
	"journey_version_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"concurrency_value" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"engine" text DEFAULT 'postgres' NOT NULL,
	"current_node_id" text,
	"waiting_for" jsonb,
	"next_step_at" timestamp with time zone,
	"context" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"trigger_type" text NOT NULL,
	"trigger_event_id" uuid,
	"trigger_subject_type" text,
	"trigger_subject_id" text,
	"entered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"exited_at" timestamp with time zone,
	"exit_reason" text,
	"exit_detail" jsonb,
	"is_test" boolean DEFAULT false NOT NULL,
	"goal_deadline_at" timestamp with time zone,
	"converted_at" timestamp with time zone,
	"conversion_detail" jsonb,
	"messages_sent" smallint DEFAULT 0 NOT NULL,
	"step_count" integer DEFAULT 0 NOT NULL,
	"last_step_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "journey_enrollment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "journey_node_stat" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"journey_version_id" uuid NOT NULL,
	"node_id" text NOT NULL,
	"journey_id" uuid NOT NULL,
	"entered" bigint DEFAULT 0 NOT NULL,
	"completed" bigint DEFAULT 0 NOT NULL,
	"waiting_now" bigint DEFAULT 0 NOT NULL,
	"skipped" bigint DEFAULT 0 NOT NULL,
	"failed" bigint DEFAULT 0 NOT NULL,
	"exited_here" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "journey_node_stat_environment_id_journey_version_id_node_id_pk" PRIMARY KEY("environment_id","journey_version_id","node_id")
);
--> statement-breakpoint
ALTER TABLE "journey_node_stat" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "journey_signal" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"subject_type" text,
	"subject_id" text,
	"channel_id" uuid,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "journey_signal_environment_id_event_id_pk" PRIMARY KEY("environment_id","event_id")
);
--> statement-breakpoint
ALTER TABLE "journey_signal" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "journey_step_execution" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"journey_id" uuid NOT NULL,
	"journey_version_id" uuid NOT NULL,
	"node_id" text NOT NULL,
	"node_type" text NOT NULL,
	"visit_no" smallint DEFAULT 1 NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" text NOT NULL,
	"outcome_port" text,
	"output" jsonb,
	"skip_reason" text,
	"error_code" text,
	"error_message" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "journey_step_execution" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "journey_version" (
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
	"journey_id" uuid NOT NULL,
	"version_number" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"trigger_type" text NOT NULL,
	"trigger_config" jsonb NOT NULL,
	"entry_filter" jsonb,
	"re_entry_policy" text DEFAULT 'never' NOT NULL,
	"re_entry_cooldown_seconds" integer,
	"concurrency_key" text,
	"concurrency_conflict" text DEFAULT 'skip' NOT NULL,
	"exit_conditions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"goal" jsonb,
	"graph" jsonb NOT NULL,
	"validation" jsonb DEFAULT '{"errors":[],"warnings":[]}'::jsonb NOT NULL,
	"migration_policy" text,
	"change_note" text,
	"published_at" timestamp with time zone,
	"published_by_type" text,
	"published_by_id" uuid,
	"graph_hash" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "journey_version" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "scheduled_wakeup" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"kind" text NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"node_id" text,
	"wake_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "scheduled_wakeup" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "checkout" ADD COLUMN "pending_voucher_code" text;--> statement-breakpoint
ALTER TABLE "journey_enrollment" ADD CONSTRAINT "journey_enrollment_journey_id_journey_id_fk" FOREIGN KEY ("journey_id") REFERENCES "public"."journey"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journey_enrollment" ADD CONSTRAINT "journey_enrollment_journey_version_id_journey_version_id_fk" FOREIGN KEY ("journey_version_id") REFERENCES "public"."journey_version"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journey_enrollment" ADD CONSTRAINT "journey_enrollment_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journey_node_stat" ADD CONSTRAINT "journey_node_stat_journey_version_id_journey_version_id_fk" FOREIGN KEY ("journey_version_id") REFERENCES "public"."journey_version"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journey_step_execution" ADD CONSTRAINT "journey_step_execution_enrollment_id_journey_enrollment_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."journey_enrollment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journey_version" ADD CONSTRAINT "journey_version_journey_id_journey_id_fk" FOREIGN KEY ("journey_id") REFERENCES "public"."journey"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_wakeup" ADD CONSTRAINT "scheduled_wakeup_enrollment_id_journey_enrollment_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."journey_enrollment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "journey_status_idx" ON "journey" USING btree ("environment_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "journey_recipe_key_idx" ON "journey" USING btree ("environment_id","recipe_key") WHERE "journey"."recipe_key" is not null and "journey"."status" in ('active', 'paused');--> statement-breakpoint
CREATE UNIQUE INDEX "journey_enrollment_active_idx" ON "journey_enrollment" USING btree ("environment_id","journey_id","customer_id","concurrency_value") WHERE "journey_enrollment"."status" in ('active', 'waiting');--> statement-breakpoint
CREATE UNIQUE INDEX "journey_enrollment_trigger_idx" ON "journey_enrollment" USING btree ("environment_id","journey_id","trigger_event_id") WHERE "journey_enrollment"."trigger_event_id" is not null;--> statement-breakpoint
CREATE INDEX "journey_enrollment_customer_idx" ON "journey_enrollment" USING btree ("environment_id","customer_id","status");--> statement-breakpoint
CREATE INDEX "journey_enrollment_journey_idx" ON "journey_enrollment" USING btree ("environment_id","journey_id","status");--> statement-breakpoint
CREATE INDEX "journey_signal_pending_idx" ON "journey_signal" USING btree ("environment_id","created_at") WHERE "journey_signal"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "journey_step_execution_key_idx" ON "journey_step_execution" USING btree ("environment_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "journey_step_execution_enrollment_idx" ON "journey_step_execution" USING btree ("environment_id","enrollment_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "journey_version_number_idx" ON "journey_version" USING btree ("environment_id","journey_id","version_number");--> statement-breakpoint
CREATE INDEX "scheduled_wakeup_due_idx" ON "scheduled_wakeup" USING btree ("wake_at") WHERE "scheduled_wakeup"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "scheduled_wakeup_enrollment_idx" ON "scheduled_wakeup" USING btree ("environment_id","enrollment_id") WHERE "scheduled_wakeup"."status" = 'pending';--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "journey" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "journey_enrollment" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "journey_node_stat" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "journey_signal" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "journey_step_execution" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "journey_version" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduled_wakeup" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));
--> statement-breakpoint
-- A published or superseded automation version is immutable: only its status (and the
-- bookkeeping of that change) may move (F19 §5.11).
CREATE FUNCTION journey_version_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  movable text[] := ARRAY['status', 'updated_at', 'updated_by_type', 'updated_by_id', 'version'];
BEGIN
  IF OLD.status <> 'draft' AND (to_jsonb(NEW) - movable) IS DISTINCT FROM (to_jsonb(OLD) - movable) THEN
    RAISE EXCEPTION 'journey_version is immutable once published' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER journey_version_immutable BEFORE UPDATE ON "journey_version"
  FOR EACH ROW EXECUTE FUNCTION journey_version_immutable();
