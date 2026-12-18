CREATE TABLE "hosted_checkout_channel_settings" (
	"channel_id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"domain_id" uuid,
	"store_url" text,
	"cart_url" text,
	"confirmation_mode" text DEFAULT 'hosted_page' NOT NULL,
	"success_url_template" text,
	"allowed_return_origins" text[] DEFAULT '{}'::text[] NOT NULL,
	"recovery_target" text DEFAULT 'auto' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_type" text,
	"updated_by_id" uuid,
	CONSTRAINT "hccs_confirmation_enum" CHECK ("hosted_checkout_channel_settings"."confirmation_mode" IN ('hosted_page', 'redirect')),
	CONSTRAINT "hccs_recovery_enum" CHECK ("hosted_checkout_channel_settings"."recovery_target" IN ('auto', 'storefront', 'hosted_checkout')),
	CONSTRAINT "hccs_success_url_required" CHECK ("hosted_checkout_channel_settings"."confirmation_mode" <> 'redirect' OR "hosted_checkout_channel_settings"."success_url_template" IS NOT NULL),
	CONSTRAINT "hccs_store_url_length" CHECK (char_length("hosted_checkout_channel_settings"."store_url") <= 2048),
	CONSTRAINT "hccs_cart_url_length" CHECK (char_length("hosted_checkout_channel_settings"."cart_url") <= 2048),
	CONSTRAINT "hccs_success_url_length" CHECK (char_length("hosted_checkout_channel_settings"."success_url_template") <= 2048),
	CONSTRAINT "hccs_origins_count" CHECK (cardinality("hosted_checkout_channel_settings"."allowed_return_origins") <= 20)
);
--> statement-breakpoint
ALTER TABLE "hosted_checkout_channel_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "hosted_checkout_settings" (
	"environment_id" uuid PRIMARY KEY DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"status" text DEFAULT 'disabled' NOT NULL,
	"enabled_at" timestamp with time zone,
	"publishable_key_id" uuid,
	"logo_asset_id" uuid,
	"logo_height_px" smallint DEFAULT 32 NOT NULL,
	"icon_asset_id" uuid,
	"colors" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"font" text DEFAULT 'system_sans' NOT NULL,
	"corner_style" text DEFAULT 'rounded' NOT NULL,
	"header_alignment" text DEFAULT 'center' NOT NULL,
	"notice" text,
	"summary_on_mobile" text DEFAULT 'collapsed' NOT NULL,
	"show_express_checkout" boolean DEFAULT true NOT NULL,
	"cart_permalinks_enabled" boolean DEFAULT false NOT NULL,
	"permalink_max_lines" smallint DEFAULT 20 NOT NULL,
	"order_page_enabled" boolean DEFAULT true NOT NULL,
	"order_page_ttl_days" smallint DEFAULT 90 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_type" text,
	"updated_by_id" uuid,
	CONSTRAINT "hcs_status_enum" CHECK ("hosted_checkout_settings"."status" IN ('disabled', 'enabled')),
	CONSTRAINT "hcs_font_enum" CHECK ("hosted_checkout_settings"."font" IN ('system_sans', 'system_serif', 'inter', 'work_sans', 'lora', 'source_serif')),
	CONSTRAINT "hcs_corner_enum" CHECK ("hosted_checkout_settings"."corner_style" IN ('sharp', 'rounded', 'pill')),
	CONSTRAINT "hcs_alignment_enum" CHECK ("hosted_checkout_settings"."header_alignment" IN ('left', 'center')),
	CONSTRAINT "hcs_summary_enum" CHECK ("hosted_checkout_settings"."summary_on_mobile" IN ('collapsed', 'expanded')),
	CONSTRAINT "hcs_logo_height_range" CHECK ("hosted_checkout_settings"."logo_height_px" BETWEEN 20 AND 64),
	CONSTRAINT "hcs_notice_length" CHECK (char_length("hosted_checkout_settings"."notice") <= 280),
	CONSTRAINT "hcs_permalink_lines_range" CHECK ("hosted_checkout_settings"."permalink_max_lines" BETWEEN 1 AND 50),
	CONSTRAINT "hcs_order_page_ttl_range" CHECK ("hosted_checkout_settings"."order_page_ttl_days" BETWEEN 1 AND 365),
	CONSTRAINT "hcs_colors_object" CHECK (jsonb_typeof("hosted_checkout_settings"."colors") = 'object')
);
--> statement-breakpoint
ALTER TABLE "hosted_checkout_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "hosted_checkout_settings_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"locale" text NOT NULL,
	"notice" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hosted_checkout_settings_translation_environment_id_locale_pk" PRIMARY KEY("environment_id","locale"),
	CONSTRAINT "hcst_notice_length" CHECK (char_length("hosted_checkout_settings_translation"."notice") <= 280)
);
--> statement-breakpoint
ALTER TABLE "hosted_checkout_settings_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "hosted_checkout_channel_settings" ADD CONSTRAINT "hosted_checkout_channel_settings_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_checkout_channel_settings" ADD CONSTRAINT "hosted_checkout_channel_settings_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_checkout_settings" ADD CONSTRAINT "hosted_checkout_settings_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_checkout_settings" ADD CONSTRAINT "hosted_checkout_settings_publishable_key_id_api_key_id_fk" FOREIGN KEY ("publishable_key_id") REFERENCES "public"."api_key"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_checkout_settings" ADD CONSTRAINT "hosted_checkout_settings_logo_asset_id_asset_id_fk" FOREIGN KEY ("logo_asset_id") REFERENCES "public"."asset"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_checkout_settings" ADD CONSTRAINT "hosted_checkout_settings_icon_asset_id_asset_id_fk" FOREIGN KEY ("icon_asset_id") REFERENCES "public"."asset"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_checkout_settings_translation" ADD CONSTRAINT "hosted_checkout_settings_translation_environment_id_hosted_checkout_settings_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."hosted_checkout_settings"("environment_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "hosted_checkout_channel_settings" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "hosted_checkout_settings" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "hosted_checkout_settings_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
-- F30 / F26 §5.1: the hosted checkout message namespace, and the shopper languages of the first
-- merchant (Bosnia and Herzegovina): `bs` and `sr` (Latin script) join `hr` as beta
-- storefront-message locales.
INSERT INTO "ui_namespace" ("key", "owner_module", "surface", "load") VALUES
  ('hosted_checkout', 'F30', 'storefront_messages', 'route');
--> statement-breakpoint
INSERT INTO "ui_locale" ("code", "english_name", "native_name", "direction", "status", "fallback_chain", "plural_categories", "ordinal_categories", "surfaces", "is_pseudo", "visibility", "sort") VALUES
  ('bs', 'Bosnian', 'Bosanski', 'ltr', 'beta', '{en}', '{one,few,other}', '{other}', '{storefront_messages}', false, 'everyone', 217),
  ('sr', 'Serbian', 'Srpski', 'ltr', 'beta', '{en}', '{one,few,other}', '{other}', '{storefront_messages}', false, 'everyone', 218);
--> statement-breakpoint
UPDATE "ui_locale" SET "status" = 'beta', "visibility" = 'everyone' WHERE "code" = 'hr';
