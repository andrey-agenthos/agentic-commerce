CREATE TABLE "shipment_label" (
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
	"fulfillment_id" uuid,
	"order_id" uuid NOT NULL,
	"return_id" uuid,
	"is_return" boolean DEFAULT false NOT NULL,
	"carrier_account_id" uuid NOT NULL,
	"carrier" text NOT NULL,
	"service_code" text NOT NULL,
	"service_name" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"tracking_number" text,
	"tracking_url" text,
	"parcels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"label_asset_id" uuid,
	"label_format" text NOT NULL,
	"label_size" text NOT NULL,
	"additional_document_asset_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"return_code" text,
	"pickup_point_provider" text,
	"pickup_point_external_id" text,
	"sender_address" jsonb NOT NULL,
	"recipient_address" jsonb NOT NULL,
	"recipient_email" "citext",
	"recipient_phone" text,
	"declared_value_amount" numeric(19, 4),
	"insurance_amount" numeric(19, 4),
	"cod_amount" numeric(19, 4),
	"cost_amount" numeric(19, 4),
	"cost_currency" char(3),
	"cost_breakdown" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"rate_reference" text,
	"external_shipment_id" text,
	"idempotency_key" text NOT NULL,
	"purchased_at" timestamp with time zone,
	"voided_at" timestamp with time zone,
	"void_refund_status" text DEFAULT 'not_applicable' NOT NULL,
	"error_code" text,
	"error_message" text,
	"tracking_status" text,
	"tracking_status_at" timestamp with time zone,
	"estimated_delivery_on" date,
	"delivered_at" timestamp with time zone,
	"tracking_stopped_at" timestamp with time zone,
	"next_poll_at" timestamp with time zone,
	CONSTRAINT "lbl_status_enum" CHECK ("shipment_label"."status" IN ('pending', 'purchased', 'failed', 'void_requested', 'voided', 'void_failed')),
	CONSTRAINT "lbl_label_format_enum" CHECK ("shipment_label"."label_format" IN ('pdf', 'zpl', 'png')),
	CONSTRAINT "lbl_label_size_enum" CHECK ("shipment_label"."label_size" IN ('a4', 'a6', '4x6')),
	CONSTRAINT "lbl_void_refund_enum" CHECK ("shipment_label"."void_refund_status" IN ('not_applicable', 'pending', 'refunded', 'rejected')),
	CONSTRAINT "lbl_tracking_status_enum" CHECK ("shipment_label"."tracking_status" IS NULL OR "shipment_label"."tracking_status" IN ('label_created', 'in_transit', 'out_for_delivery', 'available_for_pickup', 'delivered', 'exception', 'returned', 'cancelled')),
	CONSTRAINT "lbl_return_binding" CHECK (("shipment_label"."is_return" = ("shipment_label"."return_id" IS NOT NULL)) AND ("shipment_label"."is_return" OR "shipment_label"."fulfillment_id" IS NOT NULL)),
	CONSTRAINT "lbl_tracking_number_length" CHECK (char_length("shipment_label"."tracking_number") <= 100),
	CONSTRAINT "lbl_tracking_url_length" CHECK (char_length("shipment_label"."tracking_url") <= 2000),
	CONSTRAINT "lbl_return_code_length" CHECK (char_length("shipment_label"."return_code") <= 64),
	CONSTRAINT "lbl_external_id_length" CHECK (char_length("shipment_label"."external_shipment_id") <= 200),
	CONSTRAINT "lbl_idempotency_key_length" CHECK (char_length("shipment_label"."idempotency_key") BETWEEN 1 AND 255),
	CONSTRAINT "lbl_error_message_length" CHECK (char_length("shipment_label"."error_message") <= 2000),
	CONSTRAINT "lbl_parcels_count" CHECK (jsonb_array_length("shipment_label"."parcels") BETWEEN 1 AND 50),
	CONSTRAINT "lbl_amounts_nonnegative" CHECK (coalesce("shipment_label"."declared_value_amount", 0) >= 0 AND coalesce("shipment_label"."insurance_amount", 0) >= 0
        AND coalesce("shipment_label"."cod_amount", 0) >= 0 AND coalesce("shipment_label"."cost_amount", 0) >= 0)
);
--> statement-breakpoint
ALTER TABLE "shipment_label" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "shipment_label" ADD CONSTRAINT "shipment_label_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_label" ADD CONSTRAINT "shipment_label_fulfillment_id_order_fulfillment_id_fk" FOREIGN KEY ("fulfillment_id") REFERENCES "public"."order_fulfillment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_label" ADD CONSTRAINT "shipment_label_order_id_sales_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."sales_order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_label" ADD CONSTRAINT "shipment_label_carrier_account_id_carrier_account_id_fk" FOREIGN KEY ("carrier_account_id") REFERENCES "public"."carrier_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_label" ADD CONSTRAINT "shipment_label_label_asset_id_asset_id_fk" FOREIGN KEY ("label_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_lbl_idempotency" ON "shipment_label" USING btree ("environment_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_lbl_external" ON "shipment_label" USING btree ("environment_id","carrier_account_id","external_shipment_id") WHERE "shipment_label"."external_shipment_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_lbl_tracking" ON "shipment_label" USING btree ("environment_id","carrier","tracking_number") WHERE "shipment_label"."tracking_number" IS NOT NULL AND "shipment_label"."status" IN ('purchased', 'void_requested', 'void_failed');--> statement-breakpoint
CREATE INDEX "ix_lbl_fulfillment" ON "shipment_label" USING btree ("environment_id","fulfillment_id");--> statement-breakpoint
CREATE INDEX "ix_lbl_order" ON "shipment_label" USING btree ("environment_id","order_id");--> statement-breakpoint
CREATE INDEX "ix_lbl_return" ON "shipment_label" USING btree ("environment_id","return_id") WHERE "shipment_label"."return_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_lbl_poll" ON "shipment_label" USING btree ("next_poll_at") WHERE "shipment_label"."tracking_stopped_at" IS NULL AND "shipment_label"."status" = 'purchased';--> statement-breakpoint
CREATE INDEX "ix_lbl_status" ON "shipment_label" USING btree ("environment_id","status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ix_lbl_carrier_account" ON "shipment_label" USING btree ("environment_id","carrier_account_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipment_label" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));