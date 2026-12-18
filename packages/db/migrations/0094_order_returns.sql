CREATE TABLE "order_return" (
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
	"order_id" uuid NOT NULL,
	"number" text NOT NULL,
	"status" text NOT NULL,
	"requested_by" text NOT NULL,
	"return_method" text DEFAULT 'label' NOT NULL,
	"return_warehouse_id" uuid,
	"return_shipping_paid_by" text NOT NULL,
	"return_shipping_fee_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"restocking_fee_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"fees_waived" boolean DEFAULT false NOT NULL,
	"currency" text NOT NULL,
	"items_value_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"customer_comment" text,
	"staff_note" text,
	"rejection_reason" text,
	"cancellation_reason" text,
	"return_deadline_at" timestamp with time zone,
	"exchange_order_id" uuid,
	"tracking_number" text,
	"carrier" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_at" timestamp with time zone,
	"approved_by_type" text,
	"approved_by_id" uuid,
	"rejected_at" timestamp with time zone,
	"in_transit_at" timestamp with time zone,
	"arrived_at" timestamp with time zone,
	"received_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	CONSTRAINT "ret_status_enum" CHECK ("order_return"."status" IN ('requested', 'approved', 'rejected', 'in_transit', 'received', 'completed', 'cancelled')),
	CONSTRAINT "ret_requested_by_enum" CHECK ("order_return"."requested_by" IN ('customer', 'staff', 'api')),
	CONSTRAINT "ret_method_enum" CHECK ("order_return"."return_method" IN ('label', 'paperless_code', 'own_shipping', 'in_store', 'courier_pickup', 'keep_item')),
	CONSTRAINT "ret_paid_by_enum" CHECK ("order_return"."return_shipping_paid_by" IN ('customer', 'merchant')),
	CONSTRAINT "ret_warehouse_required" CHECK ("order_return"."return_method" = 'keep_item' OR "order_return"."return_warehouse_id" IS NOT NULL),
	CONSTRAINT "ret_currency_format" CHECK ("order_return"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "ret_fees" CHECK ("order_return"."return_shipping_fee_amount" >= 0 AND "order_return"."restocking_fee_amount" >= 0),
	CONSTRAINT "ret_customer_comment_length" CHECK (char_length("order_return"."customer_comment") <= 2000),
	CONSTRAINT "ret_staff_note_length" CHECK (char_length("order_return"."staff_note") <= 2000),
	CONSTRAINT "ret_rejection_reason_length" CHECK (char_length("order_return"."rejection_reason") <= 1000),
	CONSTRAINT "ret_cancellation_reason_length" CHECK (char_length("order_return"."cancellation_reason") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "order_return" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "order_return_line" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"return_id" uuid NOT NULL,
	"order_line_id" uuid NOT NULL,
	"fulfillment_line_id" uuid,
	"quantity_requested" integer NOT NULL,
	"quantity_approved" integer DEFAULT 0 NOT NULL,
	"quantity_received" integer DEFAULT 0 NOT NULL,
	"quantity_restocked" integer DEFAULT 0 NOT NULL,
	"reason_id" uuid,
	"reason_comment" text,
	"photo_asset_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"condition" text,
	"inspection_note" text,
	"restock_decision" text,
	"restock_warehouse_id" uuid,
	"resolution" text DEFAULT 'refund' NOT NULL,
	"exchange_variant_id" uuid,
	"exchange_quantity" integer,
	"exchange_order_line_id" uuid,
	"refund_line_id" uuid,
	"value_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rtl_quantities" CHECK ("order_return_line"."quantity_requested" > 0
        AND "order_return_line"."quantity_approved" BETWEEN 0 AND "order_return_line"."quantity_requested"
        AND "order_return_line"."quantity_received" BETWEEN 0 AND "order_return_line"."quantity_approved"
        AND "order_return_line"."quantity_restocked" BETWEEN 0 AND "order_return_line"."quantity_received"),
	CONSTRAINT "rtl_photos" CHECK (cardinality("order_return_line"."photo_asset_ids") <= 5),
	CONSTRAINT "rtl_reason_comment_length" CHECK (char_length("order_return_line"."reason_comment") <= 1000),
	CONSTRAINT "rtl_inspection_note_length" CHECK (char_length("order_return_line"."inspection_note") <= 1000),
	CONSTRAINT "rtl_exchange" CHECK (("order_return_line"."resolution" = 'exchange') = ("order_return_line"."exchange_variant_id" IS NOT NULL)),
	CONSTRAINT "rtl_condition_enum" CHECK ("order_return_line"."condition" IN ('unopened', 'like_new', 'used', 'damaged', 'defective', 'wrong_item', 'missing_parts', 'not_received')),
	CONSTRAINT "rtl_restock_enum" CHECK ("order_return_line"."restock_decision" IN ('restock', 'do_not_restock')),
	CONSTRAINT "rtl_resolution_enum" CHECK ("order_return_line"."resolution" IN ('refund', 'store_credit', 'exchange', 'none'))
);
--> statement-breakpoint
ALTER TABLE "order_return_line" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "return_reason" (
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
	"code" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"applies_to" text DEFAULT 'return' NOT NULL,
	"fault" text DEFAULT 'customer' NOT NULL,
	"requires_comment" boolean DEFAULT false NOT NULL,
	"requires_photo" boolean DEFAULT false NOT NULL,
	"default_restock_decision" text DEFAULT 'restock' NOT NULL,
	"is_customer_selectable" boolean DEFAULT true NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "return_reason_code_format" CHECK ("return_reason"."code" ~ '^[a-z0-9_]{2,64}$'),
	CONSTRAINT "return_reason_name_length" CHECK (char_length("return_reason"."name") BETWEEN 1 AND 100),
	CONSTRAINT "return_reason_description_length" CHECK (char_length("return_reason"."description") <= 500),
	CONSTRAINT "return_reason_applies_to_enum" CHECK ("return_reason"."applies_to" IN ('return', 'refund', 'both')),
	CONSTRAINT "return_reason_fault_enum" CHECK ("return_reason"."fault" IN ('customer', 'merchant', 'carrier', 'neutral')),
	CONSTRAINT "return_reason_restock_enum" CHECK ("return_reason"."default_restock_decision" IN ('restock', 'do_not_restock'))
);
--> statement-breakpoint
ALTER TABLE "return_reason" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "return_reason_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"return_reason_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text,
	"description" text,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "return_reason_translation_return_reason_id_locale_pk" PRIMARY KEY("return_reason_id","locale"),
	CONSTRAINT "return_reason_translation_name_length" CHECK (char_length("return_reason_translation"."name") <= 100),
	CONSTRAINT "return_reason_translation_description_length" CHECK (char_length("return_reason_translation"."description") <= 500)
);
--> statement-breakpoint
ALTER TABLE "return_reason_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order_return" ADD CONSTRAINT "order_return_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_return" ADD CONSTRAINT "order_return_order_id_sales_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."sales_order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_return" ADD CONSTRAINT "order_return_return_warehouse_id_warehouse_id_fk" FOREIGN KEY ("return_warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_return" ADD CONSTRAINT "order_return_exchange_order_id_sales_order_id_fk" FOREIGN KEY ("exchange_order_id") REFERENCES "public"."sales_order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_return_line" ADD CONSTRAINT "order_return_line_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_return_line" ADD CONSTRAINT "order_return_line_return_id_order_return_id_fk" FOREIGN KEY ("return_id") REFERENCES "public"."order_return"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_return_line" ADD CONSTRAINT "order_return_line_order_line_id_order_line_id_fk" FOREIGN KEY ("order_line_id") REFERENCES "public"."order_line"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_return_line" ADD CONSTRAINT "order_return_line_fulfillment_line_id_order_fulfillment_line_id_fk" FOREIGN KEY ("fulfillment_line_id") REFERENCES "public"."order_fulfillment_line"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_return_line" ADD CONSTRAINT "order_return_line_reason_id_return_reason_id_fk" FOREIGN KEY ("reason_id") REFERENCES "public"."return_reason"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_return_line" ADD CONSTRAINT "order_return_line_restock_warehouse_id_warehouse_id_fk" FOREIGN KEY ("restock_warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_return_line" ADD CONSTRAINT "order_return_line_exchange_variant_id_product_variant_id_fk" FOREIGN KEY ("exchange_variant_id") REFERENCES "public"."product_variant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_return_line" ADD CONSTRAINT "order_return_line_exchange_order_line_id_order_line_id_fk" FOREIGN KEY ("exchange_order_line_id") REFERENCES "public"."order_line"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_return_line" ADD CONSTRAINT "order_return_line_refund_line_id_order_refund_line_id_fk" FOREIGN KEY ("refund_line_id") REFERENCES "public"."order_refund_line"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "return_reason" ADD CONSTRAINT "return_reason_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "return_reason_translation" ADD CONSTRAINT "return_reason_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "return_reason_translation" ADD CONSTRAINT "return_reason_translation_return_reason_id_return_reason_id_fk" FOREIGN KEY ("return_reason_id") REFERENCES "public"."return_reason"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_ret_number" ON "order_return" USING btree ("environment_id","number");--> statement-breakpoint
CREATE INDEX "ix_ret_order" ON "order_return" USING btree ("environment_id","order_id");--> statement-breakpoint
CREATE INDEX "ix_ret_status" ON "order_return" USING btree ("environment_id","status","requested_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ix_ret_warehouse" ON "order_return" USING btree ("environment_id","return_warehouse_id","status");--> statement-breakpoint
CREATE INDEX "ix_rtl_return" ON "order_return_line" USING btree ("environment_id","return_id");--> statement-breakpoint
CREATE INDEX "ix_rtl_order_line" ON "order_return_line" USING btree ("environment_id","order_line_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_return_reason_code" ON "return_reason" USING btree ("environment_id","code");--> statement-breakpoint
CREATE INDEX "ix_return_reason_translation_locale" ON "return_reason_translation" USING btree ("environment_id","locale");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "order_return" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "order_return_line" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "return_reason" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "return_reason_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));