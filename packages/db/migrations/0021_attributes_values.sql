CREATE TABLE "attribute" (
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
	"attribute_type" text DEFAULT 'product_type' NOT NULL,
	"input_type" text NOT NULL,
	"entity_type" text,
	"reference_type_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"previous_slugs" text[] DEFAULT '{}'::text[] NOT NULL,
	"description" text,
	"help_text" text,
	"placeholder" text,
	"attribute_group_id" uuid,
	"unit_system" text DEFAULT 'none' NOT NULL,
	"unit" text,
	"unit_label" text,
	"input_config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"default_value" jsonb,
	"value_required" boolean DEFAULT false NOT NULL,
	"visible_in_storefront" boolean DEFAULT true NOT NULL,
	"filterable_in_storefront" boolean DEFAULT false NOT NULL,
	"filterable_in_dashboard" boolean DEFAULT true NOT NULL,
	"available_in_grid" boolean DEFAULT true NOT NULL,
	"storefront_search_weight" text DEFAULT 'none' NOT NULL,
	"is_unique" boolean DEFAULT false NOT NULL,
	"value_sort" text DEFAULT 'manual' NOT NULL,
	"facet_display" text DEFAULT 'auto' NOT NULL,
	"range_buckets" jsonb,
	"external_reference" text,
	"value_count" integer DEFAULT 0 NOT NULL,
	"usage_count" integer DEFAULT 0 NOT NULL,
	"assigned_type_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "attribute_name_length" CHECK (char_length("attribute"."name") BETWEEN 1 AND 255),
	CONSTRAINT "attribute_slug_length" CHECK (char_length("attribute"."slug") BETWEEN 1 AND 100),
	CONSTRAINT "attribute_description_length" CHECK (char_length("attribute"."description") <= 1000),
	CONSTRAINT "attribute_help_text_length" CHECK (char_length("attribute"."help_text") <= 500),
	CONSTRAINT "attribute_placeholder_length" CHECK (char_length("attribute"."placeholder") <= 255),
	CONSTRAINT "attribute_previous_slugs_size" CHECK (cardinality("attribute"."previous_slugs") <= 10),
	CONSTRAINT "attribute_reference_type_ids_size" CHECK (cardinality("attribute"."reference_type_ids") <= 100),
	CONSTRAINT "attribute_entity_type_iff_reference" CHECK (("attribute"."entity_type" IS NOT NULL) = ("attribute"."input_type" IN ('reference', 'multi_reference'))),
	CONSTRAINT "attribute_unit_system_numeric_only" CHECK ("attribute"."unit_system" = 'none' OR "attribute"."input_type" = 'numeric'),
	CONSTRAINT "attribute_unit_iff_catalog_system" CHECK (("attribute"."unit" IS NOT NULL) = ("attribute"."unit_system" NOT IN ('none', 'custom'))),
	CONSTRAINT "attribute_unit_label_iff_custom" CHECK (("attribute"."unit_label" IS NOT NULL) = ("attribute"."unit_system" = 'custom')),
	CONSTRAINT "attribute_unit_label_length" CHECK (char_length("attribute"."unit_label") <= 32),
	CONSTRAINT "attribute_external_reference_length" CHECK (char_length("attribute"."external_reference") <= 255),
	CONSTRAINT "attribute_range_buckets_size" CHECK ("attribute"."range_buckets" IS NULL OR (jsonb_typeof("attribute"."range_buckets") = 'array' AND jsonb_array_length("attribute"."range_buckets") <= 20)),
	CONSTRAINT "attribute_counts_non_negative" CHECK ("attribute"."value_count" >= 0 AND "attribute"."usage_count" >= 0 AND "attribute"."assigned_type_count" >= 0),
	CONSTRAINT "attribute_filterable_requires_visible" CHECK (NOT "attribute"."filterable_in_storefront" OR "attribute"."visible_in_storefront")
);
--> statement-breakpoint
ALTER TABLE "attribute" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attribute_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"attribute_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text,
	"help_text" text,
	"placeholder" text,
	"unit_label" text,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attribute_translation_attribute_id_locale_pk" PRIMARY KEY("attribute_id","locale"),
	CONSTRAINT "attribute_translation_name_length" CHECK (char_length("attribute_translation"."name") <= 255),
	CONSTRAINT "attribute_translation_help_text_length" CHECK (char_length("attribute_translation"."help_text") <= 500),
	CONSTRAINT "attribute_translation_placeholder_length" CHECK (char_length("attribute_translation"."placeholder") <= 255),
	CONSTRAINT "attribute_translation_unit_label_length" CHECK (char_length("attribute_translation"."unit_label") <= 32)
);
--> statement-breakpoint
ALTER TABLE "attribute_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attribute_value" (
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
	"attribute_id" uuid NOT NULL,
	"value_kind" text NOT NULL,
	"name" text NOT NULL,
	"slug" text,
	"previous_slugs" text[] DEFAULT '{}'::text[] NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_archived" boolean DEFAULT false NOT NULL,
	"swatch_hex" text,
	"swatch_asset_id" uuid,
	"boolean_value" boolean,
	"plain_text" text,
	"rich_text" jsonb,
	"rich_text_plaintext" text,
	"numeric_value" numeric(20, 6),
	"numeric_value_base" numeric(30, 9),
	"date_value" date,
	"date_time_value" timestamp with time zone,
	"file_asset_id" uuid,
	"url_value" text,
	"email_value" "citext",
	"reference_product_id" uuid,
	"reference_variant_id" uuid,
	"reference_category_id" uuid,
	"reference_collection_id" uuid,
	"reference_page_id" uuid,
	"reference_brand_id" uuid,
	"owner_product_id" uuid,
	"owner_variant_id" uuid,
	"owner_page_id" uuid,
	"unique_key" text,
	"usage_count" integer DEFAULT 0 NOT NULL,
	"external_reference" text,
	CONSTRAINT "attribute_value_kind" CHECK (((value_kind IN ('dropdown', 'multiselect') AND slug IS NOT NULL AND boolean_value IS NULL AND plain_text IS NULL AND rich_text IS NULL AND rich_text_plaintext IS NULL AND numeric_value IS NULL AND numeric_value_base IS NULL AND date_value IS NULL AND date_time_value IS NULL AND file_asset_id IS NULL AND url_value IS NULL AND email_value IS NULL AND swatch_hex IS NULL AND swatch_asset_id IS NULL AND owner_product_id IS NULL AND owner_variant_id IS NULL AND owner_page_id IS NULL AND reference_product_id IS NULL AND reference_variant_id IS NULL AND reference_category_id IS NULL AND reference_collection_id IS NULL AND reference_page_id IS NULL AND reference_brand_id IS NULL) OR (value_kind IN ('swatch') AND slug IS NOT NULL AND (swatch_hex IS NOT NULL OR swatch_asset_id IS NOT NULL) AND boolean_value IS NULL AND plain_text IS NULL AND rich_text IS NULL AND rich_text_plaintext IS NULL AND numeric_value IS NULL AND numeric_value_base IS NULL AND date_value IS NULL AND date_time_value IS NULL AND file_asset_id IS NULL AND url_value IS NULL AND email_value IS NULL AND owner_product_id IS NULL AND owner_variant_id IS NULL AND owner_page_id IS NULL AND reference_product_id IS NULL AND reference_variant_id IS NULL AND reference_category_id IS NULL AND reference_collection_id IS NULL AND reference_page_id IS NULL AND reference_brand_id IS NULL) OR (value_kind IN ('boolean') AND slug IN ('true', 'false') AND boolean_value = (slug = 'true') AND boolean_value IS NOT NULL AND plain_text IS NULL AND rich_text IS NULL AND rich_text_plaintext IS NULL AND numeric_value IS NULL AND numeric_value_base IS NULL AND date_value IS NULL AND date_time_value IS NULL AND file_asset_id IS NULL AND url_value IS NULL AND email_value IS NULL AND swatch_hex IS NULL AND swatch_asset_id IS NULL AND owner_product_id IS NULL AND owner_variant_id IS NULL AND owner_page_id IS NULL AND reference_product_id IS NULL AND reference_variant_id IS NULL AND reference_category_id IS NULL AND reference_collection_id IS NULL AND reference_page_id IS NULL AND reference_brand_id IS NULL) OR (value_kind IN ('reference', 'multi_reference') AND slug IS NOT NULL AND num_nonnulls(reference_product_id, reference_variant_id, reference_category_id, reference_collection_id, reference_page_id, reference_brand_id) = 1 AND boolean_value IS NULL AND plain_text IS NULL AND rich_text IS NULL AND rich_text_plaintext IS NULL AND numeric_value IS NULL AND numeric_value_base IS NULL AND date_value IS NULL AND date_time_value IS NULL AND file_asset_id IS NULL AND url_value IS NULL AND email_value IS NULL AND swatch_hex IS NULL AND swatch_asset_id IS NULL AND owner_product_id IS NULL AND owner_variant_id IS NULL AND owner_page_id IS NULL) OR (value_kind IN ('plain_text') AND slug IS NULL AND plain_text IS NOT NULL AND boolean_value IS NULL AND rich_text IS NULL AND rich_text_plaintext IS NULL AND numeric_value IS NULL AND numeric_value_base IS NULL AND date_value IS NULL AND date_time_value IS NULL AND file_asset_id IS NULL AND url_value IS NULL AND email_value IS NULL AND swatch_hex IS NULL AND swatch_asset_id IS NULL AND reference_product_id IS NULL AND reference_variant_id IS NULL AND reference_category_id IS NULL AND reference_collection_id IS NULL AND reference_page_id IS NULL AND reference_brand_id IS NULL AND num_nonnulls(owner_product_id, owner_variant_id, owner_page_id) = 1 AND is_archived = false) OR (value_kind IN ('rich_text') AND slug IS NULL AND rich_text IS NOT NULL AND boolean_value IS NULL AND plain_text IS NULL AND numeric_value IS NULL AND numeric_value_base IS NULL AND date_value IS NULL AND date_time_value IS NULL AND file_asset_id IS NULL AND url_value IS NULL AND email_value IS NULL AND swatch_hex IS NULL AND swatch_asset_id IS NULL AND reference_product_id IS NULL AND reference_variant_id IS NULL AND reference_category_id IS NULL AND reference_collection_id IS NULL AND reference_page_id IS NULL AND reference_brand_id IS NULL AND num_nonnulls(owner_product_id, owner_variant_id, owner_page_id) = 1 AND is_archived = false) OR (value_kind IN ('numeric') AND slug IS NULL AND numeric_value IS NOT NULL AND numeric_value_base IS NOT NULL AND boolean_value IS NULL AND plain_text IS NULL AND rich_text IS NULL AND rich_text_plaintext IS NULL AND date_value IS NULL AND date_time_value IS NULL AND file_asset_id IS NULL AND url_value IS NULL AND email_value IS NULL AND swatch_hex IS NULL AND swatch_asset_id IS NULL AND reference_product_id IS NULL AND reference_variant_id IS NULL AND reference_category_id IS NULL AND reference_collection_id IS NULL AND reference_page_id IS NULL AND reference_brand_id IS NULL AND num_nonnulls(owner_product_id, owner_variant_id, owner_page_id) = 1 AND is_archived = false) OR (value_kind IN ('date') AND slug IS NULL AND date_value IS NOT NULL AND boolean_value IS NULL AND plain_text IS NULL AND rich_text IS NULL AND rich_text_plaintext IS NULL AND numeric_value IS NULL AND numeric_value_base IS NULL AND date_time_value IS NULL AND file_asset_id IS NULL AND url_value IS NULL AND email_value IS NULL AND swatch_hex IS NULL AND swatch_asset_id IS NULL AND reference_product_id IS NULL AND reference_variant_id IS NULL AND reference_category_id IS NULL AND reference_collection_id IS NULL AND reference_page_id IS NULL AND reference_brand_id IS NULL AND num_nonnulls(owner_product_id, owner_variant_id, owner_page_id) = 1 AND is_archived = false) OR (value_kind IN ('date_time') AND slug IS NULL AND date_time_value IS NOT NULL AND boolean_value IS NULL AND plain_text IS NULL AND rich_text IS NULL AND rich_text_plaintext IS NULL AND numeric_value IS NULL AND numeric_value_base IS NULL AND date_value IS NULL AND file_asset_id IS NULL AND url_value IS NULL AND email_value IS NULL AND swatch_hex IS NULL AND swatch_asset_id IS NULL AND reference_product_id IS NULL AND reference_variant_id IS NULL AND reference_category_id IS NULL AND reference_collection_id IS NULL AND reference_page_id IS NULL AND reference_brand_id IS NULL AND num_nonnulls(owner_product_id, owner_variant_id, owner_page_id) = 1 AND is_archived = false) OR (value_kind IN ('file') AND slug IS NULL AND file_asset_id IS NOT NULL AND boolean_value IS NULL AND plain_text IS NULL AND rich_text IS NULL AND rich_text_plaintext IS NULL AND numeric_value IS NULL AND numeric_value_base IS NULL AND date_value IS NULL AND date_time_value IS NULL AND url_value IS NULL AND email_value IS NULL AND swatch_hex IS NULL AND swatch_asset_id IS NULL AND reference_product_id IS NULL AND reference_variant_id IS NULL AND reference_category_id IS NULL AND reference_collection_id IS NULL AND reference_page_id IS NULL AND reference_brand_id IS NULL AND num_nonnulls(owner_product_id, owner_variant_id, owner_page_id) = 1 AND is_archived = false) OR (value_kind IN ('url') AND slug IS NULL AND url_value IS NOT NULL AND boolean_value IS NULL AND plain_text IS NULL AND rich_text IS NULL AND rich_text_plaintext IS NULL AND numeric_value IS NULL AND numeric_value_base IS NULL AND date_value IS NULL AND date_time_value IS NULL AND file_asset_id IS NULL AND email_value IS NULL AND swatch_hex IS NULL AND swatch_asset_id IS NULL AND reference_product_id IS NULL AND reference_variant_id IS NULL AND reference_category_id IS NULL AND reference_collection_id IS NULL AND reference_page_id IS NULL AND reference_brand_id IS NULL AND num_nonnulls(owner_product_id, owner_variant_id, owner_page_id) = 1 AND is_archived = false) OR (value_kind IN ('email') AND slug IS NULL AND email_value IS NOT NULL AND boolean_value IS NULL AND plain_text IS NULL AND rich_text IS NULL AND rich_text_plaintext IS NULL AND numeric_value IS NULL AND numeric_value_base IS NULL AND date_value IS NULL AND date_time_value IS NULL AND file_asset_id IS NULL AND url_value IS NULL AND swatch_hex IS NULL AND swatch_asset_id IS NULL AND reference_product_id IS NULL AND reference_variant_id IS NULL AND reference_category_id IS NULL AND reference_collection_id IS NULL AND reference_page_id IS NULL AND reference_brand_id IS NULL AND num_nonnulls(owner_product_id, owner_variant_id, owner_page_id) = 1 AND is_archived = false))),
	CONSTRAINT "attribute_value_name_length" CHECK (char_length("attribute_value"."name") BETWEEN 1 AND 255),
	CONSTRAINT "attribute_value_previous_slugs_size" CHECK (cardinality("attribute_value"."previous_slugs") <= 10),
	CONSTRAINT "attribute_value_swatch_hex_format" CHECK ("attribute_value"."swatch_hex" IS NULL OR "attribute_value"."swatch_hex" ~ '^#[0-9A-F]{6}([0-9A-F]{2})?$'),
	CONSTRAINT "attribute_value_plain_text_length" CHECK ("attribute_value"."plain_text" IS NULL OR char_length("attribute_value"."plain_text") <= 10000),
	CONSTRAINT "attribute_value_url_length" CHECK ("attribute_value"."url_value" IS NULL OR char_length("attribute_value"."url_value") <= 2048),
	CONSTRAINT "attribute_value_email_length" CHECK ("attribute_value"."email_value" IS NULL OR char_length("attribute_value"."email_value"::text) <= 254),
	CONSTRAINT "attribute_value_usage_count" CHECK ("attribute_value"."usage_count" >= 0),
	CONSTRAINT "attribute_value_external_reference_length" CHECK (char_length("attribute_value"."external_reference") <= 255)
);
--> statement-breakpoint
ALTER TABLE "attribute_value" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attribute_value_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"attribute_value_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text,
	"plain_text" text,
	"rich_text" jsonb,
	"rich_text_plaintext" text,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attribute_value_translation_attribute_value_id_locale_pk" PRIMARY KEY("attribute_value_id","locale"),
	CONSTRAINT "attribute_value_translation_name_length" CHECK (char_length("attribute_value_translation"."name") <= 255)
);
--> statement-breakpoint
ALTER TABLE "attribute_value_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attribute" ADD CONSTRAINT "attribute_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_translation" ADD CONSTRAINT "attribute_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_translation" ADD CONSTRAINT "attribute_translation_attribute_id_attribute_id_fk" FOREIGN KEY ("attribute_id") REFERENCES "public"."attribute"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_value" ADD CONSTRAINT "attribute_value_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_value" ADD CONSTRAINT "attribute_value_attribute_id_attribute_id_fk" FOREIGN KEY ("attribute_id") REFERENCES "public"."attribute"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_value_translation" ADD CONSTRAINT "attribute_value_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_value_translation" ADD CONSTRAINT "attribute_value_translation_attribute_value_id_attribute_value_id_fk" FOREIGN KEY ("attribute_value_id") REFERENCES "public"."attribute_value"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attribute_slug" ON "attribute" USING btree ("environment_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attribute_external_reference" ON "attribute" USING btree ("environment_id","external_reference") WHERE "attribute"."external_reference" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_attribute_previous_slugs" ON "attribute" USING gin ("environment_id","previous_slugs");--> statement-breakpoint
CREATE INDEX "ix_attribute_type_input" ON "attribute" USING btree ("environment_id","attribute_type","input_type");--> statement-breakpoint
CREATE INDEX "ix_attribute_filterable_storefront" ON "attribute" USING btree ("environment_id","filterable_in_storefront") WHERE "attribute"."filterable_in_storefront";--> statement-breakpoint
CREATE INDEX "ix_attribute_group" ON "attribute" USING btree ("environment_id","attribute_group_id");--> statement-breakpoint
CREATE INDEX "ix_attribute_name_trgm" ON "attribute" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "ix_attribute_translation_locale" ON "attribute_translation" USING btree ("environment_id","locale");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attribute_value_slug" ON "attribute_value" USING btree ("environment_id","attribute_id","slug") WHERE "attribute_value"."slug" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attribute_value_name" ON "attribute_value" USING btree ("environment_id","attribute_id",lower("name")) WHERE "attribute_value"."value_kind" IN ('dropdown', 'multiselect', 'swatch', 'boolean');--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attribute_value_external_reference" ON "attribute_value" USING btree ("environment_id","attribute_id","external_reference") WHERE "attribute_value"."external_reference" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attribute_value_reference_product" ON "attribute_value" USING btree ("environment_id","attribute_id","reference_product_id") WHERE "attribute_value"."reference_product_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attribute_value_reference_variant" ON "attribute_value" USING btree ("environment_id","attribute_id","reference_variant_id") WHERE "attribute_value"."reference_variant_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attribute_value_reference_category" ON "attribute_value" USING btree ("environment_id","attribute_id","reference_category_id") WHERE "attribute_value"."reference_category_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attribute_value_reference_collection" ON "attribute_value" USING btree ("environment_id","attribute_id","reference_collection_id") WHERE "attribute_value"."reference_collection_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attribute_value_reference_page" ON "attribute_value" USING btree ("environment_id","attribute_id","reference_page_id") WHERE "attribute_value"."reference_page_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attribute_value_reference_brand" ON "attribute_value" USING btree ("environment_id","attribute_id","reference_brand_id") WHERE "attribute_value"."reference_brand_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attribute_value_boolean" ON "attribute_value" USING btree ("environment_id","attribute_id","boolean_value") WHERE "attribute_value"."value_kind" = 'boolean';--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attribute_value_unique_key" ON "attribute_value" USING btree ("environment_id","attribute_id","unique_key") WHERE "attribute_value"."unique_key" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attribute_value_owner_product" ON "attribute_value" USING btree ("environment_id","attribute_id","owner_product_id") WHERE "attribute_value"."owner_product_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attribute_value_owner_variant" ON "attribute_value" USING btree ("environment_id","attribute_id","owner_variant_id") WHERE "attribute_value"."owner_variant_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attribute_value_owner_page" ON "attribute_value" USING btree ("environment_id","attribute_id","owner_page_id") WHERE "attribute_value"."owner_page_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_attribute_value_sort" ON "attribute_value" USING btree ("environment_id","attribute_id","sort_order");--> statement-breakpoint
CREATE INDEX "ix_attribute_value_numeric" ON "attribute_value" USING btree ("environment_id","attribute_id","numeric_value_base") WHERE "attribute_value"."numeric_value_base" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_attribute_value_date" ON "attribute_value" USING btree ("environment_id","attribute_id","date_value");--> statement-breakpoint
CREATE INDEX "ix_attribute_value_date_time" ON "attribute_value" USING btree ("environment_id","attribute_id","date_time_value");--> statement-breakpoint
CREATE INDEX "ix_attribute_value_previous_slugs" ON "attribute_value" USING gin ("environment_id","previous_slugs");--> statement-breakpoint
CREATE INDEX "ix_attribute_value_name_trgm" ON "attribute_value" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "ix_attribute_value_file_asset" ON "attribute_value" USING btree ("environment_id","file_asset_id");--> statement-breakpoint
CREATE INDEX "ix_attribute_value_swatch_asset" ON "attribute_value" USING btree ("environment_id","swatch_asset_id");--> statement-breakpoint
CREATE INDEX "ix_attribute_value_translation_locale" ON "attribute_value_translation" USING btree ("environment_id","locale");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attribute" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attribute_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attribute_value" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attribute_value_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));