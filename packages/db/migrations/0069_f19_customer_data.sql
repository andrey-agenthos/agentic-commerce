CREATE TABLE "automation_settings" (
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
	"tracking_consent_mode" text DEFAULT 'required' NOT NULL,
	"event_retention_days" integer DEFAULT 395 NOT NULL,
	"message_body_retention_days" integer DEFAULT 30 NOT NULL,
	"auto_register_events" boolean DEFAULT true NOT NULL,
	"auto_register_attributes" boolean DEFAULT false NOT NULL,
	"bot_filtering_enabled" boolean DEFAULT true NOT NULL,
	"auto_capture" jsonb DEFAULT '{"enabled":true,"events":{"search_performed":"server","added_to_cart":"server","removed_from_cart":"server","checkout_started":"server","checkout_step_completed":"server","product_list_viewed":"client","product_viewed":"client","page_viewed":"client"}}'::jsonb NOT NULL,
	"tracking_health_thresholds" jsonb DEFAULT '{"order_session_link_pct":70,"min_daily_sessions":20,"schema_mismatch_pct":5}'::jsonb NOT NULL,
	"attribution_click_window_hours" integer DEFAULT 120 NOT NULL,
	"attribution_open_window_hours" integer DEFAULT 24 NOT NULL,
	"attribution_event" text DEFAULT 'order_created' NOT NULL,
	"attribution_include_transactional" boolean DEFAULT false NOT NULL,
	"default_timezone_fallback" text,
	"quiet_hours" jsonb DEFAULT '{"sms":{"enabled":true,"start":"21:00","end":"08:00","days":[1,2,3,4,5,6,7]},"push":{"enabled":true,"start":"21:00","end":"08:00","days":[1,2,3,4,5,6,7]},"whatsapp":{"enabled":true,"start":"21:00","end":"08:00","days":[1,2,3,4,5,6,7]},"viber":{"enabled":true,"start":"21:00","end":"08:00","days":[1,2,3,4,5,6,7]},"email":{"enabled":false}}'::jsonb NOT NULL,
	"send_time_default_hour" smallint DEFAULT 10 NOT NULL,
	"sandbox_allowlist" jsonb DEFAULT '{"emails":[],"domains":[],"phones":[]}'::jsonb NOT NULL,
	"is_marketing_paused" boolean DEFAULT false NOT NULL,
	"link_tracking_default" boolean DEFAULT true NOT NULL,
	"open_tracking_default" boolean DEFAULT true NOT NULL,
	"utm_defaults" jsonb DEFAULT '{"utm_source":"{{store.slug}}","utm_medium":"{{message.channel}}","utm_campaign":"{{campaign.utm_campaign | default: source.slug}}","utm_content":"{{source.node_key}}"}'::jsonb NOT NULL,
	"preference_center" jsonb DEFAULT '{"mode":"hosted","headless_url":null,"show_global_unsubscribe":true,"logo_asset_id":null,"accent_color":"#111111"}'::jsonb NOT NULL,
	"one_click_unsubscribe_scope" text DEFAULT 'topic' NOT NULL,
	"double_opt_in" jsonb DEFAULT '{"email":{"mode":"countries","countries":["DE","AT","CH"]},"sms":{"mode":"always"},"whatsapp":{"mode":"always"},"viber":{"mode":"always"}}'::jsonb NOT NULL,
	"sunset_policy" jsonb DEFAULT '{"enabled":false,"action":"exclude_marketing"}'::jsonb NOT NULL,
	"profile_trait_settings" jsonb DEFAULT '{"rfm_window_days":365,"favorite_window_days":365,"engaged_days":90}'::jsonb NOT NULL,
	"reporting_currency" char(3),
	"channel_locale_policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"template_variables" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "automation_settings_event_retention" CHECK ("automation_settings"."event_retention_days" BETWEEN 90 AND 760),
	CONSTRAINT "automation_settings_body_retention" CHECK ("automation_settings"."message_body_retention_days" BETWEEN 7 AND 90),
	CONSTRAINT "automation_settings_click_window" CHECK ("automation_settings"."attribution_click_window_hours" BETWEEN 1 AND 720),
	CONSTRAINT "automation_settings_open_window" CHECK ("automation_settings"."attribution_open_window_hours" BETWEEN 0 AND 168),
	CONSTRAINT "automation_settings_send_hour" CHECK ("automation_settings"."send_time_default_hour" BETWEEN 0 AND 23),
	CONSTRAINT "automation_settings_tracking_consent_mode" CHECK ("automation_settings"."tracking_consent_mode" IN ('required','implied','disabled'))
);
--> statement-breakpoint
ALTER TABLE "automation_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "customer_attribute_definition" (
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
	"label" text NOT NULL,
	"description" text,
	"data_type" text NOT NULL,
	"enum_options" jsonb,
	"is_pii" boolean DEFAULT false NOT NULL,
	"is_writable_from_storefront" boolean DEFAULT false NOT NULL,
	"is_writable_by_customer" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"default_value" jsonb,
	"usage_count" integer DEFAULT 0 NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "customer_attribute_definition_key" CHECK ("customer_attribute_definition"."key" ~ '^[a-z][a-z0-9_]{0,63}$'),
	CONSTRAINT "customer_attribute_definition_label" CHECK (char_length("customer_attribute_definition"."label") BETWEEN 1 AND 120),
	CONSTRAINT "customer_attribute_definition_data_type" CHECK ("customer_attribute_definition"."data_type" IN ('string','number','boolean','date','datetime','enum','string_list','json')),
	CONSTRAINT "customer_attribute_definition_status" CHECK ("customer_attribute_definition"."status" IN ('active','inferred','archived'))
);
--> statement-breakpoint
ALTER TABLE "customer_attribute_definition" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "customer_profile" (
	"customer_id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"attributes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"traits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"timezone" text,
	"timezone_source" text,
	"locale" text,
	"first_seen_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"last_order_at" timestamp with time zone,
	"orders_count" integer DEFAULT 0 NOT NULL,
	"ltv_reporting_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"aov_reporting_amount" numeric(19, 4),
	"rfm_segment" text,
	"rfm_score" char(3),
	"predicted_next_order_at" timestamp with time zone,
	"favorite_category_id" uuid,
	"favorite_brand_id" uuid,
	"engagement_status" text DEFAULT 'new' NOT NULL,
	"last_email_open_at" timestamp with time zone,
	"last_email_click_at" timestamp with time zone,
	"best_send_hour" smallint,
	"is_test_profile" boolean DEFAULT false NOT NULL,
	"traits_computed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "customer_profile_rfm_score" CHECK ("customer_profile"."rfm_score" ~ '^[1-5]{3}$'),
	CONSTRAINT "customer_profile_best_send_hour" CHECK ("customer_profile"."best_send_hour" BETWEEN 0 AND 23),
	CONSTRAINT "customer_profile_attributes_size" CHECK (pg_column_size("customer_profile"."attributes") <= 65536)
);
--> statement-breakpoint
ALTER TABLE "customer_profile" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "event_definition" (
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
	"kind" text NOT NULL,
	"display_name" text NOT NULL,
	"description" text,
	"status" text DEFAULT 'active' NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"properties_schema" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enforcement" text DEFAULT 'warn' NOT NULL,
	"allowed_sources" text[] DEFAULT '{storefront,server}'::text[] NOT NULL,
	"first_seen_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"volume_30d" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "event_definition_name" CHECK ("event_definition"."name" ~ '^[a-z][a-z0-9_.]{0,63}$'),
	CONSTRAINT "event_definition_kind" CHECK ("event_definition"."kind" IN ('behavioural','page','domain_projection','custom')),
	CONSTRAINT "event_definition_status" CHECK ("event_definition"."status" IN ('active','inferred','blocked')),
	CONSTRAINT "event_definition_enforcement" CHECK ("event_definition"."enforcement" IN ('none','warn','reject')),
	CONSTRAINT "event_definition_display_name" CHECK (char_length("event_definition"."display_name") BETWEEN 1 AND 120)
);
--> statement-breakpoint
ALTER TABLE "event_definition" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "automation_settings" ADD CONSTRAINT "automation_settings_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_attribute_definition" ADD CONSTRAINT "customer_attribute_definition_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_profile" ADD CONSTRAINT "customer_profile_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_profile" ADD CONSTRAINT "customer_profile_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_profile" ADD CONSTRAINT "customer_profile_favorite_category_id_category_id_fk" FOREIGN KEY ("favorite_category_id") REFERENCES "public"."category"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_profile" ADD CONSTRAINT "customer_profile_favorite_brand_id_brand_id_fk" FOREIGN KEY ("favorite_brand_id") REFERENCES "public"."brand"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_definition" ADD CONSTRAINT "event_definition_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_automation_settings_environment" ON "automation_settings" USING btree ("environment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_customer_attribute_definition_key" ON "customer_attribute_definition" USING btree ("environment_id","key");--> statement-breakpoint
CREATE INDEX "ix_customer_attribute_definition_status" ON "customer_attribute_definition" USING btree ("environment_id","status");--> statement-breakpoint
CREATE INDEX "ix_customer_profile_rfm" ON "customer_profile" USING btree ("environment_id","rfm_segment");--> statement-breakpoint
CREATE INDEX "ix_customer_profile_last_order" ON "customer_profile" USING btree ("environment_id","last_order_at");--> statement-breakpoint
CREATE INDEX "ix_customer_profile_next_order" ON "customer_profile" USING btree ("environment_id","predicted_next_order_at");--> statement-breakpoint
CREATE INDEX "ix_customer_profile_engagement" ON "customer_profile" USING btree ("environment_id","engagement_status");--> statement-breakpoint
CREATE INDEX "ix_customer_profile_attributes" ON "customer_profile" USING gin ("attributes" jsonb_path_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "ux_event_definition_name" ON "event_definition" USING btree ("environment_id","name");--> statement-breakpoint
CREATE INDEX "ix_event_definition_status" ON "event_definition" USING btree ("environment_id","status");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "automation_settings" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_attribute_definition" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_profile" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "event_definition" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));