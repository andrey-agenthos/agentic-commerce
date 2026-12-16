CREATE TABLE "order_fulfillment" (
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
	"sequence" integer NOT NULL,
	"status" text NOT NULL,
	"warehouse_id" uuid,
	"delivery_type" text NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"carrier" text,
	"tracking_number" text,
	"tracking_url" text,
	"shipping_method_name" text,
	"pickup_code" text,
	"picked_up_by_name" text,
	"notify_customer" boolean DEFAULT true NOT NULL,
	"stock_exceeded" boolean DEFAULT false NOT NULL,
	"total_weight_grams" numeric(12, 3),
	"packing_slip_asset_id" uuid,
	"approved_at" timestamp with time zone,
	"approved_by_type" text,
	"approved_by_id" uuid,
	"fulfilled_at" timestamp with time zone,
	"shipped_at" timestamp with time zone,
	"ready_for_pickup_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"restocked_warehouse_id" uuid,
	"external_reference" text,
	CONSTRAINT "ful_status_enum" CHECK ("order_fulfillment"."status" IN ('waiting_for_approval', 'pending', 'fulfilled', 'shipped', 'ready_for_pickup', 'delivered', 'cancelled')),
	CONSTRAINT "ful_delivery_type_enum" CHECK ("order_fulfillment"."delivery_type" IN ('shipping', 'collection_point', 'pickup_point', 'local_delivery', 'digital', 'none')),
	CONSTRAINT "ful_source_enum" CHECK ("order_fulfillment"."source" IN ('manual', 'auto_digital', 'auto_gift_card', 'auto_service', 'wms', 'api', 'import')),
	CONSTRAINT "ful_sequence_positive" CHECK ("order_fulfillment"."sequence" >= 1),
	CONSTRAINT "ful_carrier_length" CHECK (char_length("order_fulfillment"."carrier") <= 40),
	CONSTRAINT "ful_tracking_number_length" CHECK (char_length("order_fulfillment"."tracking_number") <= 100),
	CONSTRAINT "ful_tracking_url_length" CHECK (char_length("order_fulfillment"."tracking_url") <= 2000),
	CONSTRAINT "ful_pickup_code_format" CHECK ("order_fulfillment"."pickup_code" ~ '^[0-9]{6}$'),
	CONSTRAINT "ful_picked_up_by_length" CHECK (char_length("order_fulfillment"."picked_up_by_name") <= 200),
	CONSTRAINT "ful_cancel_reason_length" CHECK (char_length("order_fulfillment"."cancel_reason") <= 500)
);
--> statement-breakpoint
ALTER TABLE "order_fulfillment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "order_fulfillment_line" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"fulfillment_id" uuid NOT NULL,
	"order_line_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"quantity_returned" integer DEFAULT 0 NOT NULL,
	"stock_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fln_quantity_positive" CHECK ("order_fulfillment_line"."quantity" > 0),
	CONSTRAINT "fln_quantity_returned" CHECK ("order_fulfillment_line"."quantity_returned" BETWEEN 0 AND "order_fulfillment_line"."quantity")
);
--> statement-breakpoint
ALTER TABLE "order_fulfillment_line" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order_fulfillment" ADD CONSTRAINT "order_fulfillment_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_fulfillment" ADD CONSTRAINT "order_fulfillment_order_id_sales_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."sales_order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_fulfillment" ADD CONSTRAINT "order_fulfillment_warehouse_id_warehouse_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_fulfillment" ADD CONSTRAINT "order_fulfillment_packing_slip_asset_id_asset_id_fk" FOREIGN KEY ("packing_slip_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_fulfillment" ADD CONSTRAINT "order_fulfillment_restocked_warehouse_id_warehouse_id_fk" FOREIGN KEY ("restocked_warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_fulfillment_line" ADD CONSTRAINT "order_fulfillment_line_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_fulfillment_line" ADD CONSTRAINT "order_fulfillment_line_fulfillment_id_order_fulfillment_id_fk" FOREIGN KEY ("fulfillment_id") REFERENCES "public"."order_fulfillment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_fulfillment_line" ADD CONSTRAINT "order_fulfillment_line_order_line_id_order_line_id_fk" FOREIGN KEY ("order_line_id") REFERENCES "public"."order_line"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_ful_number" ON "order_fulfillment" USING btree ("environment_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_ful_sequence" ON "order_fulfillment" USING btree ("order_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_ful_extref" ON "order_fulfillment" USING btree ("environment_id","external_reference") WHERE "order_fulfillment"."external_reference" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_ful_order" ON "order_fulfillment" USING btree ("environment_id","order_id","sequence");--> statement-breakpoint
CREATE INDEX "ix_ful_status" ON "order_fulfillment" USING btree ("environment_id","status","created_at");--> statement-breakpoint
CREATE INDEX "ix_ful_warehouse" ON "order_fulfillment" USING btree ("environment_id","warehouse_id","status");--> statement-breakpoint
CREATE INDEX "ix_ful_tracking" ON "order_fulfillment" USING btree ("environment_id","tracking_number");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_fln_line" ON "order_fulfillment_line" USING btree ("fulfillment_id","order_line_id");--> statement-breakpoint
CREATE INDEX "ix_fln_order_line" ON "order_fulfillment_line" USING btree ("environment_id","order_line_id");--> statement-breakpoint
ALTER TABLE "order_event" ADD CONSTRAINT "order_event_fulfillment_id_order_fulfillment_id_fk" FOREIGN KEY ("fulfillment_id") REFERENCES "public"."order_fulfillment"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "order_fulfillment" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "order_fulfillment_line" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));