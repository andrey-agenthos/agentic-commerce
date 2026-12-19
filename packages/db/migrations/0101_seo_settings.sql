CREATE TABLE "seo_settings" (
	"environment_id" uuid PRIMARY KEY DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"url_patterns" jsonb DEFAULT '{"home":"/","product":"/products/{slug}","category":"/c/{path}","collection":"/collections/{slug}","brand":"/brands/{slug}","page":"/{page_type.url_prefix}/{slug}","search":"/search","variant_param":"variant"}'::jsonb NOT NULL,
	"locale_url_strategy" text DEFAULT 'path_prefix' NOT NULL,
	"prefix_default_locale" boolean DEFAULT false NOT NULL,
	"trailing_slash" text DEFAULT 'never' NOT NULL,
	"lowercase_paths" boolean DEFAULT true NOT NULL,
	"title_templates" jsonb DEFAULT '{"product":{"default":"{name} | {store_name}"},"category":{"default":"{name} | {store_name}"},"collection":{"default":"{name} | {store_name}"},"brand":{"default":"{name} | {store_name}"},"page":{"default":"{title} | {store_name}"},"home":{"default":"{store_name}"}}'::jsonb NOT NULL,
	"description_templates" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"apply_template_to_custom_titles" boolean DEFAULT false NOT NULL,
	"default_meta_description" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"default_og_image_asset_id" uuid,
	"twitter_site" text,
	"facebook_app_id" text,
	"verification_tags" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"robots_txt" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sitemap_config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"hreflang_strategy" text DEFAULT 'channel_locales' NOT NULL,
	"hreflang_groups" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"canonical_strategy" text DEFAULT 'self' NOT NULL,
	"primary_channel_id" uuid,
	"organization" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"website_search_action" jsonb DEFAULT '{"enabled":true,"target_template":"{storefront_url}/search?q={search_term_string}"}'::jsonb NOT NULL,
	"breadcrumbs" jsonb DEFAULT '{"enabled":true,"include_home":true,"home_label":{"en":"Home"}}'::jsonb NOT NULL,
	"structured_data_enabled" jsonb DEFAULT '{"product":true,"category":true,"collection":true,"brand":true,"page":true,"organization":true,"website":true,"breadcrumbs":true}'::jsonb NOT NULL,
	"auto_redirect_on_slug_change" boolean DEFAULT true NOT NULL,
	"deleted_entity_behavior" jsonb DEFAULT '{"product":"redirect_parent","category":"redirect_parent","collection":"gone","brand":"gone","page":"gone"}'::jsonb NOT NULL,
	"audit_config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_type" text,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "seo_settings_twitter_site" CHECK ("seo_settings"."twitter_site" IS NULL OR "seo_settings"."twitter_site" ~ '^@[A-Za-z0-9_]{1,15}$'),
	CONSTRAINT "seo_settings_facebook_app_id" CHECK ("seo_settings"."facebook_app_id" IS NULL OR "seo_settings"."facebook_app_id" ~ '^[0-9]{1,32}$')
);
--> statement-breakpoint
ALTER TABLE "seo_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "seo_settings" ADD CONSTRAINT "seo_settings_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo_settings" ADD CONSTRAINT "seo_settings_default_og_image_asset_id_asset_id_fk" FOREIGN KEY ("default_og_image_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo_settings" ADD CONSTRAINT "seo_settings_primary_channel_id_channel_id_fk" FOREIGN KEY ("primary_channel_id") REFERENCES "public"."channel"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "seo_settings" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));