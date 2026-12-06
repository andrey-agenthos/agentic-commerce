CREATE TABLE "category_product_pin" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"pinned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"pinned_by_type" text,
	"pinned_by_id" uuid,
	CONSTRAINT "category_product_pin_category_id_product_id_pk" PRIMARY KEY("category_id","product_id"),
	CONSTRAINT "cpp_position_uq" UNIQUE("category_id","position"),
	CONSTRAINT "category_product_pin_position" CHECK ("category_product_pin"."position" BETWEEN 1 AND 500)
);
--> statement-breakpoint
ALTER TABLE "category_product_pin" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "category_product_pin" ADD CONSTRAINT "category_product_pin_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_product_pin" ADD CONSTRAINT "category_product_pin_category_id_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."category"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_product_pin" ADD CONSTRAINT "category_product_pin_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cpp_product_ix" ON "category_product_pin" USING btree ("environment_id","product_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "category_product_pin" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));