CREATE TABLE "checkout_delivery" (
	"checkout_id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"kind" text NOT NULL,
	"delivery_type" text NOT NULL,
	"option_id" text NOT NULL,
	"shipping_method_id" uuid,
	"external_method_id" text,
	"external_app_id" text,
	"pickup_warehouse_id" uuid,
	"pickup_point_id" text,
	"pickup_point_snapshot" jsonb,
	"method_name" text NOT NULL,
	"method_description" jsonb,
	"carrier_key" text,
	"carrier_service" text,
	"quoted_price_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"currency" char(3) NOT NULL,
	"tax_class_id" uuid,
	"estimated_delivery_from" date,
	"estimated_delivery_to" date,
	"phone" text,
	"external_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"snapshot" jsonb NOT NULL,
	"quoted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"is_valid" boolean DEFAULT true NOT NULL,
	"invalid_reason" text,
	"selected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "checkout_delivery_kind" CHECK ("checkout_delivery"."kind" IN ('shipping', 'click_and_collect', 'pickup_point')),
	CONSTRAINT "checkout_delivery_target" CHECK (("checkout_delivery"."kind" <> 'click_and_collect' OR "checkout_delivery"."pickup_warehouse_id" IS NOT NULL)
        AND ("checkout_delivery"."kind" <> 'pickup_point' OR "checkout_delivery"."pickup_point_id" IS NOT NULL)),
	CONSTRAINT "checkout_delivery_price" CHECK ("checkout_delivery"."quoted_price_amount" >= 0)
);
--> statement-breakpoint
ALTER TABLE "checkout_delivery" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "checkout_delivery" ADD CONSTRAINT "checkout_delivery_checkout_id_checkout_id_fk" FOREIGN KEY ("checkout_id") REFERENCES "public"."checkout"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_delivery" ADD CONSTRAINT "checkout_delivery_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_delivery" ADD CONSTRAINT "checkout_delivery_currency_currency_code_fk" FOREIGN KEY ("currency") REFERENCES "public"."currency"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_delivery" ADD CONSTRAINT "checkout_delivery_tax_class_id_tax_class_id_fk" FOREIGN KEY ("tax_class_id") REFERENCES "public"."tax_class"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_checkout_delivery_env" ON "checkout_delivery" USING btree ("environment_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "checkout_delivery" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));