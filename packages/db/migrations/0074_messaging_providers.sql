CREATE TABLE "messaging_channel_config" (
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
	"channel" text NOT NULL,
	"provider" text NOT NULL,
	"integration_connection_id" uuid,
	"name" text NOT NULL,
	"purpose" text DEFAULT 'all' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"health" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"rate_limit_per_second" numeric(10, 2) DEFAULT '10' NOT NULL,
	"daily_quota" integer,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"webhook_signing_secret_ref" text,
	"tracking_domain" text,
	"tracking_domain_status" text,
	"tracking_domain_checked_at" timestamp with time zone,
	"sms_settings" jsonb,
	CONSTRAINT "messaging_channel_config_name" CHECK (char_length("messaging_channel_config"."name") BETWEEN 1 AND 80),
	CONSTRAINT "messaging_channel_config_rate" CHECK ("messaging_channel_config"."rate_limit_per_second" BETWEEN 0.1 AND 10000),
	CONSTRAINT "messaging_channel_config_connection" CHECK ("messaging_channel_config"."integration_connection_id" IS NOT NULL OR "messaging_channel_config"."provider" IN ('platform_email','platform_sms'))
);
--> statement-breakpoint
ALTER TABLE "messaging_channel_config" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "sender_identity" (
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
	"channel" text NOT NULL,
	"channel_config_id" uuid,
	"from_email" text,
	"from_name" text,
	"reply_to_email" text,
	"domain" text,
	"dns_records" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"verification_status" text DEFAULT 'pending' NOT NULL,
	"status_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"dmarc_policy" text,
	"last_checked_at" timestamp with time zone,
	"sms_sender" text,
	"sms_sender_type" text,
	"viber_sender_name" text,
	"viber_service_id" text,
	"countries" char(2)[] DEFAULT '{}'::char(2)[] NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"channel_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	CONSTRAINT "sender_identity_from_name" CHECK (char_length("sender_identity"."from_name") <= 80),
	CONSTRAINT "sender_identity_email_from" CHECK ("sender_identity"."channel" <> 'email' OR "sender_identity"."from_email" IS NOT NULL),
	CONSTRAINT "sender_identity_viber_name" CHECK (char_length("sender_identity"."viber_sender_name") <= 28)
);
--> statement-breakpoint
ALTER TABLE "sender_identity" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "messaging_channel_config" ADD CONSTRAINT "messaging_channel_config_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging_channel_config" ADD CONSTRAINT "messaging_channel_config_integration_connection_id_integration_connection_id_fk" FOREIGN KEY ("integration_connection_id") REFERENCES "public"."integration_connection"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sender_identity" ADD CONSTRAINT "sender_identity_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sender_identity" ADD CONSTRAINT "sender_identity_channel_config_id_messaging_channel_config_id_fk" FOREIGN KEY ("channel_config_id") REFERENCES "public"."messaging_channel_config"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_messaging_channel_config_routing" ON "messaging_channel_config" USING btree ("environment_id","channel","purpose","is_default");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_messaging_channel_config_default" ON "messaging_channel_config" USING btree ("environment_id","channel","purpose") WHERE "messaging_channel_config"."is_default";--> statement-breakpoint
CREATE INDEX "ix_sender_identity_default" ON "sender_identity" USING btree ("environment_id","channel","is_default");--> statement-breakpoint
CREATE INDEX "ix_sender_identity_check" ON "sender_identity" USING btree ("environment_id","verification_status","last_checked_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_sender_identity_from_email" ON "sender_identity" USING btree ("environment_id","channel",lower("from_email")) WHERE "sender_identity"."from_email" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_sender_identity_one_default" ON "sender_identity" USING btree ("environment_id","channel") WHERE "sender_identity"."is_default";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "messaging_channel_config" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "sender_identity" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));