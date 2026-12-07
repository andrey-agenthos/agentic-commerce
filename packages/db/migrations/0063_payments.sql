CREATE TABLE "channel_payment_method" (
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
	"channel_id" uuid NOT NULL,
	"gateway_config_id" uuid NOT NULL,
	"method_type" text NOT NULL,
	"display_name" text NOT NULL,
	"description" text,
	"instructions" jsonb,
	"icon_asset_id" uuid,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"countries" char(2)[] DEFAULT '{}'::char(2)[] NOT NULL,
	"excluded_countries" char(2)[] DEFAULT '{}'::char(2)[] NOT NULL,
	"min_amount" numeric(19, 4),
	"max_amount" numeric(19, 4),
	"customer_group_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"excluded_customer_group_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"allow_guest" boolean DEFAULT true NOT NULL,
	"requires_shipping_country_match" boolean DEFAULT false NOT NULL,
	"delivery_kinds" text[] DEFAULT '{}'::text[] NOT NULL,
	"requires_billing_address" boolean DEFAULT false NOT NULL,
	"allows_unpaid_completion" boolean DEFAULT false NOT NULL,
	"flow_override" text,
	"express_enabled" boolean DEFAULT false NOT NULL,
	"save_method_mode" text DEFAULT 'off' NOT NULL,
	"max_attempts_per_checkout" smallint DEFAULT 5 NOT NULL,
	CONSTRAINT "cpy_display_name_length" CHECK (char_length("channel_payment_method"."display_name") BETWEEN 1 AND 100),
	CONSTRAINT "cpy_description_length" CHECK (char_length("channel_payment_method"."description") <= 500),
	CONSTRAINT "cpy_min_amount_non_negative" CHECK ("channel_payment_method"."min_amount" >= 0),
	CONSTRAINT "cpy_max_above_min" CHECK ("channel_payment_method"."max_amount" IS NULL OR "channel_payment_method"."max_amount" > coalesce("channel_payment_method"."min_amount", 0)),
	CONSTRAINT "cpy_max_attempts_range" CHECK ("channel_payment_method"."max_attempts_per_checkout" BETWEEN 1 AND 20),
	CONSTRAINT "cpy_delivery_kinds_valid" CHECK ("channel_payment_method"."delivery_kinds" <@ ARRAY['shipping','click_and_collect','pickup_point']::text[]),
	CONSTRAINT "cpy_flow_enum" CHECK ("channel_payment_method"."flow_override" IN ('authorization', 'charge')),
	CONSTRAINT "cpy_save_method_mode_enum" CHECK ("channel_payment_method"."save_method_mode" IN ('off', 'optional', 'always_for_customers'))
);
--> statement-breakpoint
ALTER TABLE "channel_payment_method" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "channel_payment_method_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"channel_payment_method_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"display_name" text,
	"description" text,
	"instructions" jsonb,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_payment_method_translation_channel_payment_method_id_locale_pk" PRIMARY KEY("channel_payment_method_id","locale"),
	CONSTRAINT "cpyt_display_name_length" CHECK (char_length("channel_payment_method_translation"."display_name") <= 100),
	CONSTRAINT "cpyt_description_length" CHECK (char_length("channel_payment_method_translation"."description") <= 500),
	CONSTRAINT "cpyt_translated_by_enum" CHECK ("channel_payment_method_translation"."translated_by" IN ('human', 'machine')),
	CONSTRAINT "cpyt_status_enum" CHECK ("channel_payment_method_translation"."status" IN ('draft', 'published'))
);
--> statement-breakpoint
ALTER TABLE "channel_payment_method_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "channel_payment_settings" (
	"channel_id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"default_flow" text DEFAULT 'charge' NOT NULL,
	"capture_trigger" text DEFAULT 'on_order_created' NOT NULL,
	"capture_delay_minutes" integer DEFAULT 0 NOT NULL,
	"partial_capture_on_partial_fulfillment" boolean DEFAULT true NOT NULL,
	"capture_shipping_with" text DEFAULT 'first_fulfillment' NOT NULL,
	"authorization_expiry_warning_hours" integer DEFAULT 24 NOT NULL,
	"auto_capture_before_expiry" boolean DEFAULT false NOT NULL,
	"release_funds_for_unfinished_checkouts" boolean DEFAULT true NOT NULL,
	"checkout_ttl_before_releasing_funds_hours" integer DEFAULT 6 NOT NULL,
	"release_funds_cutoff_at" timestamp with time zone,
	"void_on_order_cancel" boolean DEFAULT true NOT NULL,
	"refund_on_order_cancel" text DEFAULT 'manual' NOT NULL,
	"auto_refund_overcharge" boolean DEFAULT false NOT NULL,
	"allow_mark_as_paid" boolean DEFAULT true NOT NULL,
	"require_proof_for_mark_as_paid" boolean DEFAULT false NOT NULL,
	"max_payment_attempts_per_checkout" smallint DEFAULT 10 NOT NULL,
	"fraud_check" text DEFAULT 'off' NOT NULL,
	"fraud_connection_id" uuid,
	"risk_hold_threshold" numeric(5, 2),
	"risk_block_threshold" numeric(5, 2),
	"dispute_alert_days" smallint[] DEFAULT '{7,3,1}'::smallint[] NOT NULL,
	"allow_test_gateways_in_production" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_type" text,
	"updated_by_id" uuid,
	CONSTRAINT "cps_default_flow_enum" CHECK ("channel_payment_settings"."default_flow" IN ('authorization', 'charge')),
	CONSTRAINT "cps_capture_trigger_enum" CHECK ("channel_payment_settings"."capture_trigger" IN ('manual', 'on_order_created', 'on_fulfillment', 'on_full_fulfillment')),
	CONSTRAINT "cps_capture_shipping_enum" CHECK ("channel_payment_settings"."capture_shipping_with" IN ('first_fulfillment', 'last_fulfillment')),
	CONSTRAINT "cps_refund_on_cancel_enum" CHECK ("channel_payment_settings"."refund_on_order_cancel" IN ('manual', 'automatic')),
	CONSTRAINT "cps_fraud_check_enum" CHECK ("channel_payment_settings"."fraud_check" IN ('off', 'before_authorization', 'after_authorization')),
	CONSTRAINT "cps_capture_delay_range" CHECK ("channel_payment_settings"."capture_delay_minutes" BETWEEN 0 AND 10080),
	CONSTRAINT "cps_expiry_warning_range" CHECK ("channel_payment_settings"."authorization_expiry_warning_hours" BETWEEN 1 AND 168),
	CONSTRAINT "cps_checkout_ttl_range" CHECK ("channel_payment_settings"."checkout_ttl_before_releasing_funds_hours" BETWEEN 1 AND 720),
	CONSTRAINT "cps_max_attempts_range" CHECK ("channel_payment_settings"."max_payment_attempts_per_checkout" BETWEEN 1 AND 50),
	CONSTRAINT "cps_thresholds" CHECK ("channel_payment_settings"."risk_hold_threshold" BETWEEN 0 AND 100 AND "channel_payment_settings"."risk_block_threshold" BETWEEN 0 AND 100
        AND ("channel_payment_settings"."risk_hold_threshold" IS NULL OR "channel_payment_settings"."risk_block_threshold" IS NULL OR "channel_payment_settings"."risk_block_threshold" > "channel_payment_settings"."risk_hold_threshold")),
	CONSTRAINT "cps_dispute_alert_days_valid" CHECK ("channel_payment_settings"."dispute_alert_days" <@ ARRAY[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30]::smallint[])
);
--> statement-breakpoint
ALTER TABLE "channel_payment_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payment_gateway_config" (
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
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"provider_key" text NOT NULL,
	"integration_connection_id" uuid,
	"app_id" uuid,
	"app_gateway_id" text,
	"mode" text DEFAULT 'test' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"status_reason" text,
	"supported_method_types" text[] DEFAULT '{}'::text[] NOT NULL,
	"supported_currencies" char(3)[] DEFAULT '{}'::char(3)[] NOT NULL,
	"capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"flow_override" text,
	"capture_trigger_override" text,
	"authorization_validity_hours" integer,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"webhook_endpoint_token" text,
	"webhook_signing_secret_ref" text,
	"manual_settings" jsonb,
	"health_status" text DEFAULT 'unknown' NOT NULL,
	"last_health_check_at" timestamp with time zone,
	"last_error" jsonb,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "pgc_name_length" CHECK (char_length("payment_gateway_config"."name") BETWEEN 1 AND 100),
	CONSTRAINT "pgc_provider_key_length" CHECK (char_length("payment_gateway_config"."provider_key") BETWEEN 1 AND 64),
	CONSTRAINT "pgc_app_gateway_id_length" CHECK (char_length("payment_gateway_config"."app_gateway_id") <= 255),
	CONSTRAINT "pgc_status_reason_length" CHECK (char_length("payment_gateway_config"."status_reason") <= 500),
	CONSTRAINT "pgc_validity_range" CHECK ("payment_gateway_config"."authorization_validity_hours" BETWEEN 1 AND 2160),
	CONSTRAINT "pgc_config_size" CHECK (pg_column_size("payment_gateway_config"."config") <= 32768),
	CONSTRAINT "pgc_kind_references" CHECK (("payment_gateway_config"."kind" <> 'connector' OR "payment_gateway_config"."integration_connection_id" IS NOT NULL)
        AND ("payment_gateway_config"."kind" <> 'app' OR ("payment_gateway_config"."app_id" IS NOT NULL AND "payment_gateway_config"."app_gateway_id" IS NOT NULL))
        AND ("payment_gateway_config"."kind" <> 'manual' OR "payment_gateway_config"."manual_settings" IS NOT NULL)),
	CONSTRAINT "pgc_kind_enum" CHECK ("payment_gateway_config"."kind" IN ('connector', 'app', 'manual')),
	CONSTRAINT "pgc_mode_enum" CHECK ("payment_gateway_config"."mode" IN ('test', 'live')),
	CONSTRAINT "pgc_status_enum" CHECK ("payment_gateway_config"."status" IN ('active', 'disabled', 'error')),
	CONSTRAINT "pgc_health_enum" CHECK ("payment_gateway_config"."health_status" IN ('unknown', 'healthy', 'degraded', 'failing')),
	CONSTRAINT "pgc_flow_enum" CHECK ("payment_gateway_config"."flow_override" IN ('authorization', 'charge')),
	CONSTRAINT "pgc_capture_trigger_enum" CHECK ("payment_gateway_config"."capture_trigger_override" IN ('manual', 'on_order_created', 'on_fulfillment', 'on_full_fulfillment'))
);
--> statement-breakpoint
ALTER TABLE "payment_gateway_config" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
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
ALTER TABLE "channel_payment_method" ADD CONSTRAINT "channel_payment_method_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_payment_method" ADD CONSTRAINT "channel_payment_method_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_payment_method" ADD CONSTRAINT "channel_payment_method_gateway_config_id_payment_gateway_config_id_fk" FOREIGN KEY ("gateway_config_id") REFERENCES "public"."payment_gateway_config"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_payment_method" ADD CONSTRAINT "channel_payment_method_icon_asset_id_asset_id_fk" FOREIGN KEY ("icon_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_payment_method_translation" ADD CONSTRAINT "channel_payment_method_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_payment_method_translation" ADD CONSTRAINT "channel_payment_method_translation_channel_payment_method_id_channel_payment_method_id_fk" FOREIGN KEY ("channel_payment_method_id") REFERENCES "public"."channel_payment_method"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_payment_settings" ADD CONSTRAINT "channel_payment_settings_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_payment_settings" ADD CONSTRAINT "channel_payment_settings_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_payment_settings" ADD CONSTRAINT "channel_payment_settings_fraud_connection_id_integration_connection_id_fk" FOREIGN KEY ("fraud_connection_id") REFERENCES "public"."integration_connection"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_gateway_config" ADD CONSTRAINT "payment_gateway_config_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_gateway_config" ADD CONSTRAINT "payment_gateway_config_integration_connection_id_integration_connection_id_fk" FOREIGN KEY ("integration_connection_id") REFERENCES "public"."integration_connection"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transaction" ADD CONSTRAINT "payment_transaction_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transaction" ADD CONSTRAINT "payment_transaction_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transaction" ADD CONSTRAINT "payment_transaction_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transaction" ADD CONSTRAINT "payment_transaction_gateway_config_id_payment_gateway_config_id_fk" FOREIGN KEY ("gateway_config_id") REFERENCES "public"."payment_gateway_config"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transaction" ADD CONSTRAINT "payment_transaction_channel_payment_method_id_channel_payment_method_id_fk" FOREIGN KEY ("channel_payment_method_id") REFERENCES "public"."channel_payment_method"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transaction" ADD CONSTRAINT "payment_transaction_proof_asset_id_asset_id_fk" FOREIGN KEY ("proof_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transaction_event" ADD CONSTRAINT "payment_transaction_event_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transaction_event" ADD CONSTRAINT "payment_transaction_event_transaction_id_payment_transaction_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."payment_transaction"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_cpy_channel_method" ON "channel_payment_method" USING btree ("environment_id","channel_id","gateway_config_id","method_type");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_cpy_channel_default" ON "channel_payment_method" USING btree ("environment_id","channel_id") WHERE "channel_payment_method"."is_default";--> statement-breakpoint
CREATE INDEX "ix_cpy_channel_sort" ON "channel_payment_method" USING btree ("environment_id","channel_id","is_enabled","sort");--> statement-breakpoint
CREATE INDEX "ix_cpy_gateway" ON "channel_payment_method" USING btree ("environment_id","gateway_config_id");--> statement-breakpoint
CREATE INDEX "ix_cpyt_locale" ON "channel_payment_method_translation" USING btree ("environment_id","locale","status");--> statement-breakpoint
CREATE INDEX "ix_cps_environment" ON "channel_payment_settings" USING btree ("environment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_pgc_name" ON "payment_gateway_config" USING btree ("environment_id",lower("name")) WHERE "payment_gateway_config"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_pgc_app" ON "payment_gateway_config" USING btree ("environment_id","app_id","app_gateway_id") WHERE "payment_gateway_config"."kind" = 'app' AND "payment_gateway_config"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_pgc_webhook_token" ON "payment_gateway_config" USING btree ("webhook_endpoint_token");--> statement-breakpoint
CREATE INDEX "ix_pgc_kind" ON "payment_gateway_config" USING btree ("environment_id","kind","status");--> statement-breakpoint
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
CREATE POLICY "tenant_isolation" ON "channel_payment_method" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "channel_payment_method_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "channel_payment_settings" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payment_gateway_config" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payment_transaction" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payment_transaction_event" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));