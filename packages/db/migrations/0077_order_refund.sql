CREATE TABLE "order_refund" (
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
	"status" text DEFAULT 'granted' NOT NULL,
	"method" text NOT NULL,
	"currency" char(3) NOT NULL,
	"lines_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"shipping_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"fees_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"adjustment_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"amount" numeric(19, 4) NOT NULL,
	"amount_net" numeric(19, 4) NOT NULL,
	"tax_amount" numeric(19, 4) NOT NULL,
	"store_credit_bonus_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"is_settlement" boolean DEFAULT false NOT NULL,
	"reason" text,
	"reason_code" text DEFAULT 'other' NOT NULL,
	"reason_id" uuid,
	"reason_customer_visible" boolean DEFAULT false NOT NULL,
	"return_id" uuid,
	"edit_id" uuid,
	"transaction_id" uuid,
	"transaction_allocations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"gift_card_id" uuid,
	"store_credit_transaction_id" uuid,
	"manual_reference" text,
	"credit_note_id" uuid,
	"notify_customer" boolean DEFAULT true NOT NULL,
	"requested_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"failure_reason" text,
	"idempotency_key" text,
	CONSTRAINT "rfd_status_enum" CHECK ("order_refund"."status" IN ('granted', 'pending', 'succeeded', 'failed', 'cancelled')),
	CONSTRAINT "rfd_method_enum" CHECK ("order_refund"."method" IN ('original_payment', 'store_credit', 'gift_card', 'manual')),
	CONSTRAINT "rfd_reason_code_enum" CHECK ("order_refund"."reason_code" IN ('return', 'cancellation', 'order_edit', 'goodwill', 'shipping_delay', 'damaged', 'price_adjustment', 'duplicate_charge', 'fraud', 'other')),
	CONSTRAINT "rfd_amount_positive" CHECK ("order_refund"."amount" > 0),
	CONSTRAINT "rfd_fees_nonpositive" CHECK ("order_refund"."fees_amount" <= 0),
	CONSTRAINT "rfd_shipping_nonnegative" CHECK ("order_refund"."shipping_amount" >= 0),
	CONSTRAINT "rfd_amount_parts" CHECK ("order_refund"."amount" = "order_refund"."lines_amount" + "order_refund"."shipping_amount" + "order_refund"."fees_amount" + "order_refund"."adjustment_amount"),
	CONSTRAINT "rfd_reason_length" CHECK (char_length("order_refund"."reason") <= 1000),
	CONSTRAINT "rfd_manual_reference_length" CHECK (char_length("order_refund"."manual_reference") <= 200),
	CONSTRAINT "rfd_failure_reason_length" CHECK (char_length("order_refund"."failure_reason") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "order_refund" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "order_refund_line" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"refund_id" uuid NOT NULL,
	"order_line_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"amount" numeric(19, 4) NOT NULL,
	"amount_net" numeric(19, 4) NOT NULL,
	"tax_amount" numeric(19, 4) NOT NULL,
	"is_amount_overridden" boolean DEFAULT false NOT NULL,
	"is_cancellation" boolean DEFAULT false NOT NULL,
	"reason" text,
	"return_line_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rfl_quantity_nonnegative" CHECK ("order_refund_line"."quantity" >= 0),
	CONSTRAINT "rfl_amount_nonnegative" CHECK ("order_refund_line"."amount" >= 0),
	CONSTRAINT "rfl_reason_length" CHECK (char_length("order_refund_line"."reason") <= 500)
);
--> statement-breakpoint
ALTER TABLE "order_refund_line" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order_refund" ADD CONSTRAINT "order_refund_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_refund" ADD CONSTRAINT "order_refund_order_id_sales_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."sales_order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_refund" ADD CONSTRAINT "order_refund_transaction_id_payment_transaction_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."payment_transaction"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_refund_line" ADD CONSTRAINT "order_refund_line_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_refund_line" ADD CONSTRAINT "order_refund_line_refund_id_order_refund_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."order_refund"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_refund_line" ADD CONSTRAINT "order_refund_line_order_line_id_order_line_id_fk" FOREIGN KEY ("order_line_id") REFERENCES "public"."order_line"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_rfd_idempotency" ON "order_refund" USING btree ("environment_id","idempotency_key") WHERE "order_refund"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_rfd_order" ON "order_refund" USING btree ("environment_id","order_id","created_at");--> statement-breakpoint
CREATE INDEX "ix_rfd_status" ON "order_refund" USING btree ("environment_id","status");--> statement-breakpoint
CREATE INDEX "ix_rfd_transaction" ON "order_refund" USING btree ("environment_id","transaction_id");--> statement-breakpoint
CREATE INDEX "ix_rfd_return" ON "order_refund" USING btree ("environment_id","return_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_rfl_line" ON "order_refund_line" USING btree ("refund_id","order_line_id");--> statement-breakpoint
CREATE INDEX "ix_rfl_order_line" ON "order_refund_line" USING btree ("environment_id","order_line_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "order_refund" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "order_refund_line" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));