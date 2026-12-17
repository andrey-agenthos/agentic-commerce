CREATE TABLE "shipment_tracking_event" (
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
	"shipment_label_id" uuid,
	"fulfillment_id" uuid,
	"return_id" uuid,
	"order_id" uuid NOT NULL,
	"carrier" text NOT NULL,
	"tracking_number" text NOT NULL,
	"status" text NOT NULL,
	"exception_reason" text,
	"raw_status_code" text,
	"raw_status_text" text,
	"description" text,
	"location" jsonb,
	"occurred_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text NOT NULL,
	"dedupe_hash" text NOT NULL,
	"is_latest" boolean DEFAULT false NOT NULL,
	CONSTRAINT "ste_status_enum" CHECK ("shipment_tracking_event"."status" IN ('label_created', 'in_transit', 'out_for_delivery', 'available_for_pickup', 'delivered', 'exception', 'returned', 'cancelled')),
	CONSTRAINT "ste_source_enum" CHECK ("shipment_tracking_event"."source" IN ('webhook', 'poll', 'manual', 'app')),
	CONSTRAINT "ste_exception_reason" CHECK (("shipment_tracking_event"."exception_reason" IS NULL OR ("shipment_tracking_event"."status" = 'exception' AND "shipment_tracking_event"."exception_reason" IN ('address_issue', 'recipient_unavailable', 'refused', 'damaged', 'lost', 'customs_hold', 'weather_delay', 'pickup_expired', 'other')))),
	CONSTRAINT "ste_tracking_number_length" CHECK (char_length("shipment_tracking_event"."tracking_number") BETWEEN 1 AND 100),
	CONSTRAINT "ste_raw_code_length" CHECK (char_length("shipment_tracking_event"."raw_status_code") <= 100),
	CONSTRAINT "ste_raw_text_length" CHECK (char_length("shipment_tracking_event"."raw_status_text") <= 500),
	CONSTRAINT "ste_description_length" CHECK (char_length("shipment_tracking_event"."description") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "shipment_tracking_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "shipment_tracking_event" ADD CONSTRAINT "shipment_tracking_event_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_tracking_event" ADD CONSTRAINT "shipment_tracking_event_shipment_label_id_shipment_label_id_fk" FOREIGN KEY ("shipment_label_id") REFERENCES "public"."shipment_label"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_tracking_event" ADD CONSTRAINT "shipment_tracking_event_fulfillment_id_order_fulfillment_id_fk" FOREIGN KEY ("fulfillment_id") REFERENCES "public"."order_fulfillment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_tracking_event" ADD CONSTRAINT "shipment_tracking_event_order_id_sales_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."sales_order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_ste_dedupe" ON "shipment_tracking_event" USING btree ("environment_id","dedupe_hash");--> statement-breakpoint
CREATE INDEX "ix_ste_label" ON "shipment_tracking_event" USING btree ("environment_id","shipment_label_id","occurred_at");--> statement-breakpoint
CREATE INDEX "ix_ste_fulfillment" ON "shipment_tracking_event" USING btree ("environment_id","fulfillment_id","occurred_at");--> statement-breakpoint
CREATE INDEX "ix_ste_number" ON "shipment_tracking_event" USING btree ("environment_id","carrier","tracking_number");--> statement-breakpoint
CREATE INDEX "ix_ste_exceptions" ON "shipment_tracking_event" USING btree ("environment_id","status","occurred_at" DESC NULLS LAST) WHERE "shipment_tracking_event"."status" = 'exception';--> statement-breakpoint
CREATE INDEX "ix_ste_order" ON "shipment_tracking_event" USING btree ("environment_id","order_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipment_tracking_event" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));