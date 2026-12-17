CREATE TABLE "frequency_cap_policy" (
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
	"channel" text NOT NULL,
	"applies_to" text DEFAULT 'all_marketing' NOT NULL,
	"max_messages" integer NOT NULL,
	"window_seconds" integer NOT NULL,
	"on_exceed" text DEFAULT 'drop' NOT NULL,
	"exempt_journey_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "frequency_cap_policy_name" CHECK (char_length("frequency_cap_policy"."name") BETWEEN 1 AND 80),
	CONSTRAINT "frequency_cap_policy_max" CHECK ("frequency_cap_policy"."max_messages" BETWEEN 1 AND 1000),
	CONSTRAINT "frequency_cap_policy_window" CHECK ("frequency_cap_policy"."window_seconds" BETWEEN 3600 AND 2592000)
);
--> statement-breakpoint
ALTER TABLE "frequency_cap_policy" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "message" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"channel" text NOT NULL,
	"message_class" text NOT NULL,
	"audience" text DEFAULT 'customer' NOT NULL,
	"customer_id" uuid,
	"visitor_id" uuid,
	"staff_user_id" uuid,
	"to_address" text,
	"to_address_hash" text,
	"recipient_domain_group" text,
	"push_device_id" uuid,
	"source_type" text NOT NULL,
	"journey_id" uuid,
	"journey_version_id" uuid,
	"enrollment_id" uuid,
	"node_id" text,
	"broadcast_id" uuid,
	"notification_key" text,
	"ab_variant_key" text,
	"template_id" uuid,
	"template_version_id" uuid,
	"locale" text,
	"sender_identity_id" uuid,
	"channel_config_id" uuid,
	"topic_id" uuid,
	"subject" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"drop_reason" text,
	"scheduled_for" timestamp with time zone,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"first_opened_at" timestamp with time zone,
	"first_human_opened_at" timestamp with time zone,
	"first_clicked_at" timestamp with time zone,
	"open_count" integer DEFAULT 0 NOT NULL,
	"click_count" integer DEFAULT 0 NOT NULL,
	"unsubscribed_at" timestamp with time zone,
	"complained_at" timestamp with time zone,
	"bounced_at" timestamp with time zone,
	"converted_at" timestamp with time zone,
	"provider_message_id" text,
	"tracked_links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sms_segments" smallint,
	"fallback_of_message_id" uuid,
	"cost_amount" numeric(19, 4),
	"cost_currency" char(3),
	"attempts" smallint DEFAULT 0 NOT NULL,
	"error_code" text,
	"error_message" text,
	"idempotency_key" text NOT NULL,
	"is_test" boolean DEFAULT false NOT NULL,
	"render_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"send_options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_subject" CHECK (char_length("message"."subject") <= 998),
	CONSTRAINT "message_provider_id" CHECK (char_length("message"."provider_message_id") <= 256),
	CONSTRAINT "message_error_message" CHECK (char_length("message"."error_message") <= 2000),
	CONSTRAINT "message_attempts" CHECK ("message"."attempts" BETWEEN 0 AND 5)
);
--> statement-breakpoint
ALTER TABLE "message" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "message_content" (
	"message_id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"html" text,
	"text" text,
	"content" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "message_content" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "message_daily_stat" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"day" date NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid,
	"node_id" text,
	"notification_key" text,
	"template_id" uuid,
	"channel" text NOT NULL,
	"ab_variant_key" text,
	"queued" integer DEFAULT 0 NOT NULL,
	"sent" integer DEFAULT 0 NOT NULL,
	"delivered" integer DEFAULT 0 NOT NULL,
	"dropped" integer DEFAULT 0 NOT NULL,
	"bounced_hard" integer DEFAULT 0 NOT NULL,
	"bounced_soft" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"opened" integer DEFAULT 0 NOT NULL,
	"opened_unique" integer DEFAULT 0 NOT NULL,
	"opened_human_unique" integer DEFAULT 0 NOT NULL,
	"clicked" integer DEFAULT 0 NOT NULL,
	"clicked_unique" integer DEFAULT 0 NOT NULL,
	"complained" integer DEFAULT 0 NOT NULL,
	"unsubscribed" integer DEFAULT 0 NOT NULL,
	"converted" integer DEFAULT 0 NOT NULL,
	"revenue_reporting_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"cost_reporting_amount" numeric(19, 4) DEFAULT '0' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "message_daily_stat" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "message_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"customer_id" uuid,
	"event_type" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"provider_event_id" text,
	"bounce_type" text,
	"bounce_code" text,
	"link_index" smallint,
	"url" text,
	"is_machine_open" boolean,
	"is_bot_click" boolean,
	"user_agent_hash" text,
	"ip_hash" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "message_event_bounce_code" CHECK (char_length("message_event"."bounce_code") <= 64),
	CONSTRAINT "message_event_url" CHECK (char_length("message_event"."url") <= 2048)
);
--> statement-breakpoint
ALTER TABLE "message_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "frequency_cap_policy" ADD CONSTRAINT "frequency_cap_policy_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_content" ADD CONSTRAINT "message_content_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_content" ADD CONSTRAINT "message_content_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_daily_stat" ADD CONSTRAINT "message_daily_stat_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_event" ADD CONSTRAINT "message_event_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_frequency_cap_policy_active" ON "frequency_cap_policy" USING btree ("environment_id","is_active");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_message_idempotency" ON "message" USING btree ("environment_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "ix_message_customer" ON "message" USING btree ("environment_id","customer_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ix_message_journey" ON "message" USING btree ("environment_id","journey_id","node_id","created_at");--> statement-breakpoint
CREATE INDEX "ix_message_broadcast" ON "message" USING btree ("environment_id","broadcast_id","status");--> statement-breakpoint
CREATE INDEX "ix_message_provider" ON "message" USING btree ("environment_id","provider_message_id");--> statement-breakpoint
CREATE INDEX "ix_message_due" ON "message" USING btree ("environment_id","status","scheduled_for") WHERE "message"."status" IN ('queued','scheduled');--> statement-breakpoint
CREATE INDEX "ix_message_address" ON "message" USING btree ("environment_id","to_address_hash","created_at");--> statement-breakpoint
CREATE INDEX "ix_message_created" ON "message" USING btree ("environment_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ix_message_content_created" ON "message_content" USING btree ("environment_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_message_daily_stat_key" ON "message_daily_stat" USING btree ("environment_id","day","source_type",COALESCE("source_id", '00000000-0000-0000-0000-000000000000'::uuid),COALESCE("node_id", ''),COALESCE("notification_key", ''),COALESCE("template_id", '00000000-0000-0000-0000-000000000000'::uuid),"channel",COALESCE("ab_variant_key", ''));--> statement-breakpoint
CREATE INDEX "ix_message_daily_stat_day" ON "message_daily_stat" USING btree ("environment_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_message_event_provider" ON "message_event" USING btree ("environment_id","provider_event_id") WHERE "message_event"."provider_event_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_message_event_message" ON "message_event" USING btree ("environment_id","message_id","occurred_at");--> statement-breakpoint
CREATE INDEX "ix_message_event_type" ON "message_event" USING btree ("environment_id","event_type","occurred_at");--> statement-breakpoint
CREATE INDEX "ix_message_event_customer" ON "message_event" USING btree ("environment_id","customer_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "frequency_cap_policy" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "message" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "message_content" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "message_daily_stat" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "message_event" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));