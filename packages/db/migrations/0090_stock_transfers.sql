CREATE TABLE "stock_transfer" (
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
	"status" text DEFAULT 'draft' NOT NULL,
	"source_warehouse_id" uuid NOT NULL,
	"destination_warehouse_id" uuid NOT NULL,
	"expected_arrival_on" text,
	"shipped_at" timestamp with time zone,
	"received_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"carrier" text,
	"tracking_number" text,
	"tracking_url" text,
	"note" text,
	"total_quantity" integer DEFAULT 0 NOT NULL,
	"total_received" integer DEFAULT 0 NOT NULL,
	"total_damaged" integer DEFAULT 0 NOT NULL,
	"total_lost" integer DEFAULT 0 NOT NULL,
	"external_reference" text,
	CONSTRAINT "stock_transfer_status_enum" CHECK ("stock_transfer"."status" in ('draft','in_transit','partially_received','received','cancelled')),
	CONSTRAINT "stock_transfer_distinct_warehouses" CHECK ("stock_transfer"."source_warehouse_id" <> "stock_transfer"."destination_warehouse_id"),
	CONSTRAINT "stock_transfer_expected_arrival_on" CHECK ("stock_transfer"."expected_arrival_on" IS NULL OR "stock_transfer"."expected_arrival_on" ~ '^\d{4}-\d{2}-\d{2}$'),
	CONSTRAINT "stock_transfer_totals" CHECK ("stock_transfer"."total_quantity" >= 0 AND "stock_transfer"."total_received" >= 0 AND "stock_transfer"."total_damaged" >= 0 AND "stock_transfer"."total_lost" >= 0)
);
--> statement-breakpoint
ALTER TABLE "stock_transfer" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "stock_transfer_line" (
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
	"transfer_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"quantity_received" integer DEFAULT 0 NOT NULL,
	"quantity_damaged" integer DEFAULT 0 NOT NULL,
	"quantity_lost" integer DEFAULT 0 NOT NULL,
	"unit_cost_amount" numeric(19, 4),
	"cost_currency" char(3),
	"sort" integer DEFAULT 0 NOT NULL,
	"note" text,
	CONSTRAINT "stock_transfer_line_quantity" CHECK ("stock_transfer_line"."quantity" BETWEEN 1 AND 1000000),
	CONSTRAINT "stock_transfer_line_received" CHECK ("stock_transfer_line"."quantity_received" >= 0 AND "stock_transfer_line"."quantity_damaged" >= 0 AND "stock_transfer_line"."quantity_lost" >= 0 AND "stock_transfer_line"."quantity_received" + "stock_transfer_line"."quantity_damaged" + "stock_transfer_line"."quantity_lost" <= "stock_transfer_line"."quantity")
);
--> statement-breakpoint
ALTER TABLE "stock_transfer_line" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_source_warehouse_id_warehouse_id_fk" FOREIGN KEY ("source_warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_destination_warehouse_id_warehouse_id_fk" FOREIGN KEY ("destination_warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_line" ADD CONSTRAINT "stock_transfer_line_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_line" ADD CONSTRAINT "stock_transfer_line_transfer_id_stock_transfer_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."stock_transfer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_line" ADD CONSTRAINT "stock_transfer_line_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_transfer_number" ON "stock_transfer" USING btree ("environment_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_transfer_external_reference" ON "stock_transfer" USING btree ("environment_id","external_reference") WHERE "stock_transfer"."external_reference" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_transfer_status" ON "stock_transfer" USING btree ("environment_id","status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ix_transfer_src" ON "stock_transfer" USING btree ("environment_id","source_warehouse_id","status");--> statement-breakpoint
CREATE INDEX "ix_transfer_dst" ON "stock_transfer" USING btree ("environment_id","destination_warehouse_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_transfer_line_variant" ON "stock_transfer_line" USING btree ("transfer_id","variant_id");--> statement-breakpoint
CREATE INDEX "ix_transfer_line_variant" ON "stock_transfer_line" USING btree ("environment_id","variant_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "stock_transfer" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "stock_transfer_line" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));