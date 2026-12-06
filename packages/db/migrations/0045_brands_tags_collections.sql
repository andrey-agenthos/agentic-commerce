CREATE TABLE "brand" (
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
	"description" jsonb,
	"description_plaintext" text,
	"logo_asset_id" uuid,
	"logo_dark_asset_id" uuid,
	"banner_asset_id" uuid,
	"website_url" text,
	"country_of_origin" char(2),
	"is_visible" boolean DEFAULT true NOT NULL,
	"is_featured" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"manufacturer_legal_name" text,
	"manufacturer_address" jsonb,
	"manufacturer_email" "citext",
	"manufacturer_contact_url" text,
	"eu_responsible_person" jsonb,
	"seo_title" text,
	"seo_description" text,
	"seo_keywords" text[],
	"og_image_asset_id" uuid,
	"canonical_url" text,
	"noindex" boolean DEFAULT false NOT NULL,
	"structured_data_overrides" jsonb,
	"product_count" integer DEFAULT 0 NOT NULL,
	"external_reference" text,
	CONSTRAINT "brand_name_length" CHECK (char_length("brand"."name") BETWEEN 1 AND 250),
	CONSTRAINT "brand_slug_length" CHECK (char_length("brand"."slug") BETWEEN 1 AND 255),
	CONSTRAINT "brand_website_url_length" CHECK (char_length("brand"."website_url") <= 2048),
	CONSTRAINT "brand_seo_title_length" CHECK (char_length("brand"."seo_title") <= 70),
	CONSTRAINT "brand_seo_description_length" CHECK (char_length("brand"."seo_description") <= 300),
	CONSTRAINT "brand_product_count_non_negative" CHECK ("brand"."product_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "brand" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "brand_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"brand_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text,
	"description" jsonb,
	"description_plaintext" text,
	"seo_title" text,
	"seo_description" text,
	"slug" text,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brand_translation_brand_id_locale_pk" PRIMARY KEY("brand_id","locale"),
	CONSTRAINT "brand_translation_name_length" CHECK (char_length("brand_translation"."name") BETWEEN 1 AND 250)
);
--> statement-breakpoint
ALTER TABLE "brand_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "collection" (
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
	"description" jsonb,
	"description_plaintext" text,
	"kind" text DEFAULT 'manual' NOT NULL,
	"rule_match" text,
	"evaluation_scope" text,
	"sort_strategy" text DEFAULT 'manual' NOT NULL,
	"best_selling_window_days" smallint DEFAULT 30 NOT NULL,
	"background_asset_id" uuid,
	"background_alt" text,
	"seo_title" text,
	"seo_description" text,
	"seo_keywords" text[],
	"og_image_asset_id" uuid,
	"canonical_url" text,
	"noindex" boolean DEFAULT false NOT NULL,
	"structured_data_overrides" jsonb,
	"rule_fields" text[] DEFAULT '{}'::text[] NOT NULL,
	"rules_version" integer DEFAULT 0 NOT NULL,
	"materialization_status" text DEFAULT 'idle' NOT NULL,
	"materialized_rules_version" integer DEFAULT 0 NOT NULL,
	"materialized_at" timestamp with time zone,
	"materialization_error" jsonb,
	"materialization_attempts" smallint DEFAULT 0 NOT NULL,
	"materialization_retry_at" timestamp with time zone,
	"materialization_started_at" timestamp with time zone,
	"product_count" integer DEFAULT 0 NOT NULL,
	"external_reference" text,
	CONSTRAINT "collection_name_length" CHECK (char_length("collection"."name") BETWEEN 1 AND 250),
	CONSTRAINT "collection_slug_length" CHECK (char_length("collection"."slug") BETWEEN 1 AND 255),
	CONSTRAINT "collection_smart_has_rules_config" CHECK (("collection"."kind" = 'smart') = ("collection"."rule_match" IS NOT NULL AND "collection"."evaluation_scope" IS NOT NULL)),
	CONSTRAINT "collection_window_range" CHECK ("collection"."best_selling_window_days" BETWEEN 7 AND 365),
	CONSTRAINT "collection_seo_title_length" CHECK (char_length("collection"."seo_title") <= 70),
	CONSTRAINT "collection_seo_description_length" CHECK (char_length("collection"."seo_description") <= 300),
	CONSTRAINT "collection_product_count_non_negative" CHECK ("collection"."product_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "collection" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "collection_channel_listing" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"is_published" boolean DEFAULT false NOT NULL,
	"published_at" timestamp with time zone,
	"unpublish_at" timestamp with time zone,
	"last_visibility" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "collection_channel_listing_environment_id_collection_id_channel_id_pk" PRIMARY KEY("environment_id","collection_id","channel_id"),
	CONSTRAINT "ccl_unpublish_after_publish" CHECK ("collection_channel_listing"."unpublish_at" IS NULL OR "collection_channel_listing"."published_at" IS NULL OR "collection_channel_listing"."unpublish_at" > "collection_channel_listing"."published_at")
);
--> statement-breakpoint
ALTER TABLE "collection_channel_listing" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "collection_dirty_product" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_dirty_product_collection_id_product_id_pk" PRIMARY KEY("collection_id","product_id")
);
--> statement-breakpoint
ALTER TABLE "collection_dirty_product" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "collection_product" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"channel_id" uuid,
	"source" text NOT NULL,
	"is_pinned" boolean DEFAULT false NOT NULL,
	"is_excluded" boolean DEFAULT false NOT NULL,
	"position" integer,
	"matched_at" timestamp with time zone,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"added_by_type" text,
	"added_by_id" uuid,
	CONSTRAINT "collection_product_pin_or_exclude" CHECK (NOT ("collection_product"."is_pinned" AND "collection_product"."is_excluded")),
	CONSTRAINT "collection_product_position_range" CHECK ("collection_product"."position" IS NULL OR "collection_product"."position" >= 1)
);
--> statement-breakpoint
ALTER TABLE "collection_product" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "collection_rule" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"field" text NOT NULL,
	"operator" text NOT NULL,
	"attribute_id" uuid,
	"channel_id" uuid,
	"value" jsonb,
	"is_negated" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_rule_position_range" CHECK ("collection_rule"."position" BETWEEN 0 AND 49)
);
--> statement-breakpoint
ALTER TABLE "collection_rule" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "collection_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text,
	"description" jsonb,
	"description_plaintext" text,
	"background_alt" text,
	"seo_title" text,
	"seo_description" text,
	"slug" text,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_translation_collection_id_locale_pk" PRIMARY KEY("collection_id","locale"),
	CONSTRAINT "collection_translation_name_length" CHECK (char_length("collection_translation"."name") BETWEEN 1 AND 250)
);
--> statement-breakpoint
ALTER TABLE "collection_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "product_tag" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	CONSTRAINT "product_tag_environment_id_product_id_tag_id_pk" PRIMARY KEY("environment_id","product_id","tag_id")
);
--> statement-breakpoint
ALTER TABLE "product_tag" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tag" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"is_public" boolean DEFAULT false NOT NULL,
	"color" text,
	"description" text,
	"product_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	"updated_by_type" text,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "tag_name_length" CHECK (char_length("tag"."name") BETWEEN 1 AND 100),
	CONSTRAINT "tag_color_format" CHECK ("tag"."color" ~ '^#[0-9A-Fa-f]{6}$'),
	CONSTRAINT "tag_description_length" CHECK (char_length("tag"."description") <= 500),
	CONSTRAINT "tag_product_count_non_negative" CHECK ("tag"."product_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "tag" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "brand" ADD CONSTRAINT "brand_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand" ADD CONSTRAINT "brand_logo_asset_id_asset_id_fk" FOREIGN KEY ("logo_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand" ADD CONSTRAINT "brand_logo_dark_asset_id_asset_id_fk" FOREIGN KEY ("logo_dark_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand" ADD CONSTRAINT "brand_banner_asset_id_asset_id_fk" FOREIGN KEY ("banner_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand" ADD CONSTRAINT "brand_country_of_origin_country_code_fk" FOREIGN KEY ("country_of_origin") REFERENCES "public"."country"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand" ADD CONSTRAINT "brand_og_image_asset_id_asset_id_fk" FOREIGN KEY ("og_image_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_translation" ADD CONSTRAINT "brand_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_translation" ADD CONSTRAINT "brand_translation_brand_id_brand_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brand"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection" ADD CONSTRAINT "collection_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection" ADD CONSTRAINT "collection_background_asset_id_asset_id_fk" FOREIGN KEY ("background_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection" ADD CONSTRAINT "collection_og_image_asset_id_asset_id_fk" FOREIGN KEY ("og_image_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_channel_listing" ADD CONSTRAINT "collection_channel_listing_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_channel_listing" ADD CONSTRAINT "collection_channel_listing_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_channel_listing" ADD CONSTRAINT "collection_channel_listing_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_dirty_product" ADD CONSTRAINT "collection_dirty_product_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_dirty_product" ADD CONSTRAINT "collection_dirty_product_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_product" ADD CONSTRAINT "collection_product_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_product" ADD CONSTRAINT "collection_product_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_product" ADD CONSTRAINT "collection_product_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_product" ADD CONSTRAINT "collection_product_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_rule" ADD CONSTRAINT "collection_rule_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_rule" ADD CONSTRAINT "collection_rule_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_rule" ADD CONSTRAINT "collection_rule_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_translation" ADD CONSTRAINT "collection_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_translation" ADD CONSTRAINT "collection_translation_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_tag" ADD CONSTRAINT "product_tag_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_tag" ADD CONSTRAINT "product_tag_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_tag" ADD CONSTRAINT "product_tag_tag_id_tag_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tag"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag" ADD CONSTRAINT "tag_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_brand_slug" ON "brand" USING btree ("environment_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_brand_name_ci" ON "brand" USING btree ("environment_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "ux_brand_external_reference" ON "brand" USING btree ("environment_id","external_reference") WHERE "brand"."external_reference" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_brand_visible_sort" ON "brand" USING btree ("environment_id","is_visible","sort_order","name");--> statement-breakpoint
CREATE INDEX "ix_brand_name_trgm" ON "brand" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "ux_brand_translation_slug" ON "brand_translation" USING btree ("environment_id","locale","slug") WHERE "brand_translation"."slug" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_collection_slug" ON "collection" USING btree ("environment_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_collection_external_reference" ON "collection" USING btree ("environment_id","external_reference") WHERE "collection"."external_reference" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_collection_kind" ON "collection" USING btree ("environment_id","kind");--> statement-breakpoint
CREATE INDEX "ix_collection_rule_fields" ON "collection" USING gin ("rule_fields") WHERE "collection"."kind" = 'smart';--> statement-breakpoint
CREATE INDEX "ix_collection_status" ON "collection" USING btree ("environment_id","materialization_status") WHERE "collection"."materialization_status" <> 'idle';--> statement-breakpoint
CREATE INDEX "ix_collection_name_trgm" ON "collection" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "ccl_schedule_ix" ON "collection_channel_listing" USING btree ("environment_id","published_at") WHERE "collection_channel_listing"."is_published";--> statement-breakpoint
CREATE INDEX "ccl_unpublish_ix" ON "collection_channel_listing" USING btree ("environment_id","unpublish_at") WHERE "collection_channel_listing"."unpublish_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ccl_channel_ix" ON "collection_channel_listing" USING btree ("environment_id","channel_id","is_published");--> statement-breakpoint
CREATE INDEX "ix_collection_dirty_env" ON "collection_dirty_product" USING btree ("environment_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_collection_product" ON "collection_product" USING btree ("environment_id","collection_id","product_id",coalesce("channel_id", '00000000-0000-0000-0000-000000000000'::uuid),"source");--> statement-breakpoint
CREATE INDEX "ix_collection_product_list" ON "collection_product" USING btree ("environment_id","collection_id","is_excluded","is_pinned" DESC,"position" NULLS LAST,"product_id");--> statement-breakpoint
CREATE INDEX "ix_collection_product_product" ON "collection_product" USING btree ("environment_id","product_id");--> statement-breakpoint
CREATE INDEX "ix_collection_product_channel" ON "collection_product" USING btree ("environment_id","collection_id","channel_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_collection_rule_position" ON "collection_rule" USING btree ("environment_id","collection_id","position");--> statement-breakpoint
CREATE INDEX "ix_collection_rule_attribute" ON "collection_rule" USING btree ("environment_id","attribute_id") WHERE "collection_rule"."attribute_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_collection_rule_ref" ON "collection_rule" USING gin (("value" -> 'ids'));--> statement-breakpoint
CREATE UNIQUE INDEX "ux_collection_translation_slug" ON "collection_translation" USING btree ("environment_id","locale","slug") WHERE "collection_translation"."slug" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_product_tag_tag" ON "product_tag" USING btree ("environment_id","tag_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_tag_slug" ON "tag" USING btree ("environment_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_tag_name_ci" ON "tag" USING btree ("environment_id",lower("name"));--> statement-breakpoint
CREATE INDEX "ix_tag_public" ON "tag" USING btree ("environment_id","is_public");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "brand" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "brand_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "collection" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "collection_channel_listing" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "collection_dirty_product" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "collection_product" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "collection_rule" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "collection_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "product_tag" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tag" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));