CREATE TABLE "channel" (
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
	"slug" text NOT NULL,
	"code" text NOT NULL,
	"channel_type" text DEFAULT 'online_store' NOT NULL,
	"description" text,
	"currency_code" char(3) NOT NULL,
	"default_country" char(2) NOT NULL,
	"default_locale" text NOT NULL,
	"status" text DEFAULT 'inactive' NOT NULL,
	"status_reason" text,
	"first_activated_at" timestamp with time zone,
	"activated_at" timestamp with time zone,
	"deactivated_at" timestamp with time zone,
	"is_default" boolean DEFAULT false NOT NULL,
	"timezone" text,
	"storefront_base_url" text,
	"url_templates" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"allowed_origins" text[] DEFAULT '{}'::text[] NOT NULL,
	"owner_app_id" uuid,
	"integration_connection_id" uuid,
	"color" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"external_reference" text,
	CONSTRAINT "channel_name_length" CHECK (char_length("channel"."name") between 1 and 100),
	CONSTRAINT "channel_slug_format" CHECK ("channel"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length("channel"."slug") <= 64),
	CONSTRAINT "channel_code_format" CHECK ("channel"."code" ~ '^[A-Z0-9]{1,10}$'),
	CONSTRAINT "channel_description_length" CHECK (char_length("channel"."description") <= 1000),
	CONSTRAINT "channel_color_format" CHECK ("channel"."color" ~ '^#[0-9A-Fa-f]{6}$'),
	CONSTRAINT "channel_base_url_format" CHECK ("channel"."storefront_base_url" is null or ("channel"."storefront_base_url" ~ '^https?://' and "channel"."storefront_base_url" !~ '/$' and char_length("channel"."storefront_base_url") <= 2048)),
	CONSTRAINT "channel_allowed_origins_size" CHECK (cardinality("channel"."allowed_origins") <= 20),
	CONSTRAINT "channel_type_enum" CHECK ("channel"."channel_type" IN ('online_store', 'marketplace', 'pos', 'b2b', 'mobile_app', 'social', 'other')),
	CONSTRAINT "channel_status_enum" CHECK ("channel"."status" IN ('active', 'inactive', 'deleting'))
);
--> statement-breakpoint
ALTER TABLE "channel" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "channel_country" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"country_code" char(2) NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	CONSTRAINT "channel_country_environment_id_channel_id_country_code_pk" PRIMARY KEY("environment_id","channel_id","country_code")
);
--> statement-breakpoint
ALTER TABLE "channel_country" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "channel_locale" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	CONSTRAINT "channel_locale_environment_id_channel_id_locale_pk" PRIMARY KEY("environment_id","channel_id","locale")
);
--> statement-breakpoint
ALTER TABLE "channel_locale" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "environment_locale" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"locale" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"display_name" text,
	"fallback_locale" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"text_direction" text DEFAULT 'ltr' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	"updated_by_type" text,
	"updated_by_id" uuid,
	CONSTRAINT "environment_locale_environment_id_locale_pk" PRIMARY KEY("environment_id","locale"),
	CONSTRAINT "environment_locale_not_own_fallback" CHECK ("environment_locale"."fallback_locale" is distinct from "environment_locale"."locale"),
	CONSTRAINT "environment_locale_default_active" CHECK (not "environment_locale"."is_default" or "environment_locale"."is_active"),
	CONSTRAINT "environment_locale_display_name_length" CHECK (char_length("environment_locale"."display_name") <= 64),
	CONSTRAINT "environment_locale_direction_enum" CHECK ("environment_locale"."text_direction" IN ('ltr', 'rtl'))
);
--> statement-breakpoint
ALTER TABLE "environment_locale" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_currency_code_currency_code_fk" FOREIGN KEY ("currency_code") REFERENCES "public"."currency"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_default_country_country_code_fk" FOREIGN KEY ("default_country") REFERENCES "public"."country"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_default_locale_fk" FOREIGN KEY ("environment_id","default_locale") REFERENCES "public"."environment_locale"("environment_id","locale") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_country" ADD CONSTRAINT "channel_country_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_country" ADD CONSTRAINT "channel_country_country_code_country_code_fk" FOREIGN KEY ("country_code") REFERENCES "public"."country"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_locale" ADD CONSTRAINT "channel_locale_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_locale" ADD CONSTRAINT "channel_locale_locale_fk" FOREIGN KEY ("environment_id","locale") REFERENCES "public"."environment_locale"("environment_id","locale") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment_locale" ADD CONSTRAINT "environment_locale_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment_locale" ADD CONSTRAINT "environment_locale_fallback_fk" FOREIGN KEY ("environment_id","fallback_locale") REFERENCES "public"."environment_locale"("environment_id","locale") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_channel_slug" ON "channel" USING btree ("environment_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_channel_code" ON "channel" USING btree ("environment_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_channel_name" ON "channel" USING btree ("environment_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "uq_channel_default" ON "channel" USING btree ("environment_id") WHERE "channel"."is_default";--> statement-breakpoint
CREATE UNIQUE INDEX "uq_channel_extref" ON "channel" USING btree ("environment_id","external_reference") WHERE "channel"."external_reference" is not null;--> statement-breakpoint
CREATE INDEX "ix_channel_status" ON "channel" USING btree ("environment_id","status","sort_order");--> statement-breakpoint
CREATE INDEX "ix_channel_country_country" ON "channel_country" USING btree ("environment_id","country_code");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_env_locale_default" ON "environment_locale" USING btree ("environment_id") WHERE "environment_locale"."is_default";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "channel" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "channel_country" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "channel_locale" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "environment_locale" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));