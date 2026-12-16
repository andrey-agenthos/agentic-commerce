CREATE TABLE "messaging_consent" (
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
	"customer_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"topic_id" uuid,
	"status" text DEFAULT 'not_set' NOT NULL,
	"address_hash" text,
	"source" text NOT NULL,
	"source_detail" text,
	"consented_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"double_opt_in_sent_at" timestamp with time zone,
	"double_opt_in_confirmed_at" timestamp with time zone,
	"double_opt_in_expires_at" timestamp with time zone,
	"consent_text" text,
	"ip_address" "inet",
	"user_agent" text,
	"channel_id" uuid,
	CONSTRAINT "messaging_consent_source_detail" CHECK (char_length("messaging_consent"."source_detail") <= 256),
	CONSTRAINT "messaging_consent_text" CHECK (char_length("messaging_consent"."consent_text") <= 2000),
	CONSTRAINT "messaging_consent_user_agent" CHECK (char_length("messaging_consent"."user_agent") <= 512)
);
--> statement-breakpoint
ALTER TABLE "messaging_consent" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "messaging_consent_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"topic_id" uuid,
	"old_status" text NOT NULL,
	"new_status" text NOT NULL,
	"source" text NOT NULL,
	"source_detail" text,
	"address_hash" text,
	"consent_text" text,
	"ip_address" "inet",
	"user_agent" text,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"message_id" uuid,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "messaging_consent_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "subscription_topic" (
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
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"channels" text[] DEFAULT '{email}'::text[] NOT NULL,
	"default_status" text DEFAULT 'opted_out' NOT NULL,
	"is_public" boolean DEFAULT true NOT NULL,
	"requires_double_opt_in" boolean DEFAULT false NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	CONSTRAINT "subscription_topic_key" CHECK ("subscription_topic"."key" ~ '^[a-z][a-z0-9_]{0,63}$'),
	CONSTRAINT "subscription_topic_name" CHECK (char_length("subscription_topic"."name") BETWEEN 1 AND 80),
	CONSTRAINT "subscription_topic_description" CHECK (char_length("subscription_topic"."description") <= 300),
	CONSTRAINT "subscription_topic_channels" CHECK (cardinality("subscription_topic"."channels") >= 1)
);
--> statement-breakpoint
ALTER TABLE "subscription_topic" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "subscription_topic_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"subscription_topic_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text,
	"description" text,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscription_topic_translation_subscription_topic_id_locale_pk" PRIMARY KEY("subscription_topic_id","locale"),
	CONSTRAINT "subscription_topic_translation_name" CHECK (char_length("subscription_topic_translation"."name") <= 80),
	CONSTRAINT "subscription_topic_translation_description" CHECK (char_length("subscription_topic_translation"."description") <= 300)
);
--> statement-breakpoint
ALTER TABLE "subscription_topic_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "suppression_entry" (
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
	"address_hash" text NOT NULL,
	"address_masked" text NOT NULL,
	"reason" text NOT NULL,
	"scope" text NOT NULL,
	"source_message_id" uuid,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"expires_at" timestamp with time zone,
	"is_active" boolean DEFAULT true NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by_type" text,
	"removed_by_id" uuid,
	"removal_reason" text,
	CONSTRAINT "suppression_entry_removal_reason" CHECK (char_length("suppression_entry"."removal_reason") <= 500)
);
--> statement-breakpoint
ALTER TABLE "suppression_entry" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "messaging_consent" ADD CONSTRAINT "messaging_consent_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging_consent" ADD CONSTRAINT "messaging_consent_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging_consent" ADD CONSTRAINT "messaging_consent_topic_id_subscription_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."subscription_topic"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging_consent" ADD CONSTRAINT "messaging_consent_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging_consent_event" ADD CONSTRAINT "messaging_consent_event_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging_consent_event" ADD CONSTRAINT "messaging_consent_event_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_topic" ADD CONSTRAINT "subscription_topic_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_topic_translation" ADD CONSTRAINT "subscription_topic_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_topic_translation" ADD CONSTRAINT "subscription_topic_translation_subscription_topic_id_subscription_topic_id_fk" FOREIGN KEY ("subscription_topic_id") REFERENCES "public"."subscription_topic"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suppression_entry" ADD CONSTRAINT "suppression_entry_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_messaging_consent_target" ON "messaging_consent" USING btree ("environment_id","customer_id","channel",COALESCE("topic_id", '00000000-0000-0000-0000-000000000000'::uuid));--> statement-breakpoint
CREATE INDEX "ix_messaging_consent_status" ON "messaging_consent" USING btree ("environment_id","channel","topic_id","status");--> statement-breakpoint
CREATE INDEX "ix_messaging_consent_address" ON "messaging_consent" USING btree ("environment_id","address_hash");--> statement-breakpoint
CREATE INDEX "ix_messaging_consent_pending" ON "messaging_consent" USING btree ("environment_id","double_opt_in_expires_at") WHERE "messaging_consent"."status" = 'pending_confirmation';--> statement-breakpoint
CREATE INDEX "ix_messaging_consent_event_customer" ON "messaging_consent_event" USING btree ("environment_id","customer_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "ux_subscription_topic_key" ON "subscription_topic" USING btree ("environment_id","key");--> statement-breakpoint
CREATE INDEX "ix_subscription_topic_sort" ON "subscription_topic" USING btree ("environment_id","status","sort");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_suppression_entry_active" ON "suppression_entry" USING btree ("environment_id","channel","address_hash") WHERE "suppression_entry"."is_active";--> statement-breakpoint
CREATE INDEX "ix_suppression_entry_reason" ON "suppression_entry" USING btree ("environment_id","reason","created_at");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "messaging_consent" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "messaging_consent_event" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "subscription_topic" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "subscription_topic_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "suppression_entry" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));