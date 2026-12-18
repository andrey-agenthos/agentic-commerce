CREATE TABLE "stocktake" (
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
	"number" text NOT NULL,
	"name" text NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"scope" jsonb DEFAULT '{"type":"full"}'::jsonb NOT NULL,
	"is_blind" boolean DEFAULT true NOT NULL,
	"include_zero_stock" boolean DEFAULT false NOT NULL,
	"snapshot_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"submitted_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"assigned_user_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"note" text,
	"line_count" integer DEFAULT 0 NOT NULL,
	"counted_line_count" integer DEFAULT 0 NOT NULL,
	"variance_units_net" integer,
	"variance_units_abs" integer,
	"variance_value_amount" numeric(19, 4),
	"cost_currency" char(3),
	CONSTRAINT "stocktake_status_enum" CHECK ("stocktake"."status" in ('draft','counting','review','completed','cancelled')),
	CONSTRAINT "stocktake_name_length" CHECK (char_length("stocktake"."name") BETWEEN 1 AND 200)
);
--> statement-breakpoint
ALTER TABLE "stocktake" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "stocktake_line" (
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
	"stocktake_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"stock_id" uuid,
	"bin_location" text,
	"expected_quantity" integer DEFAULT 0 NOT NULL,
	"counted_quantity" integer,
	"counted_at" timestamp with time zone,
	"counted_by_type" text,
	"counted_by_id" uuid,
	"count_history" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"system_quantity_at_count" integer,
	"adjustment_quantity" integer,
	"status" text DEFAULT 'pending' NOT NULL,
	"is_added" boolean DEFAULT false NOT NULL,
	"note" text,
	CONSTRAINT "stocktake_line_status_enum" CHECK ("stocktake_line"."status" in ('pending','counted','recount_requested','accepted','skipped')),
	CONSTRAINT "stocktake_line_counted_range" CHECK ("stocktake_line"."counted_quantity" IS NULL OR "stocktake_line"."counted_quantity" BETWEEN 0 AND 1000000000)
);
--> statement-breakpoint
ALTER TABLE "stocktake_line" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stocktake" ADD CONSTRAINT "stocktake_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stocktake" ADD CONSTRAINT "stocktake_warehouse_id_warehouse_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stocktake_line" ADD CONSTRAINT "stocktake_line_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stocktake_line" ADD CONSTRAINT "stocktake_line_stocktake_id_stocktake_id_fk" FOREIGN KEY ("stocktake_id") REFERENCES "public"."stocktake"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stocktake_line" ADD CONSTRAINT "stocktake_line_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stocktake_line" ADD CONSTRAINT "stocktake_line_stock_id_stock_id_fk" FOREIGN KEY ("stock_id") REFERENCES "public"."stock"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_stocktake_number" ON "stocktake" USING btree ("environment_id","number");--> statement-breakpoint
CREATE INDEX "ix_stocktake_wh_status" ON "stocktake" USING btree ("environment_id","warehouse_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_stocktake_line_variant" ON "stocktake_line" USING btree ("stocktake_id","variant_id");--> statement-breakpoint
CREATE INDEX "ix_stocktake_line_bin" ON "stocktake_line" USING btree ("stocktake_id","bin_location","variant_id");--> statement-breakpoint
CREATE INDEX "ix_stocktake_line_status" ON "stocktake_line" USING btree ("stocktake_id","status");--> statement-breakpoint
CREATE INDEX "ix_stocktake_line_stock" ON "stocktake_line" USING btree ("stock_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "stocktake" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "stocktake_line" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));