CREATE TABLE "payment_webhook_receipt" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"gateway_config_id" uuid NOT NULL,
	"psp_event_id" text NOT NULL,
	"psp_event_type" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"signature_valid" boolean NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"error" text,
	"payload_enc" text,
	"related_transaction_id" uuid,
	"processed_at" timestamp with time zone,
	CONSTRAINT "pwr_psp_event_id_length" CHECK (char_length("payment_webhook_receipt"."psp_event_id") BETWEEN 1 AND 255),
	CONSTRAINT "pwr_psp_event_type_length" CHECK (char_length("payment_webhook_receipt"."psp_event_type") <= 128),
	CONSTRAINT "pwr_error_length" CHECK (char_length("payment_webhook_receipt"."error") <= 1000),
	CONSTRAINT "pwr_status_enum" CHECK ("payment_webhook_receipt"."status" IN ('received', 'processed', 'ignored', 'deferred', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "payment_webhook_receipt" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_transaction_event" DROP CONSTRAINT "txv_source_enum";--> statement-breakpoint
DROP INDEX "ux_txv_report_dedupe";--> statement-breakpoint
ALTER TABLE "payment_webhook_receipt" ADD CONSTRAINT "payment_webhook_receipt_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_webhook_receipt" ADD CONSTRAINT "payment_webhook_receipt_gateway_config_id_payment_gateway_config_id_fk" FOREIGN KEY ("gateway_config_id") REFERENCES "public"."payment_gateway_config"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_webhook_receipt" ADD CONSTRAINT "payment_webhook_receipt_related_transaction_id_payment_transaction_id_fk" FOREIGN KEY ("related_transaction_id") REFERENCES "public"."payment_transaction"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_webhook_receipt" ON "payment_webhook_receipt" USING btree ("environment_id","gateway_config_id","psp_event_id");--> statement-breakpoint
CREATE INDEX "ix_webhook_receipt_pending" ON "payment_webhook_receipt" USING btree ("status","next_attempt_at") WHERE "payment_webhook_receipt"."status" IN ('received','deferred','failed');--> statement-breakpoint
CREATE INDEX "ix_webhook_receipt_gateway" ON "payment_webhook_receipt" USING btree ("environment_id","gateway_config_id","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_txv_report_dedupe" ON "payment_transaction_event" USING btree ("environment_id","transaction_id","type","psp_reference","amount") WHERE "payment_transaction_event"."psp_reference" IS NOT NULL AND "payment_transaction_event"."source" IN ('app_report','psp_webhook','poll','psp_response') AND "payment_transaction_event"."type" <> 'info';--> statement-breakpoint
ALTER TABLE "payment_transaction_event" ADD CONSTRAINT "txv_source_enum" CHECK ("payment_transaction_event"."source" IN ('storefront_session', 'psp_webhook', 'app_report', 'staff', 'system', 'poll', 'import', 'psp_response'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payment_webhook_receipt" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));