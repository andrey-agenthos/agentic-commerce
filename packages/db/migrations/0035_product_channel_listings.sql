CREATE TABLE "product_channel_listing" (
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
	"channel_id" uuid NOT NULL,
	"is_published" boolean DEFAULT false NOT NULL,
	"published_at" timestamp with time zone,
	"unpublish_at" timestamp with time zone,
	"visible_in_listings" boolean DEFAULT true NOT NULL,
	"available_for_purchase_at" timestamp with time zone,
	"is_visible_cached" boolean DEFAULT false NOT NULL,
	"currency" char(3) NOT NULL,
	"price_min_amount" numeric(19, 4),
	"price_max_amount" numeric(19, 4),
	"discounted_price_min_amount" numeric(19, 4),
	"discounted_price_max_amount" numeric(19, 4),
	"is_on_sale_cached" boolean DEFAULT false NOT NULL,
	"price_caches_updated_at" timestamp with time zone,
	CONSTRAINT "product_channel_listing_unpublish_after_publish" CHECK ("product_channel_listing"."unpublish_at" IS NULL OR "product_channel_listing"."published_at" IS NULL OR "product_channel_listing"."unpublish_at" > "product_channel_listing"."published_at")
);
--> statement-breakpoint
ALTER TABLE "product_channel_listing" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "variant_channel_listing" (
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
	"variant_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"product_channel_listing_id" uuid NOT NULL,
	"currency" char(3) NOT NULL,
	"price_amount" numeric(19, 4),
	"compare_at_amount" numeric(19, 4),
	"cost_amount" numeric(19, 4),
	"discounted_price_amount" numeric(19, 4),
	"discount_promotion_id" uuid,
	"discounted_price_updated_at" timestamp with time zone,
	"reduction_started_at" timestamp with time zone,
	"prior_price_amount" numeric(19, 4),
	"prior_price_override_amount" numeric(19, 4),
	"is_available_for_purchase" boolean DEFAULT true NOT NULL,
	"preorder_quantity_threshold" integer,
	"open_amount_min" numeric(19, 4),
	"open_amount_max" numeric(19, 4),
	"price_updated_at" timestamp with time zone,
	CONSTRAINT "variant_channel_listing_amounts" CHECK (("variant_channel_listing"."price_amount" IS NULL OR ("variant_channel_listing"."price_amount" >= 0 AND "variant_channel_listing"."price_amount" <= 999999999))
        AND ("variant_channel_listing"."cost_amount" IS NULL OR "variant_channel_listing"."cost_amount" >= 0)
        AND ("variant_channel_listing"."discounted_price_amount" IS NULL OR "variant_channel_listing"."discounted_price_amount" <= "variant_channel_listing"."price_amount")
        AND ("variant_channel_listing"."prior_price_override_amount" IS NULL OR "variant_channel_listing"."prior_price_override_amount" >= 0)),
	CONSTRAINT "variant_channel_listing_open_amount" CHECK (("variant_channel_listing"."open_amount_min" IS NULL OR "variant_channel_listing"."open_amount_min" > 0)
        AND ("variant_channel_listing"."open_amount_max" IS NULL OR "variant_channel_listing"."open_amount_min" IS NULL OR "variant_channel_listing"."open_amount_max" >= "variant_channel_listing"."open_amount_min")),
	CONSTRAINT "variant_channel_listing_preorder_threshold" CHECK ("variant_channel_listing"."preorder_quantity_threshold" IS NULL OR "variant_channel_listing"."preorder_quantity_threshold" >= 0)
);
--> statement-breakpoint
ALTER TABLE "variant_channel_listing" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "product_channel_listing" ADD CONSTRAINT "product_channel_listing_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_channel_listing" ADD CONSTRAINT "product_channel_listing_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_channel_listing" ADD CONSTRAINT "product_channel_listing_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_channel_listing" ADD CONSTRAINT "variant_channel_listing_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_channel_listing" ADD CONSTRAINT "variant_channel_listing_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_channel_listing" ADD CONSTRAINT "variant_channel_listing_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_channel_listing" ADD CONSTRAINT "variant_channel_listing_product_channel_listing_id_product_channel_listing_id_fk" FOREIGN KEY ("product_channel_listing_id") REFERENCES "public"."product_channel_listing"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_pcl_product_channel" ON "product_channel_listing" USING btree ("environment_id","product_id","channel_id");--> statement-breakpoint
CREATE INDEX "ix_pcl_channel_visible" ON "product_channel_listing" USING btree ("environment_id","channel_id","is_visible_cached","visible_in_listings");--> statement-breakpoint
CREATE INDEX "ix_pcl_schedule_publish" ON "product_channel_listing" USING btree ("environment_id","published_at") WHERE "product_channel_listing"."is_published" AND NOT "product_channel_listing"."is_visible_cached";--> statement-breakpoint
CREATE INDEX "ix_pcl_schedule_unpublish" ON "product_channel_listing" USING btree ("environment_id","unpublish_at") WHERE "product_channel_listing"."unpublish_at" IS NOT NULL AND "product_channel_listing"."is_visible_cached";--> statement-breakpoint
CREATE INDEX "ix_pcl_channel_price" ON "product_channel_listing" USING btree ("environment_id","channel_id","discounted_price_min_amount");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_vcl_variant_channel" ON "variant_channel_listing" USING btree ("environment_id","variant_id","channel_id");--> statement-breakpoint
CREATE INDEX "ix_vcl_channel_price" ON "variant_channel_listing" USING btree ("environment_id","channel_id","price_amount");--> statement-breakpoint
CREATE INDEX "ix_vcl_pcl" ON "variant_channel_listing" USING btree ("environment_id","product_channel_listing_id");--> statement-breakpoint
CREATE INDEX "ix_vcl_promotion" ON "variant_channel_listing" USING btree ("environment_id","discount_promotion_id") WHERE "variant_channel_listing"."discount_promotion_id" IS NOT NULL;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "product_channel_listing" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "variant_channel_listing" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));