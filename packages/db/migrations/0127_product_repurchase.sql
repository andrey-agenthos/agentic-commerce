CREATE TABLE "product_repurchase" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"median_days" integer NOT NULL,
	"intervals" integer NOT NULL,
	"computed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "product_repurchase_pk" PRIMARY KEY("environment_id","product_id"),
	CONSTRAINT "product_repurchase_values" CHECK ("product_repurchase"."median_days" >= 1 and "product_repurchase"."intervals" >= 1)
);
--> statement-breakpoint
ALTER TABLE "product_repurchase" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "product_repurchase" ADD CONSTRAINT "product_repurchase_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "product_repurchase" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));