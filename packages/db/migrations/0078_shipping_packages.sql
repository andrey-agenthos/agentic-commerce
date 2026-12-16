CREATE TABLE "shipping_package" (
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
	"type" text DEFAULT 'box' NOT NULL,
	"inner_length_mm" numeric(10, 2) NOT NULL,
	"inner_width_mm" numeric(10, 2) NOT NULL,
	"inner_height_mm" numeric(10, 2) NOT NULL,
	"outer_length_mm" numeric(10, 2),
	"outer_width_mm" numeric(10, 2),
	"outer_height_mm" numeric(10, 2),
	"tare_weight_grams" numeric(12, 3) DEFAULT '0' NOT NULL,
	"max_weight_grams" numeric(12, 3),
	"carrier_package_codes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "pkg_name_length" CHECK (char_length("shipping_package"."name") BETWEEN 1 AND 100),
	CONSTRAINT "pkg_type_enum" CHECK ("shipping_package"."type" IN ('box', 'envelope', 'soft_pack', 'tube', 'pallet')),
	CONSTRAINT "pkg_inner_positive" CHECK ("shipping_package"."inner_length_mm" > 0 AND "shipping_package"."inner_width_mm" > 0 AND "shipping_package"."inner_height_mm" > 0),
	CONSTRAINT "pkg_inner_sorted" CHECK ("shipping_package"."inner_length_mm" >= "shipping_package"."inner_width_mm" AND "shipping_package"."inner_width_mm" >= "shipping_package"."inner_height_mm"),
	CONSTRAINT "pkg_outer_complete" CHECK (("shipping_package"."outer_length_mm" IS NULL) = ("shipping_package"."outer_width_mm" IS NULL)
        AND ("shipping_package"."outer_width_mm" IS NULL) = ("shipping_package"."outer_height_mm" IS NULL)),
	CONSTRAINT "pkg_outer_not_smaller" CHECK ("shipping_package"."outer_length_mm" IS NULL OR ("shipping_package"."outer_length_mm" >= "shipping_package"."inner_length_mm"
        AND "shipping_package"."outer_width_mm" >= "shipping_package"."inner_width_mm" AND "shipping_package"."outer_height_mm" >= "shipping_package"."inner_height_mm")),
	CONSTRAINT "pkg_tare_nonnegative" CHECK ("shipping_package"."tare_weight_grams" >= 0),
	CONSTRAINT "pkg_max_weight_above_tare" CHECK ("shipping_package"."max_weight_grams" IS NULL OR "shipping_package"."max_weight_grams" > "shipping_package"."tare_weight_grams")
);
--> statement-breakpoint
ALTER TABLE "shipping_package" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "shipping_package" ADD CONSTRAINT "shipping_package_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_pkg_name" ON "shipping_package" USING btree ("environment_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "ux_pkg_default" ON "shipping_package" USING btree ("environment_id") WHERE "shipping_package"."is_default";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipping_package" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));