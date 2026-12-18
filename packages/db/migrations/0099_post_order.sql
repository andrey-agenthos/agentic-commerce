CREATE TABLE "order_edit" (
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
	"status" text DEFAULT 'open' NOT NULL,
	"base_order_version" integer NOT NULL,
	"operations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reevaluate_discounts" boolean DEFAULT false NOT NULL,
	"recompute_shipping" boolean DEFAULT false NOT NULL,
	"preview" jsonb,
	"reason" text,
	"notify_customer" boolean DEFAULT true NOT NULL,
	"balance_action" jsonb,
	"expires_at" timestamp with time zone DEFAULT now() + interval '2 hours' NOT NULL,
	"committed_at" timestamp with time zone,
	CONSTRAINT "order_edit_status_enum" CHECK ("order_edit"."status" IN ('open', 'committed', 'discarded', 'expired')),
	CONSTRAINT "order_edit_operations_max" CHECK (jsonb_array_length("order_edit"."operations") <= 200),
	CONSTRAINT "order_edit_reason_length" CHECK ("order_edit"."reason" IS NULL OR char_length("order_edit"."reason") <= 500)
);
--> statement-breakpoint
ALTER TABLE "order_edit" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "order_invoice" (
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
	"kind" text NOT NULL,
	"number" text,
	"status" text DEFAULT 'requested' NOT NULL,
	"provider" text NOT NULL,
	"app_id" uuid,
	"integration_connection_id" uuid,
	"refund_id" uuid,
	"corrects_invoice_id" uuid,
	"issued_on" date,
	"sale_date" date,
	"due_on" date,
	"currency" char(3) NOT NULL,
	"total_net_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"total_tax_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"total_gross_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"content_snapshot" jsonb,
	"asset_id" uuid,
	"external_url" text,
	"external_id" text,
	"error_message" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"sent_at" timestamp with time zone,
	"sent_to" "citext",
	"sent_count" integer DEFAULT 0 NOT NULL,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	CONSTRAINT "oin_kind_enum" CHECK ("order_invoice"."kind" IN ('invoice', 'credit_note', 'proforma')),
	CONSTRAINT "oin_status_enum" CHECK ("order_invoice"."status" IN ('requested', 'issued', 'failed', 'voided')),
	CONSTRAINT "oin_provider_enum" CHECK ("order_invoice"."provider" IN ('internal', 'app', 'integration', 'manual_upload', 'external_url')),
	CONSTRAINT "oin_issued_number" CHECK ("order_invoice"."status" NOT IN ('issued', 'voided') OR "order_invoice"."number" IS NOT NULL),
	CONSTRAINT "oin_text_lengths" CHECK (("order_invoice"."number" IS NULL OR char_length("order_invoice"."number") <= 64)
        AND ("order_invoice"."external_url" IS NULL OR char_length("order_invoice"."external_url") <= 2000)
        AND ("order_invoice"."external_id" IS NULL OR char_length("order_invoice"."external_id") <= 200)
        AND ("order_invoice"."error_message" IS NULL OR char_length("order_invoice"."error_message") <= 2000)
        AND ("order_invoice"."void_reason" IS NULL OR char_length("order_invoice"."void_reason") <= 500)),
	CONSTRAINT "oin_counts" CHECK ("order_invoice"."sent_count" >= 0 AND "order_invoice"."attempts" >= 0)
);
--> statement-breakpoint
ALTER TABLE "order_invoice" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "sales_order" DROP CONSTRAINT "ord_tender_non_negative";--> statement-breakpoint
ALTER TABLE "sales_order" ADD COLUMN "exchange_credit_tender_amount" numeric(19, 4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "sales_order" ADD COLUMN "draft_state" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "order_edit" ADD CONSTRAINT "order_edit_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_edit" ADD CONSTRAINT "order_edit_order_id_sales_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."sales_order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_invoice" ADD CONSTRAINT "order_invoice_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_invoice" ADD CONSTRAINT "order_invoice_order_id_sales_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."sales_order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_invoice" ADD CONSTRAINT "order_invoice_integration_connection_id_integration_connection_id_fk" FOREIGN KEY ("integration_connection_id") REFERENCES "public"."integration_connection"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_invoice" ADD CONSTRAINT "order_invoice_refund_id_order_refund_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."order_refund"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_invoice" ADD CONSTRAINT "order_invoice_corrects_invoice_id_order_invoice_id_fk" FOREIGN KEY ("corrects_invoice_id") REFERENCES "public"."order_invoice"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_invoice" ADD CONSTRAINT "order_invoice_asset_id_asset_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_oed_open" ON "order_edit" USING btree ("environment_id","order_id") WHERE "order_edit"."status" = 'open';--> statement-breakpoint
CREATE INDEX "ix_oed_order" ON "order_edit" USING btree ("environment_id","order_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_inv_number" ON "order_invoice" USING btree ("environment_id","kind","number") WHERE "order_invoice"."number" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_inv_order" ON "order_invoice" USING btree ("environment_id","order_id");--> statement-breakpoint
CREATE INDEX "ix_inv_status" ON "order_invoice" USING btree ("environment_id","status","created_at");--> statement-breakpoint
ALTER TABLE "order_refund" ADD CONSTRAINT "order_refund_edit_id_order_edit_id_fk" FOREIGN KEY ("edit_id") REFERENCES "public"."order_edit"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "ord_tender_non_negative" CHECK ("sales_order"."gift_card_tender_amount" >= 0 AND "sales_order"."store_credit_tender_amount" >= 0
        AND "sales_order"."exchange_credit_tender_amount" >= 0
        AND "sales_order"."order_discount_amount" >= 0 AND "sales_order"."line_discount_amount" >= 0);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "order_edit" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "order_invoice" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));