CREATE TABLE "category" (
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
	"parent_id" uuid,
	"path" text NOT NULL,
	"depth" smallint DEFAULT 0 NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"slug_path" text NOT NULL,
	"description" jsonb,
	"description_plaintext" text,
	"background_asset_id" uuid,
	"background_alt" text,
	"icon_asset_id" uuid,
	"is_visible" boolean DEFAULT true NOT NULL,
	"default_sort" text,
	"facet_config" jsonb DEFAULT '{"mode":"inherit","facets":[],"hidden":[]}'::jsonb NOT NULL,
	"layout_key" text,
	"seo_title" text,
	"seo_description" text,
	"seo_keywords" text[],
	"og_image_asset_id" uuid,
	"canonical_url" text,
	"noindex" boolean DEFAULT false NOT NULL,
	"structured_data_overrides" jsonb,
	"children_count" integer DEFAULT 0 NOT NULL,
	"product_count_direct" integer DEFAULT 0 NOT NULL,
	"product_count_total" integer DEFAULT 0 NOT NULL,
	"counts_refreshed_at" timestamp with time zone,
	"external_reference" text,
	CONSTRAINT "category_not_own_parent" CHECK ("category"."parent_id" IS NULL OR "category"."parent_id" <> "category"."id"),
	CONSTRAINT "category_path_format" CHECK ("category"."path" ~ '^(/[0-9a-f-]{36})+/$' AND length("category"."path") <= 400),
	CONSTRAINT "category_depth_range" CHECK ("category"."depth" BETWEEN 0 AND 9),
	CONSTRAINT "category_depth_root" CHECK (("category"."depth" = 0) = ("category"."parent_id" IS NULL)),
	CONSTRAINT "category_name_length" CHECK (char_length("category"."name") BETWEEN 1 AND 250),
	CONSTRAINT "category_slug_length" CHECK (char_length("category"."slug") BETWEEN 1 AND 255),
	CONSTRAINT "category_slug_path_length" CHECK (char_length("category"."slug_path") <= 2600),
	CONSTRAINT "category_background_alt_length" CHECK (char_length("category"."background_alt") <= 255),
	CONSTRAINT "category_seo_title_length" CHECK (char_length("category"."seo_title") <= 70),
	CONSTRAINT "category_seo_description_length" CHECK (char_length("category"."seo_description") <= 300),
	CONSTRAINT "category_layout_key_format" CHECK ("category"."layout_key" ~ '^[a-z0-9_]{1,64}$'),
	CONSTRAINT "category_canonical_url_length" CHECK (char_length("category"."canonical_url") <= 2048),
	CONSTRAINT "category_counts_non_negative" CHECK ("category"."children_count" >= 0 AND "category"."product_count_direct" >= 0 AND "category"."product_count_total" >= 0),
	CONSTRAINT "category_default_sort_not_manual" CHECK ("category"."default_sort" IS NULL OR "category"."default_sort" IN ('best_selling','newest','price_asc','price_desc','name_asc','name_desc','rating_desc'))
);
--> statement-breakpoint
ALTER TABLE "category" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "category_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text,
	"description" jsonb,
	"description_plaintext" text,
	"background_alt" text,
	"seo_title" text,
	"seo_description" text,
	"slug" text,
	"slug_path" text,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "category_translation_category_id_locale_pk" PRIMARY KEY("category_id","locale"),
	CONSTRAINT "category_translation_name_length" CHECK (char_length("category_translation"."name") BETWEEN 1 AND 250),
	CONSTRAINT "category_translation_seo_title_length" CHECK (char_length("category_translation"."seo_title") <= 70),
	CONSTRAINT "category_translation_seo_description_length" CHECK (char_length("category_translation"."seo_description") <= 300)
);
--> statement-breakpoint
ALTER TABLE "category_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "category" ADD CONSTRAINT "category_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category" ADD CONSTRAINT "category_parent_id_category_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."category"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category" ADD CONSTRAINT "category_background_asset_id_asset_id_fk" FOREIGN KEY ("background_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category" ADD CONSTRAINT "category_icon_asset_id_asset_id_fk" FOREIGN KEY ("icon_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category" ADD CONSTRAINT "category_og_image_asset_id_asset_id_fk" FOREIGN KEY ("og_image_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_translation" ADD CONSTRAINT "category_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_translation" ADD CONSTRAINT "category_translation_category_id_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."category"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_category_slug" ON "category" USING btree ("environment_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_category_slug_path" ON "category" USING btree ("environment_id","slug_path");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_category_external_reference" ON "category" USING btree ("environment_id","external_reference") WHERE "category"."external_reference" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_category_parent_sort" ON "category" USING btree ("environment_id","parent_id","sort_order","id");--> statement-breakpoint
CREATE INDEX "ix_category_path" ON "category" USING btree ("environment_id","path" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "ix_category_depth" ON "category" USING btree ("environment_id","depth");--> statement-breakpoint
CREATE INDEX "ix_category_name_trgm" ON "category" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "ux_category_translation_slug" ON "category_translation" USING btree ("environment_id","locale","slug") WHERE "category_translation"."slug" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_category_translation_slug_path" ON "category_translation" USING btree ("environment_id","locale","slug_path") WHERE "category_translation"."slug_path" IS NOT NULL;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "category" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "category_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));