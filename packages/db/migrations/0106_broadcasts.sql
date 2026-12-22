CREATE TABLE "attribution_signal" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"order_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attribution_signal_environment_id_event_id_pk" PRIMARY KEY("environment_id","event_id")
);
--> statement-breakpoint
ALTER TABLE "attribution_signal" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "broadcast" (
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
	"status" text DEFAULT 'draft' NOT NULL,
	"channel" text DEFAULT 'email' NOT NULL,
	"audience" jsonb DEFAULT '{"include_segment_ids":[]}'::jsonb NOT NULL,
	"template_id" uuid,
	"template_version_id" uuid,
	"sender_identity_id" uuid,
	"topic_id" uuid,
	"send_mode" text,
	"send_at" timestamp with time zone,
	"audience_snapshot_at" timestamp with time zone,
	"recipient_count" integer,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	CONSTRAINT "broadcast_name" CHECK (char_length("broadcast"."name") BETWEEN 1 AND 120)
);
--> statement-breakpoint
ALTER TABLE "broadcast" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "broadcast_recipient" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"broadcast_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"queued_at" timestamp with time zone,
	CONSTRAINT "broadcast_recipient_environment_id_broadcast_id_customer_id_pk" PRIMARY KEY("environment_id","broadcast_id","customer_id")
);
--> statement-breakpoint
ALTER TABLE "broadcast_recipient" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "conversion_attribution" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"customer_id" uuid,
	"model" text NOT NULL,
	"touch_type" text NOT NULL,
	"message_id" uuid,
	"source_type" text NOT NULL,
	"journey_id" uuid,
	"journey_version_id" uuid,
	"enrollment_id" uuid,
	"node_id" text,
	"broadcast_id" uuid,
	"template_id" uuid,
	"channel" text,
	"touch_at" timestamp with time zone NOT NULL,
	"order_created_at" timestamp with time zone NOT NULL,
	"window_hours" integer NOT NULL,
	"revenue_amount" numeric(19, 4) NOT NULL,
	"currency" char(3) NOT NULL,
	"refunded_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "conversion_attribution" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "automation_settings" ALTER COLUMN "attribution_open_window_hours" SET DEFAULT 0;--> statement-breakpoint
ALTER TABLE "broadcast" ADD CONSTRAINT "broadcast_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broadcast_recipient" ADD CONSTRAINT "broadcast_recipient_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broadcast_recipient" ADD CONSTRAINT "broadcast_recipient_broadcast_id_broadcast_id_fk" FOREIGN KEY ("broadcast_id") REFERENCES "public"."broadcast"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broadcast_recipient" ADD CONSTRAINT "broadcast_recipient_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversion_attribution" ADD CONSTRAINT "conversion_attribution_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_attribution_signal_pending" ON "attribution_signal" USING btree ("environment_id","created_at") WHERE "attribution_signal"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "ix_broadcast_due" ON "broadcast" USING btree ("environment_id","status","send_at");--> statement-breakpoint
CREATE INDEX "ix_broadcast_created" ON "broadcast" USING btree ("environment_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ix_broadcast_recipient_waiting" ON "broadcast_recipient" USING btree ("environment_id","broadcast_id") WHERE "broadcast_recipient"."queued_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_conversion_attribution_order" ON "conversion_attribution" USING btree ("environment_id","order_id") WHERE "conversion_attribution"."model" = 'last_touch';--> statement-breakpoint
CREATE INDEX "ix_conversion_attribution_journey" ON "conversion_attribution" USING btree ("environment_id","journey_id","created_at");--> statement-breakpoint
CREATE INDEX "ix_conversion_attribution_broadcast" ON "conversion_attribution" USING btree ("environment_id","broadcast_id");--> statement-breakpoint
CREATE INDEX "ix_conversion_attribution_message" ON "conversion_attribution" USING btree ("environment_id","message_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attribution_signal" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "broadcast" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "broadcast_recipient" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "conversion_attribution" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
-- F19.20, 03 R-31: opens earn no revenue unless the merchant turns it on. 24 was the old default.
UPDATE "automation_settings" SET "attribution_open_window_hours" = 0 WHERE "attribution_open_window_hours" = 24;
