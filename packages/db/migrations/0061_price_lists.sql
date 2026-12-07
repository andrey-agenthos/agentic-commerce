CREATE TABLE "price_list" (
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
	"code" text NOT NULL,
	"description" text,
	"storefront_label" text,
	"channel_id" uuid,
	"currency" char(3) NOT NULL,
	"type" text DEFAULT 'override' NOT NULL,
	"adjust_percent" numeric(7, 4),
	"adjust_basis" text DEFAULT 'price' NOT NULL,
	"adjust_scope" jsonb DEFAULT '{"all":true}'::jsonb NOT NULL,
	"rounding" text DEFAULT 'none' NOT NULL,
	"tier_quantity_basis" text DEFAULT 'variant' NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"cap_at_base_price" boolean DEFAULT true NOT NULL,
	"allow_catalogue_promotions" boolean DEFAULT false NOT NULL,
	"promotion_policy" text DEFAULT 'exclusive' NOT NULL,
	"allow_order_discounts" boolean DEFAULT true NOT NULL,
	"report_as_discount" boolean DEFAULT false NOT NULL,
	"compare_at_mode" text DEFAULT 'base_price' NOT NULL,
	"is_consumer_facing" boolean DEFAULT false NOT NULL,
	"valid_from" timestamp with time zone,
	"valid_until" timestamp with time zone,
	"status" text DEFAULT 'draft' NOT NULL,
	"announced_state" text,
	"entry_count" integer DEFAULT 0 NOT NULL,
	"external_reference" text,
	CONSTRAINT "price_list_type_enum" CHECK ("price_list"."type" IN ('override', 'percent_adjust')),
	CONSTRAINT "price_list_adjust_basis_enum" CHECK ("price_list"."adjust_basis" IN ('price', 'compare_at', 'cost')),
	CONSTRAINT "price_list_rounding_enum" CHECK ("price_list"."rounding" IN ('none', 'nearest_unit', 'up_to_99', 'up_to_95', 'up_to_90', 'up_to_00', 'nearest_5', 'nearest_10')),
	CONSTRAINT "price_list_tier_basis_enum" CHECK ("price_list"."tier_quantity_basis" IN ('variant', 'product')),
	CONSTRAINT "price_list_promotion_policy_enum" CHECK ("price_list"."promotion_policy" IN ('exclusive', 'stack', 'best_of')),
	CONSTRAINT "price_list_compare_at_mode_enum" CHECK ("price_list"."compare_at_mode" IN ('none', 'base_price', 'entry')),
	CONSTRAINT "price_list_status_enum" CHECK ("price_list"."status" IN ('draft', 'active', 'archived')),
	CONSTRAINT "price_list_announced_state_enum" CHECK ("price_list"."announced_state" is null or "price_list"."announced_state" in ('scheduled', 'live', 'ended')),
	CONSTRAINT "price_list_name_length" CHECK (char_length("price_list"."name") between 1 and 100),
	CONSTRAINT "price_list_code_length" CHECK (char_length("price_list"."code") between 1 and 64),
	CONSTRAINT "price_list_description_length" CHECK (char_length("price_list"."description") <= 1000),
	CONSTRAINT "price_list_label_length" CHECK (char_length("price_list"."storefront_label") <= 64),
	CONSTRAINT "price_list_priority_range" CHECK ("price_list"."priority" between -1000 and 1000),
	CONSTRAINT "price_list_adjust_percent" CHECK (("price_list"."type" = 'percent_adjust') = ("price_list"."adjust_percent" is not null)
        and ("price_list"."adjust_percent" is null or "price_list"."adjust_percent" between -99.9999 and 1000)),
	CONSTRAINT "price_list_validity" CHECK ("price_list"."valid_until" is null or "price_list"."valid_from" is null or "price_list"."valid_until" > "price_list"."valid_from"),
	CONSTRAINT "price_list_promotion_flags" CHECK ("price_list"."promotion_policy" = 'exclusive' or "price_list"."allow_catalogue_promotions"),
	CONSTRAINT "price_list_scope_object" CHECK (jsonb_typeof("price_list"."adjust_scope") = 'object')
);
--> statement-breakpoint
ALTER TABLE "price_list" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "price_list_assignment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"price_list_id" uuid NOT NULL,
	"assignee_type" text NOT NULL,
	"customer_group_id" uuid,
	"customer_id" uuid,
	"audience_scope" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	CONSTRAINT "price_list_assignment_type_enum" CHECK ("price_list_assignment"."assignee_type" IN ('customer_group', 'customer', 'channel_audience')),
	CONSTRAINT "price_list_assignment_shape" CHECK (("price_list_assignment"."assignee_type" = 'customer_group') = ("price_list_assignment"."customer_group_id" is not null)
        and ("price_list_assignment"."assignee_type" = 'customer') = ("price_list_assignment"."customer_id" is not null)
        and ("price_list_assignment"."assignee_type" = 'channel_audience') = ("price_list_assignment"."audience_scope" is not null)),
	CONSTRAINT "price_list_assignment_audience_enum" CHECK ("price_list_assignment"."audience_scope" is null or "price_list_assignment"."audience_scope" in ('everyone', 'logged_in'))
);
--> statement-breakpoint
ALTER TABLE "price_list_assignment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "price_list_entry" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"price_list_id" uuid NOT NULL,
	"variant_id" uuid,
	"product_id" uuid,
	"min_quantity" integer DEFAULT 1 NOT NULL,
	"price_amount" numeric(19, 4),
	"adjust_percent" numeric(7, 4),
	"compare_at_amount" numeric(19, 4),
	"currency" char(3) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	"updated_by_type" text,
	"updated_by_id" uuid,
	CONSTRAINT "price_list_entry_target" CHECK (("price_list_entry"."variant_id" is null) <> ("price_list_entry"."product_id" is null)),
	CONSTRAINT "price_list_entry_value" CHECK (("price_list_entry"."price_amount" is null) <> ("price_list_entry"."adjust_percent" is null)),
	CONSTRAINT "price_list_entry_min_quantity" CHECK ("price_list_entry"."min_quantity" between 1 and 1000000),
	CONSTRAINT "price_list_entry_amounts" CHECK (("price_list_entry"."price_amount" is null or "price_list_entry"."price_amount" >= 0)
        and ("price_list_entry"."adjust_percent" is null or "price_list_entry"."adjust_percent" between -99.9999 and 1000)
        and ("price_list_entry"."compare_at_amount" is null or "price_list_entry"."compare_at_amount" >= 0))
);
--> statement-breakpoint
ALTER TABLE "price_list_entry" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "price_list" ADD CONSTRAINT "price_list_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_list" ADD CONSTRAINT "price_list_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_list" ADD CONSTRAINT "price_list_currency_currency_code_fk" FOREIGN KEY ("currency") REFERENCES "public"."currency"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_list_assignment" ADD CONSTRAINT "price_list_assignment_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_list_assignment" ADD CONSTRAINT "price_list_assignment_price_list_id_price_list_id_fk" FOREIGN KEY ("price_list_id") REFERENCES "public"."price_list"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_list_assignment" ADD CONSTRAINT "price_list_assignment_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_list_entry" ADD CONSTRAINT "price_list_entry_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_list_entry" ADD CONSTRAINT "price_list_entry_price_list_id_price_list_id_fk" FOREIGN KEY ("price_list_id") REFERENCES "public"."price_list"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_list_entry" ADD CONSTRAINT "price_list_entry_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_list_entry" ADD CONSTRAINT "price_list_entry_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_prl_code" ON "price_list" USING btree ("environment_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_prl_name" ON "price_list" USING btree ("environment_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "uq_prl_extref" ON "price_list" USING btree ("environment_id","external_reference") WHERE "price_list"."external_reference" is not null;--> statement-breakpoint
CREATE INDEX "ix_prl_active" ON "price_list" USING btree ("environment_id","status","currency","channel_id","priority" desc);--> statement-breakpoint
CREATE UNIQUE INDEX "uq_pla_group" ON "price_list_assignment" USING btree ("environment_id","price_list_id","customer_group_id") WHERE "price_list_assignment"."assignee_type" = 'customer_group';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_pla_customer" ON "price_list_assignment" USING btree ("environment_id","price_list_id","customer_id") WHERE "price_list_assignment"."assignee_type" = 'customer';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_pla_audience" ON "price_list_assignment" USING btree ("environment_id","price_list_id") WHERE "price_list_assignment"."assignee_type" = 'channel_audience';--> statement-breakpoint
CREATE INDEX "ix_pla_group" ON "price_list_assignment" USING btree ("environment_id","customer_group_id");--> statement-breakpoint
CREATE INDEX "ix_pla_customer" ON "price_list_assignment" USING btree ("environment_id","customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_ple" ON "price_list_entry" USING btree ("environment_id","price_list_id",coalesce("variant_id", "product_id"),"min_quantity");--> statement-breakpoint
CREATE INDEX "ix_ple_variant" ON "price_list_entry" USING btree ("environment_id","variant_id","price_list_id");--> statement-breakpoint
CREATE INDEX "ix_ple_product" ON "price_list_entry" USING btree ("environment_id","product_id","price_list_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "price_list" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "price_list_assignment" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "price_list_entry" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));