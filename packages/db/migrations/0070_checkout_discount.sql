CREATE TABLE "checkout_discount" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"checkout_id" uuid NOT NULL,
	"engine_ref" text NOT NULL,
	"sort" smallint NOT NULL,
	"scope" text NOT NULL,
	"line_id" uuid,
	"source" text NOT NULL,
	"source_id" uuid,
	"promotion_rule_id" uuid,
	"voucher_code" text,
	"voucher_code_id" uuid,
	"discount_class" text,
	"promotion_type" text,
	"name" text NOT NULL,
	"reason" text,
	"value_type" text NOT NULL,
	"value" numeric(19, 4) NOT NULL,
	"amount" numeric(19, 4) NOT NULL,
	"currency" char(3) NOT NULL,
	"allocations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"quantity_affected" integer,
	"application_count" integer,
	"is_gift_reward" boolean DEFAULT false NOT NULL,
	"unit_amounts" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "checkout_discount_scope" CHECK ("checkout_discount"."scope" IN ('line', 'order', 'shipping')),
	CONSTRAINT "checkout_discount_source" CHECK ("checkout_discount"."source" IN ('promotion', 'voucher', 'bundle_offer', 'loyalty', 'manual', 'price_list')),
	CONSTRAINT "checkout_discount_line" CHECK (("checkout_discount"."scope" = 'line') = ("checkout_discount"."line_id" IS NOT NULL)),
	CONSTRAINT "checkout_discount_amount" CHECK ("checkout_discount"."amount" >= 0),
	CONSTRAINT "checkout_discount_value_type" CHECK ("checkout_discount"."value_type" IN ('fixed', 'percentage', 'fixed_price')),
	CONSTRAINT "checkout_discount_name_length" CHECK (char_length("checkout_discount"."name") <= 255)
);
--> statement-breakpoint
ALTER TABLE "checkout_discount" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "checkout_discount" ADD CONSTRAINT "checkout_discount_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_discount" ADD CONSTRAINT "checkout_discount_checkout_id_checkout_id_fk" FOREIGN KEY ("checkout_id") REFERENCES "public"."checkout"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_discount" ADD CONSTRAINT "checkout_discount_line_id_checkout_line_id_fk" FOREIGN KEY ("line_id") REFERENCES "public"."checkout_line"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_discount" ADD CONSTRAINT "checkout_discount_promotion_rule_id_promotion_rule_id_fk" FOREIGN KEY ("promotion_rule_id") REFERENCES "public"."promotion_rule"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_discount" ADD CONSTRAINT "checkout_discount_voucher_code_id_voucher_code_id_fk" FOREIGN KEY ("voucher_code_id") REFERENCES "public"."voucher_code"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_discount" ADD CONSTRAINT "checkout_discount_currency_currency_code_fk" FOREIGN KEY ("currency") REFERENCES "public"."currency"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_checkout_discount" ON "checkout_discount" USING btree ("environment_id","checkout_id","sort");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "checkout_discount" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));