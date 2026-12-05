CREATE TABLE "product_type" (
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
	"kind" text DEFAULT 'standard' NOT NULL,
	"has_variants" boolean DEFAULT true NOT NULL,
	"is_shipping_required" boolean DEFAULT true NOT NULL,
	"tax_class_id" uuid,
	"default_weight_grams" numeric(12, 3),
	"default_length_mm" numeric(10, 2),
	"default_width_mm" numeric(10, 2),
	"default_height_mm" numeric(10, 2),
	"track_inventory_default" boolean,
	"variant_name_template" text,
	"sku_template" text,
	"variant_selection_count" smallint DEFAULT 0 NOT NULL,
	"product_count" integer DEFAULT 0 NOT NULL,
	"external_reference" text,
	CONSTRAINT "product_type_name_length" CHECK (char_length("product_type"."name") BETWEEN 1 AND 255),
	CONSTRAINT "product_type_slug_length" CHECK (char_length("product_type"."slug") BETWEEN 1 AND 100),
	CONSTRAINT "product_type_description_length" CHECK (char_length("product_type"."description") <= 2000),
	CONSTRAINT "product_type_default_weight_range" CHECK ("product_type"."default_weight_grams" IS NULL OR "product_type"."default_weight_grams" BETWEEN 0 AND 10000000),
	CONSTRAINT "product_type_default_dimensions_non_negative" CHECK (coalesce("product_type"."default_length_mm", 0) >= 0 AND coalesce("product_type"."default_width_mm", 0) >= 0 AND coalesce("product_type"."default_height_mm", 0) >= 0),
	CONSTRAINT "product_type_template_length" CHECK (char_length("product_type"."variant_name_template") <= 255 AND char_length("product_type"."sku_template") <= 255),
	CONSTRAINT "product_type_shipping_by_kind" CHECK (NOT ("product_type"."kind" IN ('digital', 'service') AND "product_type"."is_shipping_required")),
	CONSTRAINT "product_type_service_tracks_no_inventory" CHECK (NOT ("product_type"."kind" = 'service' AND "product_type"."track_inventory_default" IS DISTINCT FROM false)),
	CONSTRAINT "product_type_selection_count_range" CHECK ("product_type"."variant_selection_count" BETWEEN 0 AND 5 AND ("product_type"."has_variants" OR "product_type"."variant_selection_count" = 0)),
	CONSTRAINT "product_type_product_count_non_negative" CHECK ("product_type"."product_count" >= 0),
	CONSTRAINT "product_type_external_reference_length" CHECK (char_length("product_type"."external_reference") <= 255)
);
--> statement-breakpoint
ALTER TABLE "product_type" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "product_type_attribute" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"product_type_id" uuid NOT NULL,
	"attribute_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"attribute_group_id" uuid,
	"value_required_override" boolean,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	CONSTRAINT "product_type_attribute_product_type_id_attribute_id_pk" PRIMARY KEY("product_type_id","attribute_id"),
	CONSTRAINT "product_type_attribute_sort_order" CHECK ("product_type_attribute"."sort_order" >= 0)
);
--> statement-breakpoint
ALTER TABLE "product_type_attribute" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "product_type_variant_attribute" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"product_type_id" uuid NOT NULL,
	"attribute_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_variant_selection" boolean DEFAULT false NOT NULL,
	"selection_display" text DEFAULT 'auto' NOT NULL,
	"attribute_group_id" uuid,
	"value_required_override" boolean,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	CONSTRAINT "product_type_variant_attribute_product_type_id_attribute_id_pk" PRIMARY KEY("product_type_id","attribute_id"),
	CONSTRAINT "product_type_variant_attribute_sort_order" CHECK ("product_type_variant_attribute"."sort_order" >= 0)
);
--> statement-breakpoint
ALTER TABLE "product_type_variant_attribute" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "product_type" ADD CONSTRAINT "product_type_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_type_attribute" ADD CONSTRAINT "product_type_attribute_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_type_attribute" ADD CONSTRAINT "product_type_attribute_product_type_id_product_type_id_fk" FOREIGN KEY ("product_type_id") REFERENCES "public"."product_type"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_type_attribute" ADD CONSTRAINT "product_type_attribute_attribute_id_attribute_id_fk" FOREIGN KEY ("attribute_id") REFERENCES "public"."attribute"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_type_attribute" ADD CONSTRAINT "product_type_attribute_attribute_group_id_attribute_group_id_fk" FOREIGN KEY ("attribute_group_id") REFERENCES "public"."attribute_group"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_type_variant_attribute" ADD CONSTRAINT "product_type_variant_attribute_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_type_variant_attribute" ADD CONSTRAINT "product_type_variant_attribute_product_type_id_product_type_id_fk" FOREIGN KEY ("product_type_id") REFERENCES "public"."product_type"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_type_variant_attribute" ADD CONSTRAINT "product_type_variant_attribute_attribute_id_attribute_id_fk" FOREIGN KEY ("attribute_id") REFERENCES "public"."attribute"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_type_variant_attribute" ADD CONSTRAINT "product_type_variant_attribute_attribute_group_id_attribute_group_id_fk" FOREIGN KEY ("attribute_group_id") REFERENCES "public"."attribute_group"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_product_type_slug" ON "product_type" USING btree ("environment_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_product_type_name" ON "product_type" USING btree ("environment_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "ux_product_type_external_reference" ON "product_type" USING btree ("environment_id","external_reference") WHERE "product_type"."external_reference" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_product_type_kind" ON "product_type" USING btree ("environment_id","kind");--> statement-breakpoint
CREATE INDEX "ix_product_type_attribute_attribute" ON "product_type_attribute" USING btree ("environment_id","attribute_id");--> statement-breakpoint
CREATE INDEX "ix_product_type_attribute_order" ON "product_type_attribute" USING btree ("environment_id","product_type_id","sort_order");--> statement-breakpoint
CREATE INDEX "ix_product_type_variant_attribute_attribute" ON "product_type_variant_attribute" USING btree ("environment_id","attribute_id");--> statement-breakpoint
CREATE INDEX "ix_product_type_variant_attribute_order" ON "product_type_variant_attribute" USING btree ("environment_id","product_type_id","sort_order");--> statement-breakpoint
CREATE INDEX "ix_product_type_variant_attribute_selection" ON "product_type_variant_attribute" USING btree ("environment_id","product_type_id") WHERE "product_type_variant_attribute"."is_variant_selection";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "product_type" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "product_type_attribute" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "product_type_variant_attribute" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));
--> statement-breakpoint
-- F06 §5.8: an attribute appears at most once per type, at one level (BR-F06-19).
CREATE FUNCTION "product_type_attribute_level_exclusive"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF (TG_TABLE_NAME = 'product_type_attribute' AND EXISTS (
        SELECT 1 FROM public.product_type_variant_attribute
        WHERE product_type_id = NEW.product_type_id AND attribute_id = NEW.attribute_id))
     OR (TG_TABLE_NAME = 'product_type_variant_attribute' AND EXISTS (
        SELECT 1 FROM public.product_type_attribute
        WHERE product_type_id = NEW.product_type_id AND attribute_id = NEW.attribute_id)) THEN
    RAISE EXCEPTION 'attribute % is already assigned to product type % at the other level',
      NEW.attribute_id, NEW.product_type_id
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'product_type_attribute_level_exclusive';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "product_type_attribute_level_exclusive" BEFORE INSERT ON "product_type_attribute"
  FOR EACH ROW EXECUTE FUNCTION "product_type_attribute_level_exclusive"();
--> statement-breakpoint
CREATE TRIGGER "product_type_attribute_level_exclusive" BEFORE INSERT ON "product_type_variant_attribute"
  FOR EACH ROW EXECUTE FUNCTION "product_type_attribute_level_exclusive"();
