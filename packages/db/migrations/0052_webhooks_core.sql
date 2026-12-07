CREATE TABLE "webhook_delivery" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"webhook_endpoint_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"domain_event_id" uuid,
	"event_type" text NOT NULL,
	"subject_type" text,
	"subject_id" uuid,
	"subject_sequence" integer,
	"payload" jsonb,
	"payload_bytes" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"status_note" text,
	"attempt_count" smallint DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"first_attempted_at" timestamp with time zone,
	"last_attempted_at" timestamp with time zone,
	"succeeded_at" timestamp with time zone,
	"last_response_status" smallint,
	"last_error_kind" text,
	"duration_ms" integer,
	"replay_of_delivery_id" uuid,
	"replay_job_id" uuid,
	"correlation_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "webhook_delivery" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "webhook_delivery_attempt" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"webhook_delivery_id" uuid NOT NULL,
	"attempt_number" smallint NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"duration_ms" integer,
	"request_url" text NOT NULL,
	"resolved_ip" "inet",
	"request_headers" jsonb NOT NULL,
	"response_status" smallint,
	"response_headers" jsonb,
	"response_body" text,
	"error_kind" text,
	"error_message" text,
	"next_retry_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "webhook_delivery_attempt" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "webhook_endpoint" (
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
	"app_id" uuid,
	"name" text NOT NULL,
	"description" text,
	"kind" text DEFAULT 'async' NOT NULL,
	"target_url" text NOT NULL,
	"secret_ref" text NOT NULL,
	"secret_hint" text NOT NULL,
	"previous_secret_ref" text,
	"previous_secret_expires_at" timestamp with time zone,
	"api_version" text,
	"payload_mode" text DEFAULT 'full' NOT NULL,
	"fields" text[],
	"custom_headers_ref" text,
	"custom_header_names" text[],
	"status" text DEFAULT 'active' NOT NULL,
	"disabled_reason" text,
	"disabled_at" timestamp with time zone,
	"strict_ordering" boolean DEFAULT false NOT NULL,
	"max_concurrency" integer DEFAULT 10 NOT NULL,
	"timeout_ms" integer DEFAULT 15000 NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"failing_since" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"last_failure_at" timestamp with time zone,
	"failure_notified_level" smallint DEFAULT 0 NOT NULL,
	"ssrf_block_streak" smallint DEFAULT 0 NOT NULL,
	"circuit_state" text DEFAULT 'closed' NOT NULL,
	"circuit_opened_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "webhook_endpoint" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "webhook_replay_job" (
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
	"webhook_endpoint_id" uuid NOT NULL,
	"selector" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"total" integer,
	"enqueued" integer DEFAULT 0 NOT NULL,
	"succeeded" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "webhook_replay_job" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "webhook_subscription" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"webhook_endpoint_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"filter" jsonb,
	"priority" integer DEFAULT 0 NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhook_subscription_webhook_endpoint_id_event_type_pk" PRIMARY KEY("webhook_endpoint_id","event_type")
);
--> statement-breakpoint
ALTER TABLE "webhook_subscription" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "webhook_delivery" ADD CONSTRAINT "webhook_delivery_webhook_endpoint_id_webhook_endpoint_id_fk" FOREIGN KEY ("webhook_endpoint_id") REFERENCES "public"."webhook_endpoint"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_delivery" ADD CONSTRAINT "webhook_delivery_replay_job_id_webhook_replay_job_id_fk" FOREIGN KEY ("replay_job_id") REFERENCES "public"."webhook_replay_job"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_delivery_attempt" ADD CONSTRAINT "webhook_delivery_attempt_webhook_delivery_id_webhook_delivery_id_fk" FOREIGN KEY ("webhook_delivery_id") REFERENCES "public"."webhook_delivery"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_replay_job" ADD CONSTRAINT "webhook_replay_job_webhook_endpoint_id_webhook_endpoint_id_fk" FOREIGN KEY ("webhook_endpoint_id") REFERENCES "public"."webhook_endpoint"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_subscription" ADD CONSTRAINT "webhook_subscription_webhook_endpoint_id_webhook_endpoint_id_fk" FOREIGN KEY ("webhook_endpoint_id") REFERENCES "public"."webhook_endpoint"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "webhook_delivery_endpoint_idx" ON "webhook_delivery" USING btree ("environment_id","webhook_endpoint_id","created_at");--> statement-breakpoint
CREATE INDEX "webhook_delivery_due_idx" ON "webhook_delivery" USING btree ("environment_id","status","next_attempt_at") WHERE "webhook_delivery"."status" in ('pending', 'retrying');--> statement-breakpoint
CREATE INDEX "webhook_delivery_event_idx" ON "webhook_delivery" USING btree ("environment_id","domain_event_id");--> statement-breakpoint
CREATE INDEX "webhook_delivery_subject_idx" ON "webhook_delivery" USING btree ("environment_id","webhook_endpoint_id","subject_id","subject_sequence") WHERE "webhook_delivery"."status" in ('pending', 'retrying', 'blocked', 'in_flight');--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_delivery_event_once_uq" ON "webhook_delivery" USING btree ("webhook_endpoint_id","domain_event_id") WHERE "webhook_delivery"."kind" = 'event';--> statement-breakpoint
CREATE INDEX "webhook_delivery_attempt_idx" ON "webhook_delivery_attempt" USING btree ("environment_id","webhook_delivery_id","attempt_number");--> statement-breakpoint
CREATE INDEX "webhook_endpoint_status_idx" ON "webhook_endpoint" USING btree ("environment_id","status","kind");--> statement-breakpoint
CREATE INDEX "webhook_endpoint_app_idx" ON "webhook_endpoint" USING btree ("environment_id","app_id");--> statement-breakpoint
CREATE INDEX "webhook_replay_job_endpoint_idx" ON "webhook_replay_job" USING btree ("environment_id","webhook_endpoint_id");--> statement-breakpoint
CREATE INDEX "webhook_subscription_type_idx" ON "webhook_subscription" USING btree ("environment_id","event_type");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "webhook_delivery" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "webhook_delivery_attempt" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "webhook_endpoint" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "webhook_replay_job" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "webhook_subscription" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));