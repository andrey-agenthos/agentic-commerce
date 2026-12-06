CREATE TABLE "warehouse" (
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
	"address" jsonb NOT NULL,
	"country" char(2) GENERATED ALWAYS AS ((address->>'country')) STORED,
	"country_area" text GENERATED ALWAYS AS ((address->>'country_area')) STORED,
	"postal_code" text GENERATED ALWAYS AS ((address->>'postal_code')) STORED,
	"latitude" numeric(9, 6),
	"longitude" numeric(9, 6),
	"email" "citext",
	"phone" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"is_private" boolean DEFAULT false NOT NULL,
	"is_shipping_enabled" boolean DEFAULT true NOT NULL,
	"click_and_collect_option" text DEFAULT 'disabled' NOT NULL,
	"pickup_instructions" text,
	"pickup_ready_minutes" integer DEFAULT 120,
	"pickup_hold_days" smallint DEFAULT 7,
	"opening_hours" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"timezone" text NOT NULL,
	"fulfillment_cutoff_time" time,
	"processing_days" smallint DEFAULT 1 NOT NULL,
	"business_days" smallint[] DEFAULT '{1,2,3,4,5}'::smallint[] NOT NULL,
	"holidays" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"external_reference" text,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "warehouse_name_length" CHECK (char_length("warehouse"."name") BETWEEN 1 AND 250),
	CONSTRAINT "warehouse_description_length" CHECK (char_length("warehouse"."description") <= 2000),
	CONSTRAINT "warehouse_latitude_range" CHECK ("warehouse"."latitude" BETWEEN -90 AND 90),
	CONSTRAINT "warehouse_longitude_range" CHECK ("warehouse"."longitude" BETWEEN -180 AND 180),
	CONSTRAINT "warehouse_private_no_pickup" CHECK ("warehouse"."is_private" = false OR "warehouse"."click_and_collect_option" = 'disabled'),
	CONSTRAINT "warehouse_cc_option_valid" CHECK ("warehouse"."click_and_collect_option" IN ('disabled','local_stock','all_warehouses')),
	CONSTRAINT "warehouse_pickup_ready_range" CHECK ("warehouse"."pickup_ready_minutes" BETWEEN 0 AND 20160),
	CONSTRAINT "warehouse_pickup_hold_range" CHECK ("warehouse"."pickup_hold_days" BETWEEN 1 AND 60),
	CONSTRAINT "warehouse_processing_days_range" CHECK ("warehouse"."processing_days" BETWEEN 0 AND 30),
	CONSTRAINT "warehouse_business_days_valid" CHECK (cardinality("warehouse"."business_days") >= 1 AND "warehouse"."business_days" <@ ARRAY[1,2,3,4,5,6,7]::smallint[]),
	CONSTRAINT "warehouse_holidays_limit" CHECK (jsonb_array_length("warehouse"."holidays") <= 400)
);
--> statement-breakpoint
ALTER TABLE "warehouse" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "warehouse_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text,
	"pickup_instructions" text,
	"opening_hours_note" text,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "warehouse_translation_warehouse_id_locale_pk" PRIMARY KEY("warehouse_id","locale"),
	CONSTRAINT "warehouse_translation_name_length" CHECK (char_length("warehouse_translation"."name") <= 250),
	CONSTRAINT "warehouse_translation_pickup_length" CHECK (char_length("warehouse_translation"."pickup_instructions") <= 2000),
	CONSTRAINT "warehouse_translation_note_length" CHECK (char_length("warehouse_translation"."opening_hours_note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "warehouse_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "warehouse" ADD CONSTRAINT "warehouse_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouse_translation" ADD CONSTRAINT "warehouse_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouse_translation" ADD CONSTRAINT "warehouse_translation_warehouse_id_warehouse_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_warehouse_slug" ON "warehouse" USING btree ("environment_id","slug") WHERE "warehouse"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_warehouse_name" ON "warehouse" USING btree ("environment_id",lower("name")) WHERE "warehouse"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_warehouse_extref" ON "warehouse" USING btree ("environment_id","external_reference") WHERE "warehouse"."external_reference" IS NOT NULL AND "warehouse"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "ix_warehouse_cc" ON "warehouse" USING btree ("environment_id","click_and_collect_option") WHERE "warehouse"."is_active" AND "warehouse"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "ix_warehouse_geo" ON "warehouse" USING btree ("environment_id","latitude","longitude") WHERE "warehouse"."latitude" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_warehouse_translation_locale" ON "warehouse_translation" USING btree ("environment_id","locale");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "warehouse" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "warehouse_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));