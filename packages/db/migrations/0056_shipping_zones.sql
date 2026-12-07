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
CREATE UNIQUE INDEX "ux_shz_name" ON "shipping_zone" USING btree ("environment_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "ux_shz_extref" ON "shipping_zone" USING btree ("environment_id","external_reference") WHERE "shipping_zone"."external_reference" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_shz_default" ON "shipping_zone" USING btree ("environment_id") WHERE "shipping_zone"."is_default";--> statement-breakpoint
CREATE INDEX "ix_shzch_channel" ON "shipping_zone_channel" USING btree ("environment_id","channel_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_shzc_zone_country" ON "shipping_zone_country" USING btree ("shipping_zone_id","country");--> statement-breakpoint
CREATE INDEX "ix_shzc_country" ON "shipping_zone_country" USING btree ("environment_id","country");--> statement-breakpoint
CREATE INDEX "ix_shzw_warehouse" ON "shipping_zone_warehouse" USING btree ("environment_id","warehouse_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipping_zone" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipping_zone_channel" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipping_zone_country" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipping_zone_warehouse" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));