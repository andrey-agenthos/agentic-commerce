CREATE TABLE "bundle_choice_group" (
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
	"bundle_product_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"option_source" text DEFAULT 'variants' NOT NULL,
	"option_variant_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"option_product_id" uuid,
	"option_selector" jsonb,
	"min_choices" smallint DEFAULT 1 NOT NULL,
	"max_choices" smallint DEFAULT 1 NOT NULL,
	"allow_duplicates" boolean DEFAULT true NOT NULL,
	"option_surcharges" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "bundle_choice_group_choices" CHECK ("bundle_choice_group"."min_choices" between 1 and 20 and "bundle_choice_group"."max_choices" between "bundle_choice_group"."min_choices" and 20),
	CONSTRAINT "bundle_choice_group_name" CHECK (char_length("bundle_choice_group"."name") between 1 and 120)
);
--> statement-breakpoint
ALTER TABLE "bundle_choice_group" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "bundle_component" (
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
	"bundle_variant_id" uuid NOT NULL,
	"component_variant_id" uuid,
	"choice_group_id" uuid,
	"quantity" integer DEFAULT 1 NOT NULL,
	"is_optional" boolean DEFAULT false NOT NULL,
	"default_selected" boolean DEFAULT true NOT NULL,
	"optional_price_deltas" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"allocation_weight" numeric(12, 4),
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "bundle_component_one_target" CHECK (("bundle_component"."component_variant_id" is null) <> ("bundle_component"."choice_group_id" is null)),
	CONSTRAINT "bundle_component_quantity" CHECK ("bundle_component"."quantity" between 1 and 100),
	CONSTRAINT "bundle_component_weight" CHECK ("bundle_component"."allocation_weight" is null or "bundle_component"."allocation_weight" > 0)
);
--> statement-breakpoint
ALTER TABLE "bundle_component" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "bundle_definition" (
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
	"bundle_kind" text DEFAULT 'fixed' NOT NULL,
	"price_strategy" text DEFAULT 'fixed_price' NOT NULL,
	"discount_percent" numeric(7, 4),
	"discount_amounts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"price_rounding" text DEFAULT 'none' NOT NULL,
	"allocation_method" text DEFAULT 'list_price' NOT NULL,
	"return_policy" text DEFAULT 'per_component' NOT NULL,
	"ship_together" boolean DEFAULT true NOT NULL,
	"show_components_on_documents" boolean DEFAULT true NOT NULL,
	"discountable" boolean DEFAULT true NOT NULL,
	"components_count_cache" smallint DEFAULT 0 NOT NULL,
	"min_margin_percent" numeric(7, 4),
	"price_managed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "bundle_definition_discount_percent" CHECK ("bundle_definition"."discount_percent" is null or ("bundle_definition"."discount_percent" > 0 and "bundle_definition"."discount_percent" < 100))
);
--> statement-breakpoint
ALTER TABLE "bundle_definition" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bundle_choice_group" ADD CONSTRAINT "bundle_choice_group_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bundle_choice_group" ADD CONSTRAINT "bundle_choice_group_bundle_product_id_product_id_fk" FOREIGN KEY ("bundle_product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bundle_choice_group" ADD CONSTRAINT "bundle_choice_group_option_product_id_product_id_fk" FOREIGN KEY ("option_product_id") REFERENCES "public"."product"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bundle_component" ADD CONSTRAINT "bundle_component_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bundle_component" ADD CONSTRAINT "bundle_component_bundle_variant_id_product_variant_id_fk" FOREIGN KEY ("bundle_variant_id") REFERENCES "public"."product_variant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bundle_component" ADD CONSTRAINT "bundle_component_component_variant_id_product_variant_id_fk" FOREIGN KEY ("component_variant_id") REFERENCES "public"."product_variant"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bundle_component" ADD CONSTRAINT "bundle_component_choice_group_id_bundle_choice_group_id_fk" FOREIGN KEY ("choice_group_id") REFERENCES "public"."bundle_choice_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bundle_definition" ADD CONSTRAINT "bundle_definition_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bundle_definition" ADD CONSTRAINT "bundle_definition_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bundle_choice_group_product" ON "bundle_choice_group" USING btree ("environment_id","bundle_product_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "bundle_component_variant_unique" ON "bundle_component" USING btree ("environment_id","bundle_variant_id","component_variant_id") WHERE "bundle_component"."component_variant_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "bundle_component_group_unique" ON "bundle_component" USING btree ("environment_id","bundle_variant_id","choice_group_id") WHERE "bundle_component"."choice_group_id" is not null;--> statement-breakpoint
CREATE INDEX "bundle_component_reverse" ON "bundle_component" USING btree ("environment_id","component_variant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bundle_definition_product_unique" ON "bundle_definition" USING btree ("environment_id","product_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bundle_choice_group" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bundle_component" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bundle_definition" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));