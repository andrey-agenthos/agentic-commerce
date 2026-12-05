CREATE TABLE "product" (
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
	"product_type_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" jsonb,
	"description_plaintext" text,
	"short_description" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"status_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"primary_category_id" uuid,
	"brand_id" uuid,
	"tax_class_id" uuid,
	"default_variant_id" uuid,
	"weight_grams" numeric(12, 3),
	"seo_title" text,
	"seo_description" text,
	"seo_keywords" text[] DEFAULT '{}'::text[] NOT NULL,
	"og_image_asset_id" uuid,
	"canonical_url" text,
	"noindex" boolean DEFAULT false NOT NULL,
	"structured_data_overrides" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"search_keywords" text[] DEFAULT '{}'::text[] NOT NULL,
	"search_boost" smallint DEFAULT 0 NOT NULL,
	"rating_average" numeric(3, 2),
	"rating_count" integer DEFAULT 0 NOT NULL,
	"is_gift_card_physical" boolean DEFAULT false NOT NULL,
	"available_variant_count" integer DEFAULT 0 NOT NULL,
	"missing_required_count" integer DEFAULT 0 NOT NULL,
	"external_reference" text,
	"archived_at" timestamp with time zone,
	"first_published_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"deleted_by_type" text,
	"deleted_by_id" uuid,
	CONSTRAINT "product_name_length" CHECK (char_length("product"."name") BETWEEN 1 AND 250),
	CONSTRAINT "product_slug_length" CHECK (char_length("product"."slug") BETWEEN 1 AND 255),
	CONSTRAINT "product_short_description_length" CHECK (char_length("product"."short_description") <= 500),
	CONSTRAINT "product_description_plaintext_length" CHECK (char_length("product"."description_plaintext") <= 100000),
	CONSTRAINT "product_seo_title_length" CHECK (char_length("product"."seo_title") <= 70),
	CONSTRAINT "product_seo_description_length" CHECK (char_length("product"."seo_description") <= 300),
	CONSTRAINT "product_seo_keywords_size" CHECK (cardinality("product"."seo_keywords") <= 20),
	CONSTRAINT "product_search_keywords_size" CHECK (cardinality("product"."search_keywords") <= 50),
	CONSTRAINT "product_search_boost_range" CHECK ("product"."search_boost" BETWEEN -10 AND 10),
	CONSTRAINT "product_weight_range" CHECK ("product"."weight_grams" IS NULL OR "product"."weight_grams" BETWEEN 0 AND 10000000),
	CONSTRAINT "product_canonical_url_length" CHECK (char_length("product"."canonical_url") <= 2048),
	CONSTRAINT "product_external_reference_length" CHECK (char_length("product"."external_reference") <= 255),
	CONSTRAINT "product_rating_average_range" CHECK ("product"."rating_average" IS NULL OR "product"."rating_average" BETWEEN 1 AND 5),
	CONSTRAINT "product_counts_non_negative" CHECK ("product"."rating_count" >= 0 AND "product"."available_variant_count" >= 0 AND "product"."missing_required_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "product" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "product_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text,
	"slug" text,
	"description" jsonb,
	"description_plaintext" text,
	"short_description" text,
	"seo_title" text,
	"seo_description" text,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_type" text,
	"updated_by_id" uuid,
	CONSTRAINT "product_translation_product_id_locale_pk" PRIMARY KEY("product_id","locale"),
	CONSTRAINT "product_translation_name_length" CHECK (char_length("product_translation"."name") BETWEEN 1 AND 250),
	CONSTRAINT "product_translation_short_description_length" CHECK (char_length("product_translation"."short_description") <= 500),
	CONSTRAINT "product_translation_seo_title_length" CHECK (char_length("product_translation"."seo_title") <= 70),
	CONSTRAINT "product_translation_seo_description_length" CHECK (char_length("product_translation"."seo_description") <= 300)
);
--> statement-breakpoint
ALTER TABLE "product_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "product_variant" (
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
	"product_id" uuid NOT NULL,
	"sku" "citext",
	"name" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"selection_signature" text,
	"gtin" text,
	"gtin_format" text,
	"isbn" text,
	"mpn" text,
	"weight_grams" numeric(12, 3),
	"length_mm" numeric(10, 2),
	"width_mm" numeric(10, 2),
	"height_mm" numeric(10, 2),
	"track_inventory" boolean DEFAULT true NOT NULL,
	"min_quantity_per_order" integer DEFAULT 1 NOT NULL,
	"max_quantity_per_order" integer,
	"quantity_increment" integer DEFAULT 1 NOT NULL,
	"max_quantity_per_customer" integer,
	"is_preorder" boolean DEFAULT false NOT NULL,
	"preorder_end_at" timestamp with time zone,
	"preorder_global_threshold" integer,
	"preorder_ships_on" date,
	"is_shipping_required" boolean,
	"is_open_amount" boolean DEFAULT false NOT NULL,
	"external_reference" text,
	"deleted_at" timestamp with time zone,
	"deleted_by_type" text,
	"deleted_by_id" uuid,
	CONSTRAINT "product_variant_sku_format" CHECK ("product_variant"."sku" IS NULL OR (char_length("product_variant"."sku"::text) <= 64 AND "product_variant"."sku"::text ~ '^[A-Za-z0-9][A-Za-z0-9._\-/]*$')),
	CONSTRAINT "product_variant_name_length" CHECK (char_length("product_variant"."name") <= 250),
	CONSTRAINT "product_variant_sort_order" CHECK ("product_variant"."sort_order" >= 0),
	CONSTRAINT "product_variant_signature_format" CHECK ("product_variant"."selection_signature" IS NULL OR "product_variant"."selection_signature" ~ '^[0-9a-f]{40}$'),
	CONSTRAINT "product_variant_mpn_length" CHECK (char_length("product_variant"."mpn") <= 70),
	CONSTRAINT "product_variant_weight_range" CHECK ("product_variant"."weight_grams" IS NULL OR "product_variant"."weight_grams" >= 0),
	CONSTRAINT "product_variant_dimensions_non_negative" CHECK (coalesce("product_variant"."length_mm", 0) >= 0 AND coalesce("product_variant"."width_mm", 0) >= 0 AND coalesce("product_variant"."height_mm", 0) >= 0),
	CONSTRAINT "product_variant_quantity_limits" CHECK ("product_variant"."min_quantity_per_order" >= 1 AND "product_variant"."quantity_increment" >= 1
        AND ("product_variant"."max_quantity_per_order" IS NULL OR "product_variant"."max_quantity_per_order" >= "product_variant"."min_quantity_per_order")
        AND "product_variant"."min_quantity_per_order" % "product_variant"."quantity_increment" = 0
        AND ("product_variant"."max_quantity_per_order" IS NULL OR "product_variant"."max_quantity_per_order" % "product_variant"."quantity_increment" = 0)
        AND ("product_variant"."max_quantity_per_customer" IS NULL OR "product_variant"."max_quantity_per_customer" >= 1)),
	CONSTRAINT "product_variant_preorder_threshold" CHECK ("product_variant"."preorder_global_threshold" IS NULL OR "product_variant"."preorder_global_threshold" >= 0),
	CONSTRAINT "product_variant_external_reference_length" CHECK (char_length("product_variant"."external_reference") <= 255)
);
--> statement-breakpoint
ALTER TABLE "product_variant" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "product_variant_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_type" text,
	"updated_by_id" uuid,
	CONSTRAINT "product_variant_translation_variant_id_locale_pk" PRIMARY KEY("variant_id","locale"),
	CONSTRAINT "product_variant_translation_name_length" CHECK (char_length("product_variant_translation"."name") <= 250)
);
--> statement-breakpoint
ALTER TABLE "product_variant_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "product" ADD CONSTRAINT "product_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product" ADD CONSTRAINT "product_product_type_id_product_type_id_fk" FOREIGN KEY ("product_type_id") REFERENCES "public"."product_type"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product" ADD CONSTRAINT "product_default_variant_id_product_variant_id_fk" FOREIGN KEY ("default_variant_id") REFERENCES "public"."product_variant"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product" ADD CONSTRAINT "product_og_image_asset_id_asset_id_fk" FOREIGN KEY ("og_image_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_translation" ADD CONSTRAINT "product_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_translation" ADD CONSTRAINT "product_translation_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_variant" ADD CONSTRAINT "product_variant_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_variant" ADD CONSTRAINT "product_variant_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_variant_translation" ADD CONSTRAINT "product_variant_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_variant_translation" ADD CONSTRAINT "product_variant_translation_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_product_slug" ON "product" USING btree ("environment_id","slug") WHERE "product"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_product_extref" ON "product" USING btree ("environment_id","external_reference") WHERE "product"."external_reference" IS NOT NULL AND "product"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "ix_product_type" ON "product" USING btree ("environment_id","product_type_id");--> statement-breakpoint
CREATE INDEX "ix_product_category" ON "product" USING btree ("environment_id","primary_category_id");--> statement-breakpoint
CREATE INDEX "ix_product_brand" ON "product" USING btree ("environment_id","brand_id");--> statement-breakpoint
CREATE INDEX "ix_product_status_updated" ON "product" USING btree ("environment_id","status","updated_at" DESC) WHERE "product"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "ix_product_created" ON "product" USING btree ("environment_id","created_at" DESC) WHERE "product"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "ix_product_deleted" ON "product" USING btree ("environment_id","deleted_at") WHERE "product"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_product_name_trgm" ON "product" USING gin ("environment_id","name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "ix_product_metadata" ON "product" USING gin ("metadata" jsonb_path_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "ux_product_translation_slug" ON "product_translation" USING btree ("environment_id","locale","slug") WHERE "product_translation"."slug" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_variant_sku" ON "product_variant" USING btree ("environment_id","sku") WHERE "product_variant"."sku" IS NOT NULL AND "product_variant"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_variant_signature" ON "product_variant" USING btree ("environment_id","product_id","selection_signature") WHERE "product_variant"."deleted_at" IS NULL AND "product_variant"."selection_signature" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_variant_extref" ON "product_variant" USING btree ("environment_id","external_reference") WHERE "product_variant"."external_reference" IS NOT NULL AND "product_variant"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "ix_variant_product_sort" ON "product_variant" USING btree ("environment_id","product_id","sort_order") WHERE "product_variant"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "ix_variant_gtin" ON "product_variant" USING btree ("environment_id","gtin") WHERE "product_variant"."gtin" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_variant_isbn" ON "product_variant" USING btree ("environment_id","isbn") WHERE "product_variant"."isbn" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_variant_mpn" ON "product_variant" USING btree ("environment_id","mpn") WHERE "product_variant"."mpn" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_variant_preorder_end" ON "product_variant" USING btree ("environment_id","preorder_end_at") WHERE "product_variant"."is_preorder";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "product" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "product_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "product_variant" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "product_variant_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));