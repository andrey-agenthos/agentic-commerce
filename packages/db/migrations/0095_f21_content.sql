CREATE TABLE "menu" (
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
	"placement" text DEFAULT 'custom' NOT NULL,
	"description" text,
	"max_depth" integer DEFAULT 3 NOT NULL,
	"channel_visibility" text DEFAULT 'all' NOT NULL,
	"channel_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"hide_unavailable_targets" boolean DEFAULT true NOT NULL,
	"item_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "menu_name_length" CHECK (char_length("menu"."name") BETWEEN 1 AND 128),
	CONSTRAINT "menu_description_length" CHECK (char_length("menu"."description") <= 500),
	CONSTRAINT "menu_max_depth_range" CHECK ("menu"."max_depth" BETWEEN 1 AND 5),
	CONSTRAINT "menu_item_count_range" CHECK ("menu"."item_count" BETWEEN 0 AND 500),
	CONSTRAINT "menu_selected_channels" CHECK ("menu"."channel_visibility" = 'all' OR cardinality("menu"."channel_ids") > 0)
);
--> statement-breakpoint
ALTER TABLE "menu" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "menu_item" (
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
	"menu_id" uuid NOT NULL,
	"parent_id" uuid,
	"depth" integer DEFAULT 0 NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"name" text NOT NULL,
	"link_type" text NOT NULL,
	"category_id" uuid,
	"collection_id" uuid,
	"page_id" uuid,
	"product_id" uuid,
	"brand_id" uuid,
	"url" text,
	"use_target_name" boolean DEFAULT false NOT NULL,
	"open_in_new_tab" boolean DEFAULT false NOT NULL,
	"rel" text[] DEFAULT '{}'::text[] NOT NULL,
	"badge" text,
	"badge_style" text,
	"image_asset_id" uuid,
	"description" text,
	"style_hint" text,
	"is_visible" boolean DEFAULT true NOT NULL,
	"channel_visibility" text DEFAULT 'all' NOT NULL,
	"channel_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"visible_from" timestamp with time zone,
	"visible_until" timestamp with time zone,
	CONSTRAINT "menu_item_name_length" CHECK (char_length("menu_item"."name") BETWEEN 1 AND 128),
	CONSTRAINT "menu_item_depth_range" CHECK ("menu_item"."depth" BETWEEN 0 AND 4),
	CONSTRAINT "menu_item_url_length" CHECK (char_length("menu_item"."url") <= 2048),
	CONSTRAINT "menu_item_badge_length" CHECK (char_length("menu_item"."badge") <= 24),
	CONSTRAINT "menu_item_description_length" CHECK (char_length("menu_item"."description") <= 255),
	CONSTRAINT "menu_item_style_hint_length" CHECK (char_length("menu_item"."style_hint") <= 64),
	CONSTRAINT "menu_item_one_target" CHECK (("menu_item"."category_id" IS NOT NULL) = ("menu_item"."link_type" = 'category')
        AND ("menu_item"."collection_id" IS NOT NULL) = ("menu_item"."link_type" = 'collection')
        AND ("menu_item"."page_id" IS NOT NULL) = ("menu_item"."link_type" = 'page')
        AND ("menu_item"."product_id" IS NOT NULL) = ("menu_item"."link_type" = 'product')
        AND ("menu_item"."brand_id" IS NOT NULL) = ("menu_item"."link_type" = 'brand')
        AND ("menu_item"."url" IS NOT NULL) = ("menu_item"."link_type" = 'url')),
	CONSTRAINT "menu_item_visible_window" CHECK ("menu_item"."visible_from" IS NULL OR "menu_item"."visible_until" IS NULL OR "menu_item"."visible_until" > "menu_item"."visible_from")
);
--> statement-breakpoint
ALTER TABLE "menu_item" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "menu_item_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text,
	"badge" text,
	"description" text,
	"url" text,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "menu_item_translation_environment_id_menu_item_id_locale_pk" PRIMARY KEY("environment_id","menu_item_id","locale"),
	CONSTRAINT "menu_item_translation_name_length" CHECK (char_length("menu_item_translation"."name") <= 128),
	CONSTRAINT "menu_item_translation_badge_length" CHECK (char_length("menu_item_translation"."badge") <= 24),
	CONSTRAINT "menu_item_translation_description_length" CHECK (char_length("menu_item_translation"."description") <= 255),
	CONSTRAINT "menu_item_translation_url_length" CHECK (char_length("menu_item_translation"."url") <= 2048)
);
--> statement-breakpoint
ALTER TABLE "menu_item_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "page" (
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
	"page_type_id" uuid NOT NULL,
	"title" text NOT NULL,
	"slug" text NOT NULL,
	"content" jsonb,
	"content_plaintext" text,
	"excerpt" text,
	"word_count" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"published_at" timestamp with time zone,
	"unpublish_at" timestamp with time zone,
	"first_published_at" timestamp with time zone,
	"channel_visibility" text DEFAULT 'all' NOT NULL,
	"channel_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"parent_page_id" uuid,
	"path_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"template" text,
	"seo_title" text,
	"seo_description" text,
	"seo_keywords" text[] DEFAULT '{}'::text[] NOT NULL,
	"og_image_asset_id" uuid,
	"canonical_url" text,
	"noindex" boolean DEFAULT false NOT NULL,
	"structured_data_overrides" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"external_reference" text,
	"preview_secret" text,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "page_title_length" CHECK (char_length("page"."title") BETWEEN 1 AND 255),
	CONSTRAINT "page_slug_length" CHECK (char_length("page"."slug") BETWEEN 1 AND 255),
	CONSTRAINT "page_excerpt_length" CHECK (char_length("page"."excerpt") <= 500),
	CONSTRAINT "page_seo_title_length" CHECK (char_length("page"."seo_title") <= 70),
	CONSTRAINT "page_seo_description_length" CHECK (char_length("page"."seo_description") <= 300),
	CONSTRAINT "page_template_length" CHECK (char_length("page"."template") <= 64),
	CONSTRAINT "page_published_has_date" CHECK ("page"."status" <> 'published' OR "page"."published_at" IS NOT NULL),
	CONSTRAINT "page_unpublish_after_publish" CHECK ("page"."unpublish_at" IS NULL OR "page"."published_at" IS NULL OR "page"."unpublish_at" > "page"."published_at"),
	CONSTRAINT "page_selected_channels" CHECK ("page"."channel_visibility" = 'all' OR cardinality("page"."channel_ids") > 0)
);
--> statement-breakpoint
ALTER TABLE "page" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "page_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"title" text,
	"slug" text,
	"content" jsonb,
	"content_plaintext" text,
	"excerpt" text,
	"seo_title" text,
	"seo_description" text,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_type" text,
	"updated_by_id" uuid,
	CONSTRAINT "page_translation_environment_id_page_id_locale_pk" PRIMARY KEY("environment_id","page_id","locale"),
	CONSTRAINT "page_translation_title_length" CHECK (char_length("page_translation"."title") <= 255),
	CONSTRAINT "page_translation_excerpt_length" CHECK (char_length("page_translation"."excerpt") <= 500),
	CONSTRAINT "page_translation_seo_title_length" CHECK (char_length("page_translation"."seo_title") <= 70),
	CONSTRAINT "page_translation_seo_description_length" CHECK (char_length("page_translation"."seo_description") <= 300)
);
--> statement-breakpoint
ALTER TABLE "page_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "page_type" (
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
	"description" text,
	"icon" text,
	"is_routable" boolean DEFAULT true NOT NULL,
	"url_prefix" text,
	"url_prefix_translations" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"has_content" boolean DEFAULT true NOT NULL,
	"allowed_blocks" text[],
	"is_hierarchical" boolean DEFAULT false NOT NULL,
	"nested_urls" boolean DEFAULT false NOT NULL,
	"structured_data_type" text DEFAULT 'web_page' NOT NULL,
	"role_attribute_map" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"default_sort" text DEFAULT 'published_at_desc' NOT NULL,
	"include_in_sitemap" boolean DEFAULT true NOT NULL,
	"sitemap_priority" numeric(2, 1),
	"sitemap_changefreq" text,
	"template_hint" text,
	"sort" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "page_type_name_length" CHECK (char_length("page_type"."name") BETWEEN 1 AND 128),
	CONSTRAINT "page_type_description_length" CHECK (char_length("page_type"."description") <= 1000),
	CONSTRAINT "page_type_url_prefix_format" CHECK ("page_type"."url_prefix" IS NULL OR "page_type"."url_prefix" = '' OR (char_length("page_type"."url_prefix") <= 100 AND "page_type"."url_prefix" ~ '^[a-z0-9]+(-[a-z0-9]+)*(/[a-z0-9]+(-[a-z0-9]+)*)*$')),
	CONSTRAINT "page_type_routable_prefix" CHECK (("page_type"."is_routable" AND "page_type"."url_prefix" IS NOT NULL) OR (NOT "page_type"."is_routable" AND "page_type"."url_prefix" IS NULL)),
	CONSTRAINT "page_type_nested_needs_hierarchy" CHECK (NOT "page_type"."nested_urls" OR "page_type"."is_hierarchical"),
	CONSTRAINT "page_type_sitemap_priority_range" CHECK ("page_type"."sitemap_priority" IS NULL OR "page_type"."sitemap_priority" BETWEEN 0 AND 1),
	CONSTRAINT "page_type_template_hint_length" CHECK (char_length("page_type"."template_hint") <= 64)
);
--> statement-breakpoint
ALTER TABLE "page_type" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "url_redirect" (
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
	"match_type" text DEFAULT 'exact' NOT NULL,
	"source_path" text NOT NULL,
	"source_path_normalized" text NOT NULL,
	"match_query" boolean DEFAULT false NOT NULL,
	"case_sensitive" boolean DEFAULT false NOT NULL,
	"channel_id" uuid,
	"locale" text,
	"apply_to_locale_variants" boolean DEFAULT true NOT NULL,
	"target_type" text NOT NULL,
	"target_path" text,
	"target_url" text,
	"target_entity_type" text,
	"target_entity_id" uuid,
	"status_code" integer DEFAULT 301 NOT NULL,
	"preserve_query" boolean DEFAULT true NOT NULL,
	"preserve_suffix" boolean DEFAULT true NOT NULL,
	"is_forced" boolean DEFAULT false NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"disabled_reason" text,
	"priority" integer DEFAULT 100 NOT NULL,
	"origin" text DEFAULT 'manual' NOT NULL,
	"origin_entity_type" text,
	"origin_entity_id" uuid,
	"starts_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"note" text,
	"hit_count" bigint DEFAULT 0 NOT NULL,
	"last_hit_at" timestamp with time zone,
	"import_job_id" uuid,
	CONSTRAINT "url_redirect_source_path" CHECK (left("url_redirect"."source_path", 1) = '/' AND char_length("url_redirect"."source_path") <= 2048),
	CONSTRAINT "url_redirect_status_code" CHECK ("url_redirect"."status_code" IN (301, 302, 307, 308, 410)),
	CONSTRAINT "url_redirect_gone" CHECK (("url_redirect"."status_code" = 410) = ("url_redirect"."target_type" = 'none')),
	CONSTRAINT "url_redirect_target" CHECK (("url_redirect"."target_path" IS NOT NULL) = ("url_redirect"."target_type" = 'path')
        AND ("url_redirect"."target_url" IS NOT NULL) = ("url_redirect"."target_type" = 'url')
        AND ("url_redirect"."target_entity_type" IS NOT NULL) = ("url_redirect"."target_type" = 'entity')
        AND ("url_redirect"."target_entity_id" IS NULL OR "url_redirect"."target_type" = 'entity')),
	CONSTRAINT "url_redirect_match_query" CHECK ("url_redirect"."match_type" = 'exact' OR NOT "url_redirect"."match_query"),
	CONSTRAINT "url_redirect_priority" CHECK ("url_redirect"."priority" BETWEEN 0 AND 1000),
	CONSTRAINT "url_redirect_window" CHECK ("url_redirect"."expires_at" IS NULL OR "url_redirect"."starts_at" IS NULL OR "url_redirect"."expires_at" > "url_redirect"."starts_at"),
	CONSTRAINT "url_redirect_note_length" CHECK (char_length("url_redirect"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "url_redirect" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "menu" ADD CONSTRAINT "menu_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_item" ADD CONSTRAINT "menu_item_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_item" ADD CONSTRAINT "menu_item_menu_id_menu_id_fk" FOREIGN KEY ("menu_id") REFERENCES "public"."menu"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_item" ADD CONSTRAINT "menu_item_parent_id_menu_item_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."menu_item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_item" ADD CONSTRAINT "menu_item_category_id_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."category"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_item" ADD CONSTRAINT "menu_item_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_item" ADD CONSTRAINT "menu_item_page_id_page_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."page"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_item" ADD CONSTRAINT "menu_item_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_item" ADD CONSTRAINT "menu_item_brand_id_brand_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brand"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_item" ADD CONSTRAINT "menu_item_image_asset_id_asset_id_fk" FOREIGN KEY ("image_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_item_translation" ADD CONSTRAINT "menu_item_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_item_translation" ADD CONSTRAINT "menu_item_translation_menu_item_id_menu_item_id_fk" FOREIGN KEY ("menu_item_id") REFERENCES "public"."menu_item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page" ADD CONSTRAINT "page_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page" ADD CONSTRAINT "page_page_type_id_page_type_id_fk" FOREIGN KEY ("page_type_id") REFERENCES "public"."page_type"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page" ADD CONSTRAINT "page_parent_page_id_page_id_fk" FOREIGN KEY ("parent_page_id") REFERENCES "public"."page"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page" ADD CONSTRAINT "page_og_image_asset_id_asset_id_fk" FOREIGN KEY ("og_image_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_translation" ADD CONSTRAINT "page_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_translation" ADD CONSTRAINT "page_translation_page_id_page_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."page"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_type" ADD CONSTRAINT "page_type_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "url_redirect" ADD CONSTRAINT "url_redirect_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "url_redirect" ADD CONSTRAINT "url_redirect_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_menu_slug" ON "menu" USING btree ("environment_id","slug");--> statement-breakpoint
CREATE INDEX "ix_menu_item_tree" ON "menu_item" USING btree ("environment_id","menu_id","parent_id","sort");--> statement-breakpoint
CREATE INDEX "ix_menu_item_category" ON "menu_item" USING btree ("environment_id","category_id");--> statement-breakpoint
CREATE INDEX "ix_menu_item_collection" ON "menu_item" USING btree ("environment_id","collection_id");--> statement-breakpoint
CREATE INDEX "ix_menu_item_page" ON "menu_item" USING btree ("environment_id","page_id");--> statement-breakpoint
CREATE INDEX "ix_menu_item_product" ON "menu_item" USING btree ("environment_id","product_id");--> statement-breakpoint
CREATE INDEX "ix_menu_item_brand" ON "menu_item" USING btree ("environment_id","brand_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_page_slug" ON "page" USING btree ("environment_id","slug") WHERE "page"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_page_external_reference" ON "page" USING btree ("environment_id","external_reference") WHERE "page"."external_reference" IS NOT NULL AND "page"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "ix_page_type_status" ON "page" USING btree ("environment_id","page_type_id","status","published_at" DESC NULLS LAST) WHERE "page"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "ix_page_parent" ON "page" USING btree ("environment_id","parent_page_id","sort");--> statement-breakpoint
CREATE INDEX "ix_page_channels" ON "page" USING gin ("channel_ids");--> statement-breakpoint
CREATE INDEX "ix_page_schedule" ON "page" USING btree ("status","published_at");--> statement-breakpoint
CREATE INDEX "ix_page_unpublish" ON "page" USING btree ("environment_id","unpublish_at") WHERE "page"."unpublish_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_page_title_trgm" ON "page" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "ux_page_translation_slug" ON "page_translation" USING btree ("environment_id","locale","slug") WHERE "page_translation"."slug" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_page_translation_status" ON "page_translation" USING btree ("environment_id","locale","status");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_page_type_slug" ON "page_type" USING btree ("environment_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_page_type_url_prefix" ON "page_type" USING btree ("environment_id","url_prefix") WHERE "page_type"."is_routable";--> statement-breakpoint
CREATE UNIQUE INDEX "ux_url_redirect_source" ON "url_redirect" USING btree ("environment_id","match_type","source_path_normalized",coalesce("channel_id", '00000000-0000-0000-0000-000000000000'::uuid),coalesce("locale", '')) WHERE "url_redirect"."is_enabled";--> statement-breakpoint
CREATE INDEX "ix_url_redirect_target_entity" ON "url_redirect" USING btree ("environment_id","target_entity_type","target_entity_id");--> statement-breakpoint
CREATE INDEX "ix_url_redirect_origin_entity" ON "url_redirect" USING btree ("environment_id","origin_entity_type","origin_entity_id");--> statement-breakpoint
CREATE INDEX "ix_url_redirect_rules" ON "url_redirect" USING btree ("environment_id","match_type","priority") WHERE "url_redirect"."match_type" <> 'exact' AND "url_redirect"."is_enabled";--> statement-breakpoint
CREATE INDEX "ix_url_redirect_last_hit" ON "url_redirect" USING btree ("environment_id","last_hit_at");--> statement-breakpoint
CREATE INDEX "ix_url_redirect_source_trgm" ON "url_redirect" USING gin ("source_path" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "ix_url_redirect_target_path" ON "url_redirect" USING btree ("environment_id","target_path") WHERE "url_redirect"."target_type" = 'path';--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "menu" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "menu_item" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "menu_item_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "page" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "page_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "page_type" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "url_redirect" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));