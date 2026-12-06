CREATE TABLE "channel_inventory_settings" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"channel_id" uuid PRIMARY KEY NOT NULL,
	"allocation_strategy" text DEFAULT 'prioritize_sorting_order' NOT NULL,
	"allocate_on" text DEFAULT 'order_created' NOT NULL,
	"split_allocation_allowed" boolean DEFAULT true NOT NULL,
	"prefer_single_warehouse_per_order" boolean DEFAULT true NOT NULL,
	"reservation_enabled" boolean DEFAULT false NOT NULL,
	"reservation_ttl_minutes" integer DEFAULT 20 NOT NULL,
	"reservation_authenticated_enabled" boolean DEFAULT false NOT NULL,
	"reservation_ttl_authenticated_minutes" integer,
	"reserve_preorders" boolean DEFAULT true NOT NULL,
	"backorder_policy" text DEFAULT 'disallow' NOT NULL,
	"backorder_limit_default" integer,
	"stock_display_mode" text DEFAULT 'in_out_only' NOT NULL,
	"low_stock_threshold_default" integer DEFAULT 5 NOT NULL,
	"availability_scope" text DEFAULT 'channel_and_destination' NOT NULL,
	"availability_event_debounce_seconds" integer DEFAULT 300 NOT NULL,
	"stock_notifications_enabled" boolean DEFAULT true NOT NULL,
	"stock_notification_batch_ratio" numeric(6, 2) DEFAULT '3.00' NOT NULL,
	"stock_notification_max_batch" integer DEFAULT 500 NOT NULL,
	"stock_notification_expiry_days" integer DEFAULT 90 NOT NULL,
	"stock_notification_cooldown_minutes" integer DEFAULT 60 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_type" text,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "cis_allocation_strategy" CHECK ("channel_inventory_settings"."allocation_strategy" IN ('prioritize_sorting_order','prioritize_high_stock')),
	CONSTRAINT "cis_allocate_on" CHECK ("channel_inventory_settings"."allocate_on" IN ('order_created','payment')),
	CONSTRAINT "cis_backorder_policy" CHECK ("channel_inventory_settings"."backorder_policy" IN ('disallow','allow','allow_with_limit')),
	CONSTRAINT "cis_backorder_limit" CHECK (("channel_inventory_settings"."backorder_limit_default" IS NULL OR "channel_inventory_settings"."backorder_limit_default" >= 1)
        AND ("channel_inventory_settings"."backorder_policy" <> 'allow_with_limit' OR "channel_inventory_settings"."backorder_limit_default" IS NOT NULL)),
	CONSTRAINT "cis_display_mode" CHECK ("channel_inventory_settings"."stock_display_mode" IN ('exact','low_stock_hint','in_out_only')),
	CONSTRAINT "cis_availability_scope" CHECK ("channel_inventory_settings"."availability_scope" IN ('channel','channel_and_destination')),
	CONSTRAINT "cis_reservation_ttl" CHECK ("channel_inventory_settings"."reservation_ttl_minutes" BETWEEN 1 AND 1440),
	CONSTRAINT "cis_reservation_ttl_auth" CHECK ("channel_inventory_settings"."reservation_ttl_authenticated_minutes" IS NULL OR "channel_inventory_settings"."reservation_ttl_authenticated_minutes" BETWEEN 1 AND 1440),
	CONSTRAINT "cis_low_stock_threshold" CHECK ("channel_inventory_settings"."low_stock_threshold_default" BETWEEN 0 AND 100000),
	CONSTRAINT "cis_debounce" CHECK ("channel_inventory_settings"."availability_event_debounce_seconds" BETWEEN 0 AND 86400),
	CONSTRAINT "cis_notification_ratio" CHECK ("channel_inventory_settings"."stock_notification_batch_ratio" BETWEEN 0.1 AND 1000),
	CONSTRAINT "cis_notification_batch" CHECK ("channel_inventory_settings"."stock_notification_max_batch" BETWEEN 1 AND 10000),
	CONSTRAINT "cis_notification_expiry" CHECK ("channel_inventory_settings"."stock_notification_expiry_days" BETWEEN 1 AND 365),
	CONSTRAINT "cis_notification_cooldown" CHECK ("channel_inventory_settings"."stock_notification_cooldown_minutes" BETWEEN 0 AND 10080)
);
--> statement-breakpoint
ALTER TABLE "channel_inventory_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "channel_warehouse" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"sort" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	CONSTRAINT "channel_warehouse_channel_id_warehouse_id_pk" PRIMARY KEY("channel_id","warehouse_id"),
	CONSTRAINT "channel_warehouse_sort_non_negative" CHECK ("channel_warehouse"."sort" >= 0)
);
--> statement-breakpoint
ALTER TABLE "channel_warehouse" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inventory_adjustment_reason" (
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
	"kind" text DEFAULT 'other' NOT NULL,
	"direction" text DEFAULT 'both' NOT NULL,
	"requires_note" boolean DEFAULT false NOT NULL,
	"captures_unit_cost" boolean DEFAULT false NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "iar_code_format" CHECK ("inventory_adjustment_reason"."code" ~ '^[a-z0-9_]{2,64}$'),
	CONSTRAINT "iar_name_length" CHECK (char_length("inventory_adjustment_reason"."name") BETWEEN 1 AND 100),
	CONSTRAINT "iar_description_length" CHECK (char_length("inventory_adjustment_reason"."description") <= 500),
	CONSTRAINT "iar_kind" CHECK ("inventory_adjustment_reason"."kind" IN ('receipt','damage','loss','found','correction','return_to_supplier','internal_use','sample','expired','other')),
	CONSTRAINT "iar_direction" CHECK ("inventory_adjustment_reason"."direction" IN ('increase','decrease','both'))
);
--> statement-breakpoint
ALTER TABLE "inventory_adjustment_reason" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "stock" (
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
	"variant_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"quantity_on_hand" integer DEFAULT 0 NOT NULL,
	"quantity_allocated" integer DEFAULT 0 NOT NULL,
	"quantity_reserved" integer DEFAULT 0 NOT NULL,
	"quantity_incoming" integer DEFAULT 0 NOT NULL,
	"quantity_available" integer GENERATED ALWAYS AS (quantity_on_hand - quantity_allocated - quantity_reserved) STORED,
	"safety_stock" integer DEFAULT 0 NOT NULL,
	"low_stock_threshold" integer,
	"reorder_point" integer,
	"reorder_quantity" integer,
	"allow_backorder" boolean,
	"backorder_limit" integer,
	"bin_location" text,
	"unit_cost_amount" numeric(19, 4),
	"cost_currency" char(3),
	"low_stock_alert_state" text DEFAULT 'ok' NOT NULL,
	"low_stock_alerted_at" timestamp with time zone,
	"last_counted_at" timestamp with time zone,
	"last_movement_at" timestamp with time zone,
	"last_synced_at" timestamp with time zone,
	CONSTRAINT "stock_on_hand_range" CHECK ("stock"."quantity_on_hand" BETWEEN -1000000000 AND 1000000000),
	CONSTRAINT "stock_allocated_non_negative" CHECK ("stock"."quantity_allocated" >= 0),
	CONSTRAINT "stock_reserved_non_negative" CHECK ("stock"."quantity_reserved" >= 0),
	CONSTRAINT "stock_incoming_non_negative" CHECK ("stock"."quantity_incoming" >= 0),
	CONSTRAINT "stock_safety_non_negative" CHECK ("stock"."safety_stock" >= 0),
	CONSTRAINT "stock_thresholds_non_negative" CHECK (coalesce("stock"."low_stock_threshold", 0) >= 0 AND coalesce("stock"."reorder_point", 0) >= 0),
	CONSTRAINT "stock_reorder_quantity" CHECK ("stock"."reorder_quantity" IS NULL OR "stock"."reorder_quantity" >= 1),
	CONSTRAINT "stock_backorder_limit" CHECK ("stock"."backorder_limit" IS NULL OR "stock"."backorder_limit" >= 1),
	CONSTRAINT "stock_bin_format" CHECK ("stock"."bin_location" IS NULL OR (char_length("stock"."bin_location") <= 64 AND "stock"."bin_location" ~ '^[A-Za-z0-9._/-]+$')),
	CONSTRAINT "stock_unit_cost" CHECK ("stock"."unit_cost_amount" IS NULL OR "stock"."unit_cost_amount" >= 0),
	CONSTRAINT "stock_alert_state" CHECK ("stock"."low_stock_alert_state" IN ('ok','alerted'))
);
--> statement-breakpoint
ALTER TABLE "stock" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "stock_movement" (
	"id" uuid NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"stock_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"on_hand_delta" integer DEFAULT 0 NOT NULL,
	"allocated_delta" integer DEFAULT 0 NOT NULL,
	"incoming_delta" integer DEFAULT 0 NOT NULL,
	"on_hand_after" integer NOT NULL,
	"allocated_after" integer NOT NULL,
	"reference_type" text,
	"reference_id" uuid,
	"reference_number" text,
	"order_id" uuid,
	"adjustment_reason_id" uuid,
	"unit_cost_amount" numeric(19, 4),
	"cost_currency" char(3),
	"note" text,
	"batch_id" uuid,
	"integration_connection_id" uuid,
	"idempotency_key" text,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	CONSTRAINT "stock_movement_id_occurred_at_pk" PRIMARY KEY("id","occurred_at"),
	CONSTRAINT "stock_movement_note_length" CHECK (char_length("stock_movement"."note") <= 1000),
	CONSTRAINT "stock_movement_reference_number_length" CHECK (char_length("stock_movement"."reference_number") <= 64)

) PARTITION BY RANGE ("occurred_at");
--> statement-breakpoint
ALTER TABLE "stock_movement" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "channel_inventory_settings" ADD CONSTRAINT "channel_inventory_settings_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_inventory_settings" ADD CONSTRAINT "channel_inventory_settings_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_warehouse" ADD CONSTRAINT "channel_warehouse_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_warehouse" ADD CONSTRAINT "channel_warehouse_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_warehouse" ADD CONSTRAINT "channel_warehouse_warehouse_id_warehouse_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_adjustment_reason" ADD CONSTRAINT "inventory_adjustment_reason_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock" ADD CONSTRAINT "stock_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock" ADD CONSTRAINT "stock_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock" ADD CONSTRAINT "stock_warehouse_id_warehouse_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_adjustment_reason_id_inventory_adjustment_reason_id_fk" FOREIGN KEY ("adjustment_reason_id") REFERENCES "public"."inventory_adjustment_reason"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_chw_wh" ON "channel_warehouse" USING btree ("environment_id","warehouse_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_iar_code" ON "inventory_adjustment_reason" USING btree ("environment_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_stock_variant_wh" ON "stock" USING btree ("environment_id","variant_id","warehouse_id");--> statement-breakpoint
CREATE INDEX "ix_stock_wh" ON "stock" USING btree ("environment_id","warehouse_id","variant_id");--> statement-breakpoint
CREATE INDEX "ix_stock_low" ON "stock" USING btree ("environment_id","warehouse_id") WHERE "stock"."reorder_point" IS NOT NULL AND "stock"."quantity_available" - "stock"."safety_stock" <= "stock"."reorder_point";--> statement-breakpoint
CREATE INDEX "ix_stock_bin" ON "stock" USING btree ("environment_id","warehouse_id","bin_location") WHERE "stock"."bin_location" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_stock_negative" ON "stock" USING btree ("environment_id") WHERE "stock"."quantity_available" < 0;--> statement-breakpoint
CREATE INDEX "ix_smv_stock" ON "stock_movement" USING btree ("environment_id","stock_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ix_smv_variant" ON "stock_movement" USING btree ("environment_id","variant_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ix_smv_warehouse" ON "stock_movement" USING btree ("environment_id","warehouse_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ix_smv_reference" ON "stock_movement" USING btree ("environment_id","reference_type","reference_id");--> statement-breakpoint
CREATE INDEX "ix_smv_order" ON "stock_movement" USING btree ("environment_id","order_id") WHERE "stock_movement"."order_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_smv_batch" ON "stock_movement" USING btree ("environment_id","batch_id") WHERE "stock_movement"."batch_id" IS NOT NULL;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "channel_inventory_settings" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "channel_warehouse" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "inventory_adjustment_reason" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "stock" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "stock_movement" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));

--> statement-breakpoint
-- BR-F10-09: a reorder rewrites every sort of a channel in one statement; uniqueness is checked at commit.
ALTER TABLE "channel_warehouse" ADD CONSTRAINT "ux_chw_sort" UNIQUE ("environment_id","channel_id","sort") DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
-- stock_movement is partitioned monthly by occurred_at (F10 5.8). Each partition needs its own RLS
-- policy (06 TN-02/TN-04) and the ledger is append-only: the application role may not UPDATE or
-- DELETE. SECURITY DEFINER lets the worker (commerce_app) add partitions without owning the schema.
CREATE FUNCTION create_stock_movement_partition(month date) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  first_day date := date_trunc('month', month)::date;
  next_day date := (date_trunc('month', month) + interval '1 month')::date;
  partition_name text := 'stock_movement_' || to_char(first_day, 'YYYY_MM');
  check_expr text := '(environment_id = (SELECT nullif(current_setting(''app.environment_id'', true), '''')::uuid))';
BEGIN
  IF to_regclass(format('public.%I', partition_name)) IS NOT NULL THEN
    RETURN partition_name;
  END IF;
  EXECUTE format(
    'CREATE TABLE public.%I PARTITION OF public.stock_movement FOR VALUES FROM (%L) TO (%L)',
    partition_name,
    first_day::text || ' 00:00:00+00',
    next_day::text || ' 00:00:00+00');
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', partition_name);
  EXECUTE format(
    'CREATE POLICY tenant_isolation ON public.%I AS PERMISSIVE FOR ALL USING %s WITH CHECK %s',
    partition_name, check_expr, check_expr);
  EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON public.%I FROM commerce_app', partition_name);
  RETURN partition_name;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION create_stock_movement_partition(date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION create_stock_movement_partition(date) TO commerce_app, commerce_platform;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "stock_movement" FROM commerce_app;
--> statement-breakpoint
-- Seven years of retention (F10 5.8): every month since two years back, this month and the next twelve.
SELECT create_stock_movement_partition((date_trunc('month', now()) + make_interval(months => n))::date)
  FROM generate_series(-24, 12) AS n;
