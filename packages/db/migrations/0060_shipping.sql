CREATE TABLE "shipping_method" (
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
	"shipping_zone_id" uuid NOT NULL,
	"name" text NOT NULL,
	"internal_name" text,
	"description" jsonb,
	"fulfillment_type" text DEFAULT 'ship_to_address' NOT NULL,
	"rate_type" text DEFAULT 'flat' NOT NULL,
	"carrier_account_id" uuid,
	"carrier_service_code" text,
	"pickup_point_provider" text,
	"pickup_point_types" text[] DEFAULT '{}'::text[] NOT NULL,
	"external_app_id" uuid,
	"min_weight_grams" numeric(12, 3),
	"max_weight_grams" numeric(12, 3),
	"max_parcel_length_mm" numeric(10, 2),
	"max_parcel_width_mm" numeric(10, 2),
	"max_parcel_height_mm" numeric(10, 2),
	"max_parcels" smallint,
	"use_dimensional_weight" boolean DEFAULT false NOT NULL,
	"dim_divisor" integer,
	"processing_days_override" smallint,
	"cutoff_time_override" time,
	"transit_days_min" smallint,
	"transit_days_max" smallint,
	"delivery_weekdays" smallint[] DEFAULT '{1,2,3,4,5}'::smallint[] NOT NULL,
	"use_carrier_estimate" boolean DEFAULT false NOT NULL,
	"tax_class_id" uuid,
	"requires_phone" boolean DEFAULT false NOT NULL,
	"allows_cash_on_delivery" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"rate_config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"local_delivery_config" jsonb,
	"label_defaults" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"external_reference" text,
	CONSTRAINT "shipping_method_name_length" CHECK (char_length("shipping_method"."name") BETWEEN 1 AND 200),
	CONSTRAINT "shipping_method_internal_name_length" CHECK (char_length("shipping_method"."internal_name") <= 200),
	CONSTRAINT "shipping_method_fulfillment_type_enum" CHECK ("shipping_method"."fulfillment_type" IN ('ship_to_address', 'pickup_point', 'local_delivery')),
	CONSTRAINT "shipping_method_rate_type_enum" CHECK ("shipping_method"."rate_type" IN ('flat', 'price_based', 'weight_based', 'per_item', 'table', 'free', 'carrier_calculated', 'external_app')),
	CONSTRAINT "shipping_method_weight_range" CHECK ("shipping_method"."min_weight_grams" >= 0 AND ("shipping_method"."max_weight_grams" IS NULL OR "shipping_method"."min_weight_grams" IS NULL OR "shipping_method"."max_weight_grams" > "shipping_method"."min_weight_grams")),
	CONSTRAINT "shipping_method_max_parcels_range" CHECK ("shipping_method"."max_parcels" BETWEEN 1 AND 50),
	CONSTRAINT "shipping_method_dim_divisor_range" CHECK ("shipping_method"."dim_divisor" BETWEEN 1000 AND 10000),
	CONSTRAINT "shipping_method_processing_range" CHECK ("shipping_method"."processing_days_override" BETWEEN 0 AND 30),
	CONSTRAINT "shipping_method_transit_range" CHECK ("shipping_method"."transit_days_min" BETWEEN 0 AND 60 AND ("shipping_method"."transit_days_max" IS NULL OR ("shipping_method"."transit_days_max" <= 90 AND ("shipping_method"."transit_days_min" IS NULL OR "shipping_method"."transit_days_max" >= "shipping_method"."transit_days_min")))),
	CONSTRAINT "shipping_method_weekdays_valid" CHECK (cardinality("shipping_method"."delivery_weekdays") >= 1 AND "shipping_method"."delivery_weekdays" <@ ARRAY[1,2,3,4,5,6,7]::smallint[])
);
--> statement-breakpoint
ALTER TABLE "shipping_method" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "shipping_method_channel_listing" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"shipping_method_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"currency" char(3) NOT NULL,
	"price_amount" numeric(19, 4),
	"additional_item_amount" numeric(19, 4),
	"min_order_value_amount" numeric(19, 4),
	"max_order_value_amount" numeric(19, 4),
	"free_above_amount" numeric(19, 4),
	"handling_fee_amount" numeric(19, 4),
	"fallback_price_amount" numeric(19, 4),
	"is_enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_type" text,
	"updated_by_id" uuid,
	CONSTRAINT "smcl_amounts_non_negative" CHECK (coalesce("shipping_method_channel_listing"."price_amount", 0) >= 0 AND coalesce("shipping_method_channel_listing"."additional_item_amount", 0) >= 0
        AND coalesce("shipping_method_channel_listing"."min_order_value_amount", 0) >= 0 AND coalesce("shipping_method_channel_listing"."free_above_amount", 0) >= 0
        AND coalesce("shipping_method_channel_listing"."handling_fee_amount", 0) >= 0 AND coalesce("shipping_method_channel_listing"."fallback_price_amount", 0) >= 0),
	CONSTRAINT "smcl_max_above_min" CHECK ("shipping_method_channel_listing"."max_order_value_amount" IS NULL OR "shipping_method_channel_listing"."max_order_value_amount" > coalesce("shipping_method_channel_listing"."min_order_value_amount", 0))
);
--> statement-breakpoint
ALTER TABLE "shipping_method_channel_listing" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "shipping_method_excluded_product" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"shipping_method_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	CONSTRAINT "shipping_method_excluded_product_shipping_method_id_product_id_pk" PRIMARY KEY("shipping_method_id","product_id")
);
--> statement-breakpoint
ALTER TABLE "shipping_method_excluded_product" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "shipping_method_postal_rule" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"shipping_method_id" uuid NOT NULL,
	"country" char(2),
	"inclusion" text NOT NULL,
	"pattern" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "smpr_inclusion_enum" CHECK ("shipping_method_postal_rule"."inclusion" IN ('include', 'exclude')),
	CONSTRAINT "smpr_pattern_length" CHECK (char_length("shipping_method_postal_rule"."pattern") BETWEEN 1 AND 200),
	CONSTRAINT "smpr_note_length" CHECK (char_length("shipping_method_postal_rule"."note") <= 200)
);
--> statement-breakpoint
ALTER TABLE "shipping_method_postal_rule" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "shipping_method_rate_tier" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"shipping_method_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"basis" text NOT NULL,
	"min_value" numeric(19, 4) DEFAULT '0' NOT NULL,
	"max_value" numeric(19, 4),
	"destination_country" char(2),
	"destination_subdivision" text,
	"destination_postal_pattern" text,
	"price_amount" numeric(19, 4) NOT NULL,
	"per_unit_amount" numeric(19, 4),
	"per_unit_size" numeric(19, 4),
	"currency" char(3) NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "smrt_basis_enum" CHECK ("shipping_method_rate_tier"."basis" IN ('weight', 'price', 'quantity')),
	CONSTRAINT "smrt_min_non_negative" CHECK ("shipping_method_rate_tier"."min_value" >= 0),
	CONSTRAINT "smrt_max_above_min" CHECK ("shipping_method_rate_tier"."max_value" IS NULL OR "shipping_method_rate_tier"."max_value" > "shipping_method_rate_tier"."min_value"),
	CONSTRAINT "smrt_price_non_negative" CHECK ("shipping_method_rate_tier"."price_amount" >= 0 AND coalesce("shipping_method_rate_tier"."per_unit_amount", 0) >= 0),
	CONSTRAINT "smrt_per_unit_pair" CHECK (("shipping_method_rate_tier"."per_unit_amount" IS NULL) = ("shipping_method_rate_tier"."per_unit_size" IS NULL) AND coalesce("shipping_method_rate_tier"."per_unit_size", 1) > 0)
);
--> statement-breakpoint
ALTER TABLE "shipping_method_rate_tier" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "shipping_method_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"shipping_method_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text,
	"description" jsonb,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shipping_method_translation_shipping_method_id_locale_pk" PRIMARY KEY("shipping_method_id","locale"),
	CONSTRAINT "shipping_method_translation_name_length" CHECK (char_length("shipping_method_translation"."name") <= 200)
);
--> statement-breakpoint
ALTER TABLE "shipping_method_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "shipping_zone" (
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
	"description" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"external_reference" text,
	CONSTRAINT "shipping_zone_name_length" CHECK (char_length("shipping_zone"."name") BETWEEN 1 AND 200),
	CONSTRAINT "shipping_zone_description_length" CHECK (char_length("shipping_zone"."description") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "shipping_zone" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "shipping_zone_channel" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"shipping_zone_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shipping_zone_channel_shipping_zone_id_channel_id_pk" PRIMARY KEY("shipping_zone_id","channel_id")
);
--> statement-breakpoint
ALTER TABLE "shipping_zone_channel" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "shipping_zone_country" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"shipping_zone_id" uuid NOT NULL,
	"country" char(2) NOT NULL,
	"subdivision_codes" text[] DEFAULT '{}'::text[] NOT NULL,
	"postal_include" text[] DEFAULT '{}'::text[] NOT NULL,
	"postal_exclude" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shzc_subdivisions_limit" CHECK (cardinality("shipping_zone_country"."subdivision_codes") <= 200),
	CONSTRAINT "shzc_postal_include_limit" CHECK (cardinality("shipping_zone_country"."postal_include") <= 500),
	CONSTRAINT "shzc_postal_exclude_limit" CHECK (cardinality("shipping_zone_country"."postal_exclude") <= 500)
);
--> statement-breakpoint
ALTER TABLE "shipping_zone_country" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "shipping_zone_warehouse" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"shipping_zone_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shipping_zone_warehouse_shipping_zone_id_warehouse_id_pk" PRIMARY KEY("shipping_zone_id","warehouse_id")
);
--> statement-breakpoint
ALTER TABLE "shipping_zone_warehouse" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "shipping_method" ADD CONSTRAINT "shipping_method_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_method" ADD CONSTRAINT "shipping_method_shipping_zone_id_shipping_zone_id_fk" FOREIGN KEY ("shipping_zone_id") REFERENCES "public"."shipping_zone"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_method" ADD CONSTRAINT "shipping_method_tax_class_id_tax_class_id_fk" FOREIGN KEY ("tax_class_id") REFERENCES "public"."tax_class"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_method_channel_listing" ADD CONSTRAINT "shipping_method_channel_listing_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_method_channel_listing" ADD CONSTRAINT "shipping_method_channel_listing_shipping_method_id_shipping_method_id_fk" FOREIGN KEY ("shipping_method_id") REFERENCES "public"."shipping_method"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_method_channel_listing" ADD CONSTRAINT "shipping_method_channel_listing_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_method_excluded_product" ADD CONSTRAINT "shipping_method_excluded_product_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_method_excluded_product" ADD CONSTRAINT "shipping_method_excluded_product_shipping_method_id_shipping_method_id_fk" FOREIGN KEY ("shipping_method_id") REFERENCES "public"."shipping_method"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_method_excluded_product" ADD CONSTRAINT "shipping_method_excluded_product_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_method_postal_rule" ADD CONSTRAINT "shipping_method_postal_rule_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_method_postal_rule" ADD CONSTRAINT "shipping_method_postal_rule_shipping_method_id_shipping_method_id_fk" FOREIGN KEY ("shipping_method_id") REFERENCES "public"."shipping_method"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_method_rate_tier" ADD CONSTRAINT "shipping_method_rate_tier_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_method_rate_tier" ADD CONSTRAINT "shipping_method_rate_tier_shipping_method_id_shipping_method_id_fk" FOREIGN KEY ("shipping_method_id") REFERENCES "public"."shipping_method"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_method_rate_tier" ADD CONSTRAINT "shipping_method_rate_tier_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_method_translation" ADD CONSTRAINT "shipping_method_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_method_translation" ADD CONSTRAINT "shipping_method_translation_shipping_method_id_shipping_method_id_fk" FOREIGN KEY ("shipping_method_id") REFERENCES "public"."shipping_method"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_zone" ADD CONSTRAINT "shipping_zone_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_zone_channel" ADD CONSTRAINT "shipping_zone_channel_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_zone_channel" ADD CONSTRAINT "shipping_zone_channel_shipping_zone_id_shipping_zone_id_fk" FOREIGN KEY ("shipping_zone_id") REFERENCES "public"."shipping_zone"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_zone_channel" ADD CONSTRAINT "shipping_zone_channel_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_zone_country" ADD CONSTRAINT "shipping_zone_country_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_zone_country" ADD CONSTRAINT "shipping_zone_country_shipping_zone_id_shipping_zone_id_fk" FOREIGN KEY ("shipping_zone_id") REFERENCES "public"."shipping_zone"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_zone_country" ADD CONSTRAINT "shipping_zone_country_country_country_code_fk" FOREIGN KEY ("country") REFERENCES "public"."country"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_zone_warehouse" ADD CONSTRAINT "shipping_zone_warehouse_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_zone_warehouse" ADD CONSTRAINT "shipping_zone_warehouse_shipping_zone_id_shipping_zone_id_fk" FOREIGN KEY ("shipping_zone_id") REFERENCES "public"."shipping_zone"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_zone_warehouse" ADD CONSTRAINT "shipping_zone_warehouse_warehouse_id_warehouse_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_shm_extref" ON "shipping_method" USING btree ("environment_id","external_reference") WHERE "shipping_method"."external_reference" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_shm_zone" ON "shipping_method" USING btree ("environment_id","shipping_zone_id","sort");--> statement-breakpoint
CREATE INDEX "ix_shm_carrier" ON "shipping_method" USING btree ("environment_id","carrier_account_id");--> statement-breakpoint
CREATE INDEX "ix_shm_app" ON "shipping_method" USING btree ("environment_id","external_app_id") WHERE "shipping_method"."rate_type" = 'external_app';--> statement-breakpoint
CREATE UNIQUE INDEX "ux_smcl" ON "shipping_method_channel_listing" USING btree ("shipping_method_id","channel_id");--> statement-breakpoint
CREATE INDEX "ix_smcl_channel" ON "shipping_method_channel_listing" USING btree ("environment_id","channel_id");--> statement-breakpoint
CREATE INDEX "ix_smep_product" ON "shipping_method_excluded_product" USING btree ("environment_id","product_id");--> statement-breakpoint
CREATE INDEX "ix_smpr_method" ON "shipping_method_postal_rule" USING btree ("shipping_method_id","country");--> statement-breakpoint
CREATE INDEX "ix_smrt_method" ON "shipping_method_rate_tier" USING btree ("shipping_method_id","channel_id","basis","min_value");--> statement-breakpoint
CREATE INDEX "ix_smrt_channel" ON "shipping_method_rate_tier" USING btree ("environment_id","channel_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_shz_name" ON "shipping_zone" USING btree ("environment_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "ux_shz_extref" ON "shipping_zone" USING btree ("environment_id","external_reference") WHERE "shipping_zone"."external_reference" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_shz_default" ON "shipping_zone" USING btree ("environment_id") WHERE "shipping_zone"."is_default";--> statement-breakpoint
CREATE INDEX "ix_shzch_channel" ON "shipping_zone_channel" USING btree ("environment_id","channel_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_shzc_zone_country" ON "shipping_zone_country" USING btree ("shipping_zone_id","country");--> statement-breakpoint
CREATE INDEX "ix_shzc_country" ON "shipping_zone_country" USING btree ("environment_id","country");--> statement-breakpoint
CREATE INDEX "ix_shzw_warehouse" ON "shipping_zone_warehouse" USING btree ("environment_id","warehouse_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipping_method" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipping_method_channel_listing" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipping_method_excluded_product" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipping_method_postal_rule" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipping_method_rate_tier" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipping_method_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipping_zone" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipping_zone_channel" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipping_zone_country" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipping_zone_warehouse" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));