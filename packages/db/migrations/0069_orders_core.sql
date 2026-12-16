CREATE TABLE "channel_order_settings" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"channel_id" uuid PRIMARY KEY NOT NULL,
	"auto_confirm_orders" boolean DEFAULT true NOT NULL,
	"auto_confirm_requires_payment" boolean DEFAULT false NOT NULL,
	"hold_risk_level" text DEFAULT 'high' NOT NULL,
	"risk_app_id" uuid,
	"auto_fulfill_digital" boolean DEFAULT true NOT NULL,
	"auto_fulfill_gift_cards" boolean DEFAULT true NOT NULL,
	"auto_fulfill_services" boolean DEFAULT false NOT NULL,
	"fulfillment_requires_approval" boolean DEFAULT false NOT NULL,
	"use_pending_fulfillment_step" boolean DEFAULT false NOT NULL,
	"allow_unpaid_fulfillment" boolean DEFAULT false NOT NULL,
	"mark_shipped_on_label_purchase" boolean DEFAULT true NOT NULL,
	"capture_on_fulfillment" boolean DEFAULT false NOT NULL,
	"allow_mark_as_paid" boolean DEFAULT true NOT NULL,
	"allow_unpaid_orders" boolean DEFAULT false NOT NULL,
	"unpaid_order_expiry_minutes" integer,
	"unpaid_reminder_offsets_minutes" integer[] DEFAULT '{1440,4320}'::integer[] NOT NULL,
	"delete_expired_orders_after_days" integer DEFAULT 60,
	"draft_order_expiry_days" integer DEFAULT 30,
	"draft_line_price_freeze_hours" integer DEFAULT 24 NOT NULL,
	"include_draft_order_in_voucher_usage" boolean DEFAULT false NOT NULL,
	"edit_window_minutes" integer,
	"allow_edit_after_payment" boolean DEFAULT true NOT NULL,
	"edit_additional_payment_mode" text DEFAULT 'payment_link' NOT NULL,
	"edit_refund_mode" text DEFAULT 'grant_only' NOT NULL,
	"customer_cancel_window_minutes" integer,
	"allow_customer_returns" boolean DEFAULT true NOT NULL,
	"return_window_days" integer DEFAULT 30 NOT NULL,
	"return_window_anchor" text DEFAULT 'delivered' NOT NULL,
	"return_requires_approval" boolean DEFAULT true NOT NULL,
	"require_refund_reason" boolean DEFAULT false NOT NULL,
	"allowed_return_resolutions" text[] DEFAULT '{refund,store_credit,exchange}'::text[] NOT NULL,
	"return_shipping_paid_by" text DEFAULT 'by_reason' NOT NULL,
	"return_shipping_fee_amount" numeric(19, 4),
	"restocking_fee_percent" numeric(7, 4) DEFAULT '0' NOT NULL,
	"return_label_mode" text DEFAULT 'manual' NOT NULL,
	"return_label_carrier_account_id" uuid,
	"return_label_service_code" text,
	"default_return_warehouse_id" uuid,
	"return_ship_by_days" integer DEFAULT 14 NOT NULL,
	"non_returnable_rules" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"store_credit_bonus_percent" numeric(7, 4) DEFAULT '0' NOT NULL,
	"invoice_provider" text DEFAULT 'none' NOT NULL,
	"invoice_app_id" uuid,
	"invoice_integration_connection_id" uuid,
	"auto_issue_invoice_on" text DEFAULT 'never' NOT NULL,
	"auto_send_invoice" boolean DEFAULT true NOT NULL,
	"credit_note_on_refund" text DEFAULT 'auto' NOT NULL,
	"proforma_for_unpaid" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_type" text,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "cos_hold_risk_enum" CHECK ("channel_order_settings"."hold_risk_level" IN ('none', 'medium', 'high')),
	CONSTRAINT "cos_edit_payment_enum" CHECK ("channel_order_settings"."edit_additional_payment_mode" IN ('payment_link', 'charge_stored_method', 'increase_authorization', 'manual')),
	CONSTRAINT "cos_edit_refund_enum" CHECK ("channel_order_settings"."edit_refund_mode" IN ('auto_refund', 'grant_only')),
	CONSTRAINT "cos_anchor_enum" CHECK ("channel_order_settings"."return_window_anchor" IN ('delivered', 'fulfilled', 'placed')),
	CONSTRAINT "cos_shipping_payer_enum" CHECK ("channel_order_settings"."return_shipping_paid_by" IN ('customer', 'merchant', 'by_reason')),
	CONSTRAINT "cos_label_mode_enum" CHECK ("channel_order_settings"."return_label_mode" IN ('none', 'manual', 'auto')),
	CONSTRAINT "cos_invoice_provider_enum" CHECK ("channel_order_settings"."invoice_provider" IN ('none', 'internal', 'app', 'integration')),
	CONSTRAINT "cos_auto_invoice_enum" CHECK ("channel_order_settings"."auto_issue_invoice_on" IN ('never', 'order_placed', 'order_paid', 'order_fulfilled')),
	CONSTRAINT "cos_credit_note_enum" CHECK ("channel_order_settings"."credit_note_on_refund" IN ('never', 'auto', 'manual')),
	CONSTRAINT "cos_ranges" CHECK (("channel_order_settings"."unpaid_order_expiry_minutes" IS NULL OR "channel_order_settings"."unpaid_order_expiry_minutes" BETWEEN 15 AND 43200)
        AND ("channel_order_settings"."delete_expired_orders_after_days" IS NULL OR "channel_order_settings"."delete_expired_orders_after_days" BETWEEN 1 AND 3650)
        AND ("channel_order_settings"."draft_order_expiry_days" IS NULL OR "channel_order_settings"."draft_order_expiry_days" BETWEEN 1 AND 365)
        AND "channel_order_settings"."draft_line_price_freeze_hours" BETWEEN 0 AND 720
        AND ("channel_order_settings"."edit_window_minutes" IS NULL OR "channel_order_settings"."edit_window_minutes" BETWEEN 1 AND 525600)
        AND ("channel_order_settings"."customer_cancel_window_minutes" IS NULL OR "channel_order_settings"."customer_cancel_window_minutes" BETWEEN 1 AND 10080)
        AND "channel_order_settings"."return_window_days" BETWEEN 0 AND 3650
        AND "channel_order_settings"."return_ship_by_days" BETWEEN 1 AND 90
        AND "channel_order_settings"."restocking_fee_percent" BETWEEN 0 AND 100
        AND "channel_order_settings"."store_credit_bonus_percent" BETWEEN 0 AND 100)
);
--> statement-breakpoint
ALTER TABLE "channel_order_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "order_discount" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"order_line_id" uuid,
	"source" text NOT NULL,
	"source_id" uuid,
	"promotion_rule_id" uuid,
	"voucher_code" text,
	"voucher_code_id" uuid,
	"discount_class" text NOT NULL,
	"promotion_type" text,
	"name" text NOT NULL,
	"translated_name" text,
	"reason" text,
	"value_type" text NOT NULL,
	"value" numeric(19, 4) NOT NULL,
	"amount" numeric(19, 4) NOT NULL,
	"currency" char(3) NOT NULL,
	"allocations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"unit_amounts" jsonb,
	"quantity_affected" integer,
	"application_count" integer,
	"is_gift_reward" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	CONSTRAINT "odi_scope_enum" CHECK ("order_discount"."scope" IN ('line', 'order', 'shipping')),
	CONSTRAINT "odi_source_enum" CHECK ("order_discount"."source" IN ('promotion', 'voucher', 'bundle_offer', 'loyalty', 'manual', 'price_list')),
	CONSTRAINT "odi_class_enum" CHECK ("order_discount"."discount_class" IN ('catalogue', 'line', 'order', 'shipping')),
	CONSTRAINT "odi_value_type_enum" CHECK ("order_discount"."value_type" IN ('fixed', 'percentage', 'fixed_price')),
	CONSTRAINT "odi_line_scope" CHECK (("order_discount"."scope" = 'line') = ("order_discount"."order_line_id" IS NOT NULL)),
	CONSTRAINT "odi_amount_non_negative" CHECK ("order_discount"."amount" >= 0)
);
--> statement-breakpoint
ALTER TABLE "order_discount" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "order_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"type" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"message" text,
	"is_customer_visible" boolean DEFAULT false NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"fulfillment_id" uuid,
	"return_id" uuid,
	"refund_id" uuid,
	"invoice_id" uuid,
	"transaction_id" uuid,
	"message_id" uuid,
	"related_order_id" uuid,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "oev_type_enum" CHECK ("order_event"."type" IN ('draft_created', 'draft_created_from_replace', 'draft_updated', 'placed', 'placed_from_draft', 'placed_automatically_from_paid_checkout', 'imported', 'confirmed', 'expired', 'cancelled', 'status_changed', 'reissued', 'channel_migrated', 'lines_added', 'lines_removed', 'line_quantity_changed', 'line_price_overridden', 'line_variant_deleted', 'edit_committed', 'edit_discarded', 'address_updated', 'delivery_changed', 'customer_changed', 'email_changed', 'discount_added', 'discount_updated', 'discount_removed', 'discount_automatically_updated', 'voucher_applied', 'voucher_removed', 'payment_authorized', 'payment_charged', 'payment_charge_requested', 'payment_failed', 'payment_voided', 'payment_cancel_requested', 'payment_refund_requested', 'payment_refunded', 'payment_refund_failed', 'marked_as_paid', 'fully_paid', 'overcharged', 'payment_link_sent', 'payment_reminder_sent', 'payment_due_changed', 'transaction_event', 'oversold_items', 'allocation_changed', 'backorder_covered', 'fulfillment_created', 'fulfillment_awaits_approval', 'fulfillment_approved', 'fulfillment_fulfilled', 'fulfillment_cancelled', 'fulfillment_restocked_items', 'tracking_updated', 'label_purchased', 'label_voided', 'shipped', 'ready_for_pickup', 'delivered', 'picked_up', 'shipment_exception', 'shipment_returned_to_sender', 'digital_links_issued', 'gift_cards_issued', 'return_requested', 'return_approved', 'return_rejected', 'return_label_issued', 'return_in_transit', 'return_arrived', 'return_received', 'return_items_restocked', 'return_completed', 'return_cancelled', 'exchange_order_created', 'refund_granted', 'refund_updated', 'refund_requested', 'refund_succeeded', 'refund_failed', 'refund_cancelled', 'store_credit_issued', 'gift_card_refund_issued', 'invoice_requested', 'invoice_generated', 'invoice_failed', 'invoice_updated', 'invoice_sent', 'invoice_voided', 'packing_slip_generated', 'email_sent', 'notification_failed', 'note_added', 'note_updated', 'note_deleted', 'customer_viewed_order', 'risk_assessed', 'hold_placed', 'hold_released', 'external_service_notification', 'metadata_updated')),
	CONSTRAINT "oev_message_length" CHECK (char_length("order_event"."message") <= 5000)
);
--> statement-breakpoint
ALTER TABLE "order_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "order_line" (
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
	"sort" integer DEFAULT 0 NOT NULL,
	"checkout_line_id" uuid,
	"variant_id" uuid,
	"product_id" uuid,
	"product_type_kind" text NOT NULL,
	"product_name" text NOT NULL,
	"variant_name" text DEFAULT '' NOT NULL,
	"translated_product_name" text,
	"translated_variant_name" text,
	"sku" text,
	"gtin" text,
	"attributes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"category_name" text,
	"brand_name" text,
	"thumbnail_asset_id" uuid,
	"is_shipping_required" boolean NOT NULL,
	"is_gift_card" boolean DEFAULT false NOT NULL,
	"is_gift" boolean DEFAULT false NOT NULL,
	"is_preorder" boolean DEFAULT false NOT NULL,
	"preorder_ships_on" date,
	"bundle_parent_line_id" uuid,
	"weight_grams" numeric(12, 3),
	"quantity" integer NOT NULL,
	"quantity_cancelled" integer DEFAULT 0 NOT NULL,
	"quantity_fulfilled" integer DEFAULT 0 NOT NULL,
	"quantity_in_pending_fulfillments" integer DEFAULT 0 NOT NULL,
	"quantity_returned" integer DEFAULT 0 NOT NULL,
	"quantity_refunded" integer DEFAULT 0 NOT NULL,
	"quantity_allocated" integer DEFAULT 0 NOT NULL,
	"quantity_backordered" integer DEFAULT 0 NOT NULL,
	"undiscounted_unit_price_net_amount" numeric(19, 4) NOT NULL,
	"undiscounted_unit_price_gross_amount" numeric(19, 4) NOT NULL,
	"undiscounted_total_price_net_amount" numeric(19, 4) NOT NULL,
	"undiscounted_total_price_gross_amount" numeric(19, 4) NOT NULL,
	"base_unit_price_amount" numeric(19, 4) NOT NULL,
	"unit_discount_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"unit_discount_type" text,
	"unit_discount_value" numeric(19, 4),
	"unit_discount_reason" text,
	"unit_price_net_amount" numeric(19, 4) NOT NULL,
	"unit_price_gross_amount" numeric(19, 4) NOT NULL,
	"line_subtotal_net_amount" numeric(19, 4) NOT NULL,
	"line_subtotal_gross_amount" numeric(19, 4) NOT NULL,
	"order_discount_allocated_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"total_price_net_amount" numeric(19, 4) NOT NULL,
	"total_price_gross_amount" numeric(19, 4) NOT NULL,
	"tax_rate" numeric(7, 4) DEFAULT '0' NOT NULL,
	"tax_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"tax_class_id" uuid,
	"tax_class_name" text,
	"tax_country" char(2),
	"unit_cost_amount" numeric(19, 4),
	"is_price_overridden" boolean DEFAULT false NOT NULL,
	"price_override_reason" text,
	"price_frozen_at" timestamp with time zone,
	CONSTRAINT "orl_kind_enum" CHECK ("order_line"."product_type_kind" IN ('standard', 'gift_card', 'digital', 'bundle', 'service')),
	CONSTRAINT "orl_discount_type_enum" CHECK ("order_line"."unit_discount_type" IN ('fixed', 'percentage', 'fixed_price')),
	CONSTRAINT "orl_quantity_range" CHECK ("order_line"."quantity" BETWEEN 1 AND 100000),
	CONSTRAINT "orl_quantities" CHECK ("order_line"."quantity_cancelled" BETWEEN 0 AND "order_line"."quantity"
        AND "order_line"."quantity_fulfilled" >= 0
        AND "order_line"."quantity_fulfilled" <= "order_line"."quantity" - "order_line"."quantity_cancelled"
        AND "order_line"."quantity_in_pending_fulfillments" >= 0
        AND "order_line"."quantity_returned" BETWEEN 0 AND "order_line"."quantity_fulfilled"
        AND "order_line"."quantity_refunded" >= 0),
	CONSTRAINT "orl_override_reason" CHECK (NOT "order_line"."is_price_overridden" OR "order_line"."price_override_reason" IS NOT NULL),
	CONSTRAINT "orl_product_name_length" CHECK (char_length("order_line"."product_name") <= 250),
	CONSTRAINT "orl_variant_name_length" CHECK (char_length("order_line"."variant_name") <= 255)
);
--> statement-breakpoint
ALTER TABLE "order_line" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "order_number_sequence" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"kind" text NOT NULL,
	"scope_key" text DEFAULT 'environment' NOT NULL,
	"period_key" text DEFAULT 'all' NOT NULL,
	"next_value" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_number_sequence_pk" PRIMARY KEY("environment_id","kind","scope_key","period_key"),
	CONSTRAINT "ons_kind_enum" CHECK ("order_number_sequence"."kind" IN ('order', 'draft_order', 'invoice', 'credit_note', 'proforma', 'return', 'stock_transfer', 'stocktake')),
	CONSTRAINT "ons_next_value_positive" CHECK ("order_number_sequence"."next_value" >= 1)
);
--> statement-breakpoint
ALTER TABLE "order_number_sequence" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "sales_order" (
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
	"number" text,
	"draft_number" text,
	"public_token" text NOT NULL,
	"status" text NOT NULL,
	"origin" text NOT NULL,
	"reissue_reason" text,
	"original_order_id" uuid,
	"source_return_id" uuid,
	"channel_id" uuid NOT NULL,
	"checkout_id" uuid,
	"customer_id" uuid,
	"customer_email" "citext",
	"customer_phone" text,
	"customer_locale" text NOT NULL,
	"customer_note" text,
	"customer_group_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"billing_address" jsonb,
	"shipping_address" jsonb,
	"requires_shipping" boolean NOT NULL,
	"currency" char(3) NOT NULL,
	"prices_entered_with_tax" boolean NOT NULL,
	"display_gross_prices" boolean NOT NULL,
	"tax_exempt" boolean DEFAULT false NOT NULL,
	"tax_calculation_strategy" text NOT NULL,
	"tax_app_id" uuid,
	"tax_error" text,
	"undiscounted_subtotal_net_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"undiscounted_subtotal_gross_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"subtotal_net_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"subtotal_gross_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"order_discount_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"line_discount_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"undiscounted_shipping_net_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"undiscounted_shipping_gross_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"shipping_net_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"shipping_gross_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"shipping_discount_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"shipping_tax_rate" numeric(7, 4) DEFAULT '0' NOT NULL,
	"shipping_tax_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"shipping_tax_class_id" uuid,
	"shipping_tax_class_name" text,
	"total_net_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"total_gross_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"total_tax_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"undiscounted_total_net_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"undiscounted_total_gross_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"total_discount_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"gift_card_tender_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"store_credit_tender_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"total_authorized_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"total_charged_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"total_refunded_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"total_refund_pending_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"total_granted_refund_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"charge_basis_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"amount_due" numeric(19, 4) DEFAULT '0' NOT NULL,
	"charge_status" text DEFAULT 'none' NOT NULL,
	"authorize_status" text DEFAULT 'none' NOT NULL,
	"refund_status" text DEFAULT 'none' NOT NULL,
	"shipment_status" text DEFAULT 'none' NOT NULL,
	"payment_method_summary" text,
	"payment_due_at" timestamp with time zone,
	"payment_reminders_sent" smallint DEFAULT 0 NOT NULL,
	"delivery_type" text DEFAULT 'none' NOT NULL,
	"shipping_method_id" uuid,
	"shipping_method_name" text,
	"collection_point_warehouse_id" uuid,
	"delivery_snapshot" jsonb,
	"promised_delivery_min_on" date,
	"promised_delivery_max_on" date,
	"total_weight_grams" numeric(12, 3) DEFAULT '0' NOT NULL,
	"lines_count" integer DEFAULT 0 NOT NULL,
	"items_quantity" integer DEFAULT 0 NOT NULL,
	"risk_level" text DEFAULT 'unknown' NOT NULL,
	"risk_score" numeric(5, 2),
	"risk_signals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"risk_provider" text,
	"is_on_hold" boolean DEFAULT false NOT NULL,
	"hold_reason" text,
	"hold_note" text,
	"held_at" timestamp with time zone,
	"held_by_type" text,
	"held_by_id" uuid,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"is_test" boolean DEFAULT false NOT NULL,
	"client_ip" "inet",
	"client_user_agent" text,
	"placed_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"fulfilled_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"cancel_note" text,
	"expired_at" timestamp with time zone,
	"draft_expires_at" timestamp with time zone,
	"prices_frozen_until" timestamp with time zone,
	"draft_complete_on_payment" boolean DEFAULT false NOT NULL,
	"payment_link_sent_at" timestamp with time zone,
	"next_fulfillment_seq" integer DEFAULT 1 NOT NULL,
	"edit_count" integer DEFAULT 0 NOT NULL,
	"last_edited_at" timestamp with time zone,
	"anonymized_at" timestamp with time zone,
	"external_reference" text,
	CONSTRAINT "ord_status_enum" CHECK ("sales_order"."status" IN ('draft', 'unconfirmed', 'unfulfilled', 'partially_fulfilled', 'fulfilled', 'partially_returned', 'returned', 'cancelled', 'expired')),
	CONSTRAINT "ord_origin_enum" CHECK ("sales_order"."origin" IN ('checkout', 'draft', 'reissue', 'import', 'api')),
	CONSTRAINT "ord_reissue_reason_enum" CHECK ("sales_order"."reissue_reason" IN ('replacement', 'exchange', 'reship')),
	CONSTRAINT "ord_tax_strategy_enum" CHECK ("sales_order"."tax_calculation_strategy" IN ('flat_rates', 'tax_app', 'none')),
	CONSTRAINT "ord_charge_status_enum" CHECK ("sales_order"."charge_status" IN ('none', 'partial', 'full', 'overcharged')),
	CONSTRAINT "ord_authorize_status_enum" CHECK ("sales_order"."authorize_status" IN ('none', 'partial', 'full')),
	CONSTRAINT "ord_refund_status_enum" CHECK ("sales_order"."refund_status" IN ('none', 'partial', 'full')),
	CONSTRAINT "ord_shipment_status_enum" CHECK ("sales_order"."shipment_status" IN ('not_applicable', 'none', 'partially_shipped', 'shipped', 'partially_delivered', 'delivered')),
	CONSTRAINT "ord_delivery_type_enum" CHECK ("sales_order"."delivery_type" IN ('shipping', 'collection_point', 'pickup_point', 'local_delivery', 'external', 'none')),
	CONSTRAINT "ord_risk_level_enum" CHECK ("sales_order"."risk_level" IN ('unknown', 'low', 'medium', 'high')),
	CONSTRAINT "ord_hold_reason_enum" CHECK ("sales_order"."hold_reason" IN ('risk_review', 'payment_review', 'address_verification', 'customer_request', 'stock_issue', 'manual')),
	CONSTRAINT "ord_cancel_reason_enum" CHECK ("sales_order"."cancel_reason" IN ('customer_request', 'payment_failed', 'payment_expired', 'fraud', 'out_of_stock', 'duplicate', 'staff_other', 'edit_removed_all')),
	CONSTRAINT "ord_reissue_reason_required" CHECK (("sales_order"."origin" = 'reissue') = ("sales_order"."reissue_reason" IS NOT NULL)),
	CONSTRAINT "ord_hold_reason_required" CHECK (NOT "sales_order"."is_on_hold" OR "sales_order"."hold_reason" IS NOT NULL),
	CONSTRAINT "ord_placed_fields" CHECK ("sales_order"."status" = 'draft' OR ("sales_order"."number" IS NOT NULL AND "sales_order"."placed_at" IS NOT NULL)),
	CONSTRAINT "ord_number_length" CHECK (char_length("sales_order"."number") <= 32),
	CONSTRAINT "ord_draft_number_length" CHECK (char_length("sales_order"."draft_number") <= 32),
	CONSTRAINT "ord_customer_note_length" CHECK (char_length("sales_order"."customer_note") <= 2000),
	CONSTRAINT "ord_hold_note_length" CHECK (char_length("sales_order"."hold_note") <= 1000),
	CONSTRAINT "ord_cancel_note_length" CHECK (char_length("sales_order"."cancel_note") <= 1000),
	CONSTRAINT "ord_tags_count" CHECK (cardinality("sales_order"."tags") <= 50),
	CONSTRAINT "ord_risk_score_range" CHECK ("sales_order"."risk_score" BETWEEN 0 AND 100),
	CONSTRAINT "ord_tender_non_negative" CHECK ("sales_order"."gift_card_tender_amount" >= 0 AND "sales_order"."store_credit_tender_amount" >= 0
        AND "sales_order"."order_discount_amount" >= 0 AND "sales_order"."line_discount_amount" >= 0)
);
--> statement-breakpoint
ALTER TABLE "sales_order" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "channel_order_settings" ADD CONSTRAINT "channel_order_settings_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_order_settings" ADD CONSTRAINT "channel_order_settings_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_order_settings" ADD CONSTRAINT "channel_order_settings_default_return_warehouse_id_warehouse_id_fk" FOREIGN KEY ("default_return_warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_discount" ADD CONSTRAINT "order_discount_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_discount" ADD CONSTRAINT "order_discount_order_id_sales_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."sales_order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_discount" ADD CONSTRAINT "order_discount_order_line_id_order_line_id_fk" FOREIGN KEY ("order_line_id") REFERENCES "public"."order_line"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_event" ADD CONSTRAINT "order_event_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_event" ADD CONSTRAINT "order_event_order_id_sales_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."sales_order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_event" ADD CONSTRAINT "order_event_related_order_id_sales_order_id_fk" FOREIGN KEY ("related_order_id") REFERENCES "public"."sales_order"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_line" ADD CONSTRAINT "order_line_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_line" ADD CONSTRAINT "order_line_order_id_sales_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."sales_order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_line" ADD CONSTRAINT "order_line_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_line" ADD CONSTRAINT "order_line_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_line" ADD CONSTRAINT "order_line_thumbnail_asset_id_asset_id_fk" FOREIGN KEY ("thumbnail_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_line" ADD CONSTRAINT "order_line_bundle_parent_line_id_order_line_id_fk" FOREIGN KEY ("bundle_parent_line_id") REFERENCES "public"."order_line"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_line" ADD CONSTRAINT "order_line_tax_class_id_tax_class_id_fk" FOREIGN KEY ("tax_class_id") REFERENCES "public"."tax_class"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_number_sequence" ADD CONSTRAINT "order_number_sequence_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_original_order_id_sales_order_id_fk" FOREIGN KEY ("original_order_id") REFERENCES "public"."sales_order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_shipping_tax_class_id_tax_class_id_fk" FOREIGN KEY ("shipping_tax_class_id") REFERENCES "public"."tax_class"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_shipping_method_id_shipping_method_id_fk" FOREIGN KEY ("shipping_method_id") REFERENCES "public"."shipping_method"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_collection_point_warehouse_id_warehouse_id_fk" FOREIGN KEY ("collection_point_warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_order_discount_order" ON "order_discount" USING btree ("environment_id","order_id");--> statement-breakpoint
CREATE INDEX "ix_order_discount_source" ON "order_discount" USING btree ("environment_id","source","source_id");--> statement-breakpoint
CREATE INDEX "ix_order_event_order" ON "order_event" USING btree ("environment_id","order_id","occurred_at");--> statement-breakpoint
CREATE INDEX "ix_order_event_type" ON "order_event" USING btree ("environment_id","type","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ix_order_line_order" ON "order_line" USING btree ("environment_id","order_id","sort");--> statement-breakpoint
CREATE INDEX "ix_order_line_variant" ON "order_line" USING btree ("environment_id","variant_id");--> statement-breakpoint
CREATE INDEX "ix_order_line_product" ON "order_line" USING btree ("environment_id","product_id");--> statement-breakpoint
CREATE INDEX "ix_order_line_sku" ON "order_line" USING btree ("environment_id","sku");--> statement-breakpoint
CREATE INDEX "ix_order_line_unfulfilled" ON "order_line" USING btree ("environment_id","order_id") WHERE "order_line"."quantity" - "order_line"."quantity_cancelled" - "order_line"."quantity_fulfilled" - "order_line"."quantity_in_pending_fulfillments" > 0;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_order_number" ON "sales_order" USING btree ("environment_id","number") WHERE "sales_order"."number" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_order_draft_number" ON "sales_order" USING btree ("environment_id","draft_number") WHERE "sales_order"."draft_number" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_order_token" ON "sales_order" USING btree ("environment_id","public_token");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_order_extref" ON "sales_order" USING btree ("environment_id","external_reference") WHERE "sales_order"."external_reference" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_order_checkout" ON "sales_order" USING btree ("environment_id","checkout_id") WHERE "sales_order"."checkout_id" IS NOT NULL AND "sales_order"."origin" = 'checkout';--> statement-breakpoint
CREATE INDEX "ix_order_list" ON "sales_order" USING btree ("environment_id","channel_id","placed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ix_order_status" ON "sales_order" USING btree ("environment_id","status","placed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ix_order_customer" ON "sales_order" USING btree ("environment_id","customer_id","placed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ix_order_email" ON "sales_order" USING btree ("environment_id","customer_email");--> statement-breakpoint
CREATE INDEX "ix_order_payment" ON "sales_order" USING btree ("environment_id","charge_status","status");--> statement-breakpoint
CREATE INDEX "ix_order_due" ON "sales_order" USING btree ("environment_id","payment_due_at") WHERE "sales_order"."charge_status" IN ('none','partial') AND "sales_order"."status" NOT IN ('cancelled','expired','draft');--> statement-breakpoint
CREATE INDEX "ix_order_hold" ON "sales_order" USING btree ("environment_id") WHERE "sales_order"."is_on_hold";--> statement-breakpoint
CREATE INDEX "ix_order_tags" ON "sales_order" USING gin ("tags");--> statement-breakpoint
CREATE INDEX "ix_order_draft_exp" ON "sales_order" USING btree ("environment_id","draft_expires_at") WHERE "sales_order"."status" = 'draft';--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "channel_order_settings" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "order_discount" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "order_event" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "order_line" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "order_number_sequence" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "sales_order" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));