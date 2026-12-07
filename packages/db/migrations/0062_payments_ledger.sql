CREATE TABLE "payment_transaction" (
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
	"checkout_id" uuid,
	"order_id" uuid,
	"channel_id" uuid NOT NULL,
	"customer_id" uuid,
	"gateway_config_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"app_id" uuid,
	"channel_payment_method_id" uuid,
	"method_type" text NOT NULL,
	"name" text NOT NULL,
	"message" text,
	"psp_reference" text,
	"merchant_reference" text NOT NULL,
	"payment_reference" text,
	"payment_due_at" timestamp with time zone,
	"currency" char(3) NOT NULL,
	"flow" text NOT NULL,
	"is_test" boolean NOT NULL,
	"initiated_by" text DEFAULT 'customer' NOT NULL,
	"is_off_session" boolean DEFAULT false NOT NULL,
	"requested_amount" numeric(19, 4) NOT NULL,
	"authorized_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"authorize_pending_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"charged_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"charge_pending_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"refunded_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"refund_pending_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"canceled_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"cancel_pending_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"chargeback_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"captured_total_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"psp_fee_amount" numeric(19, 4),
	"state" text DEFAULT 'initiated' NOT NULL,
	"available_actions" text[] DEFAULT '{}'::text[] NOT NULL,
	"restricted_actions" text[],
	"method_details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"customer_payment_method_id" uuid,
	"store_payment_method" text DEFAULT 'none' NOT NULL,
	"authorization_expires_at" timestamp with time zone,
	"external_url" text,
	"risk_score" numeric(5, 2),
	"risk_level" text,
	"risk_provider" text,
	"risk_details" jsonb,
	"idempotency_key" text,
	"return_url" text,
	"customer_ip_address" "inet",
	"last_event_at" timestamp with time zone,
	"attention_required" boolean DEFAULT false NOT NULL,
	"reason" text,
	"proof_asset_id" uuid,
	CONSTRAINT "txn_target" CHECK ("payment_transaction"."checkout_id" IS NOT NULL OR "payment_transaction"."order_id" IS NOT NULL),
	CONSTRAINT "txn_name_length" CHECK (char_length("payment_transaction"."name") BETWEEN 1 AND 255),
	CONSTRAINT "txn_message_length" CHECK (char_length("payment_transaction"."message") <= 1000),
	CONSTRAINT "txn_psp_reference_length" CHECK (char_length("payment_transaction"."psp_reference") <= 512),
	CONSTRAINT "txn_merchant_reference_length" CHECK (char_length("payment_transaction"."merchant_reference") <= 128),
	CONSTRAINT "txn_payment_reference_length" CHECK (char_length("payment_transaction"."payment_reference") <= 35),
	CONSTRAINT "txn_idempotency_key_length" CHECK (char_length("payment_transaction"."idempotency_key") <= 255),
	CONSTRAINT "txn_reason_length" CHECK (char_length("payment_transaction"."reason") <= 500),
	CONSTRAINT "txn_requested_non_negative" CHECK ("payment_transaction"."requested_amount" >= 0),
	CONSTRAINT "txn_amounts_non_negative" CHECK ("payment_transaction"."authorized_amount" >= 0 AND "payment_transaction"."authorize_pending_amount" >= 0 AND "payment_transaction"."charged_amount" >= 0
        AND "payment_transaction"."charge_pending_amount" >= 0 AND "payment_transaction"."refunded_amount" >= 0 AND "payment_transaction"."refund_pending_amount" >= 0
        AND "payment_transaction"."canceled_amount" >= 0 AND "payment_transaction"."cancel_pending_amount" >= 0 AND "payment_transaction"."chargeback_amount" >= 0),
	CONSTRAINT "txn_available_actions_valid" CHECK ("payment_transaction"."available_actions" <@ ARRAY['charge','refund','cancel']::text[]),
	CONSTRAINT "txn_restricted_actions_valid" CHECK ("payment_transaction"."restricted_actions" <@ ARRAY['charge','refund','cancel']::text[]),
	CONSTRAINT "txn_risk_score_range" CHECK ("payment_transaction"."risk_score" BETWEEN 0 AND 100),
	CONSTRAINT "txn_kind_enum" CHECK ("payment_transaction"."kind" IN ('connector', 'app', 'manual')),
	CONSTRAINT "txn_flow_enum" CHECK ("payment_transaction"."flow" IN ('authorization', 'charge')),
	CONSTRAINT "txn_state_enum" CHECK ("payment_transaction"."state" IN ('initiated', 'action_required', 'pending', 'authorized', 'partially_charged', 'charged', 'partially_refunded', 'refunded', 'canceled', 'failed', 'expired', 'chargeback')),
	CONSTRAINT "txn_initiated_by_enum" CHECK ("payment_transaction"."initiated_by" IN ('customer', 'merchant', 'system')),
	CONSTRAINT "txn_store_method_enum" CHECK ("payment_transaction"."store_payment_method" IN ('none', 'on_session', 'off_session')),
	CONSTRAINT "txn_risk_level_enum" CHECK ("payment_transaction"."risk_level" IN ('normal', 'elevated', 'highest', 'unknown'))
);
--> statement-breakpoint
ALTER TABLE "payment_transaction" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payment_transaction_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"type" text NOT NULL,
	"amount" numeric(19, 4),
	"currency" char(3) NOT NULL,
	"psp_reference" text,
	"psp_event_id" text,
	"related_event_id" uuid,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text NOT NULL,
	"created_by_type" text NOT NULL,
	"created_by_id" uuid,
	"message" text,
	"failure_code" text,
	"failure_detail" text,
	"action" jsonb,
	"external_url" text,
	"granted_refund_id" uuid,
	"dispute_id" uuid,
	"fee_amount" numeric(19, 4),
	"risk" jsonb,
	"info_code" text,
	"integration_log_id" uuid,
	"is_amount_anomaly" boolean DEFAULT false NOT NULL,
	CONSTRAINT "txv_amount_non_negative" CHECK ("payment_transaction_event"."amount" >= 0),
	CONSTRAINT "txv_amount_required" CHECK ("payment_transaction_event"."type" = 'info' OR "payment_transaction_event"."amount" IS NOT NULL),
	CONSTRAINT "txv_psp_reference_length" CHECK (char_length("payment_transaction_event"."psp_reference") <= 512),
	CONSTRAINT "txv_psp_event_id_length" CHECK (char_length("payment_transaction_event"."psp_event_id") <= 255),
	CONSTRAINT "txv_message_length" CHECK (char_length("payment_transaction_event"."message") <= 1000),
	CONSTRAINT "txv_failure_detail_length" CHECK (char_length("payment_transaction_event"."failure_detail") <= 255),
	CONSTRAINT "txv_info_code_length" CHECK (char_length("payment_transaction_event"."info_code") <= 64),
	CONSTRAINT "txv_type_enum" CHECK ("payment_transaction_event"."type" IN ('authorization_request', 'authorization_action_required', 'authorization_success', 'authorization_failure', 'authorization_adjustment', 'authorization_expired', 'charge_request', 'charge_action_required', 'charge_success', 'charge_failure', 'charge_back', 'charge_back_reversal', 'refund_request', 'refund_success', 'refund_failure', 'refund_reverse', 'cancel_request', 'cancel_success', 'cancel_failure', 'info')),
	CONSTRAINT "txv_source_enum" CHECK ("payment_transaction_event"."source" IN ('storefront_session', 'psp_webhook', 'app_report', 'staff', 'system', 'poll', 'import')),
	CONSTRAINT "txv_failure_code_enum" CHECK ("payment_transaction_event"."failure_code" IN ('declined', 'insufficient_funds', 'expired_instrument', 'invalid_instrument', 'authentication_required', 'authentication_failed', 'fraud_suspected', 'risk_blocked', 'limit_exceeded', 'canceled_by_customer', 'timeout', 'extension_failed', 'invalid_request', 'not_supported', 'already_captured', 'already_refunded', 'amount_too_large', 'authorization_expired', 'processing_error', 'provider_unavailable', 'other'))
);
--> statement-breakpoint
ALTER TABLE "payment_transaction_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_transaction" ADD CONSTRAINT "payment_transaction_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transaction" ADD CONSTRAINT "payment_transaction_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transaction" ADD CONSTRAINT "payment_transaction_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transaction" ADD CONSTRAINT "payment_transaction_gateway_config_id_payment_gateway_config_id_fk" FOREIGN KEY ("gateway_config_id") REFERENCES "public"."payment_gateway_config"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transaction" ADD CONSTRAINT "payment_transaction_channel_payment_method_id_channel_payment_method_id_fk" FOREIGN KEY ("channel_payment_method_id") REFERENCES "public"."channel_payment_method"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transaction" ADD CONSTRAINT "payment_transaction_proof_asset_id_asset_id_fk" FOREIGN KEY ("proof_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transaction_event" ADD CONSTRAINT "payment_transaction_event_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transaction_event" ADD CONSTRAINT "payment_transaction_event_transaction_id_payment_transaction_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."payment_transaction"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_txn_checkout" ON "payment_transaction" USING btree ("environment_id","checkout_id");--> statement-breakpoint
CREATE INDEX "ix_txn_order" ON "payment_transaction" USING btree ("environment_id","order_id");--> statement-breakpoint
CREATE INDEX "ix_txn_gateway" ON "payment_transaction" USING btree ("environment_id","gateway_config_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_txn_psp_ref" ON "payment_transaction" USING btree ("environment_id","gateway_config_id","psp_reference") WHERE "payment_transaction"."psp_reference" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_txn_idem" ON "payment_transaction" USING btree ("environment_id","idempotency_key") WHERE "payment_transaction"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_txn_state" ON "payment_transaction" USING btree ("environment_id","state","created_at");--> statement-breakpoint
CREATE INDEX "ix_txn_auth_expiry" ON "payment_transaction" USING btree ("environment_id","authorization_expires_at") WHERE "payment_transaction"."authorized_amount" > 0;--> statement-breakpoint
CREATE INDEX "ix_txn_attention" ON "payment_transaction" USING btree ("environment_id") WHERE "payment_transaction"."attention_required";--> statement-breakpoint
CREATE INDEX "ix_txn_payment_ref" ON "payment_transaction" USING btree ("environment_id","payment_reference");--> statement-breakpoint
CREATE INDEX "ix_txv_txn" ON "payment_transaction_event" USING btree ("environment_id","transaction_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_txv_psp_event" ON "payment_transaction_event" USING btree ("environment_id","transaction_id","psp_event_id") WHERE "payment_transaction_event"."psp_event_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_txv_report_dedupe" ON "payment_transaction_event" USING btree ("environment_id","transaction_id","type","psp_reference","amount") WHERE "payment_transaction_event"."psp_reference" IS NOT NULL AND "payment_transaction_event"."source" IN ('app_report','psp_webhook','poll') AND "payment_transaction_event"."type" <> 'info';--> statement-breakpoint
CREATE INDEX "ix_txv_refund" ON "payment_transaction_event" USING btree ("environment_id","granted_refund_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payment_transaction" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payment_transaction_event" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));