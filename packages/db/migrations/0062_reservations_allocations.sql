CREATE TABLE "stock_allocation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"order_line_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"kind" text DEFAULT 'stock' NOT NULL,
	"stock_id" uuid,
	"warehouse_id" uuid,
	"quantity" integer NOT NULL,
	"quantity_backordered" integer DEFAULT 0 NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	CONSTRAINT "alloc_kind" CHECK ("stock_allocation"."kind" IN ('stock','preorder')),
	CONSTRAINT "alloc_stock_kind" CHECK (("stock_allocation"."kind" = 'stock') = ("stock_allocation"."stock_id" IS NOT NULL AND "stock_allocation"."warehouse_id" IS NOT NULL)),
	CONSTRAINT "alloc_quantity_non_negative" CHECK ("stock_allocation"."quantity" >= 0),
	CONSTRAINT "alloc_backordered_range" CHECK ("stock_allocation"."quantity_backordered" BETWEEN 0 AND "stock_allocation"."quantity"),
	CONSTRAINT "alloc_source" CHECK ("stock_allocation"."source" IN ('order_created','payment','reservation','edit','manual','reallocation','preorder_conversion','import'))
);
--> statement-breakpoint
ALTER TABLE "stock_allocation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "stock_reservation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"reference_type" text DEFAULT 'checkout_line' NOT NULL,
	"reference_id" uuid NOT NULL,
	"checkout_id" uuid,
	"checkout_line_id" uuid,
	"variant_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"kind" text DEFAULT 'stock' NOT NULL,
	"stock_id" uuid,
	"warehouse_id" uuid,
	"quantity" integer NOT NULL,
	"quantity_backordered" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "res_reference_type" CHECK ("stock_reservation"."reference_type" IN ('checkout_line','post_purchase_offer','draft_order_line')),
	CONSTRAINT "res_checkout_line" CHECK ("stock_reservation"."reference_type" <> 'checkout_line' OR ("stock_reservation"."checkout_line_id" = "stock_reservation"."reference_id" AND "stock_reservation"."checkout_id" IS NOT NULL)),
	CONSTRAINT "res_kind" CHECK ("stock_reservation"."kind" IN ('stock','preorder')),
	CONSTRAINT "res_stock_kind" CHECK (("stock_reservation"."kind" = 'stock') = ("stock_reservation"."stock_id" IS NOT NULL AND "stock_reservation"."warehouse_id" IS NOT NULL)),
	CONSTRAINT "res_quantity_positive" CHECK ("stock_reservation"."quantity" > 0),
	CONSTRAINT "res_backordered_range" CHECK ("stock_reservation"."quantity_backordered" BETWEEN 0 AND "stock_reservation"."quantity")
);
--> statement-breakpoint
ALTER TABLE "stock_reservation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stock_allocation" ADD CONSTRAINT "stock_allocation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_allocation" ADD CONSTRAINT "stock_allocation_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_allocation" ADD CONSTRAINT "stock_allocation_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_allocation" ADD CONSTRAINT "stock_allocation_stock_id_stock_id_fk" FOREIGN KEY ("stock_id") REFERENCES "public"."stock"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_allocation" ADD CONSTRAINT "stock_allocation_warehouse_id_warehouse_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservation" ADD CONSTRAINT "stock_reservation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservation" ADD CONSTRAINT "stock_reservation_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservation" ADD CONSTRAINT "stock_reservation_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservation" ADD CONSTRAINT "stock_reservation_stock_id_stock_id_fk" FOREIGN KEY ("stock_id") REFERENCES "public"."stock"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservation" ADD CONSTRAINT "stock_reservation_warehouse_id_warehouse_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_alloc_line_stock" ON "stock_allocation" USING btree ("environment_id","order_line_id","stock_id") WHERE "stock_allocation"."stock_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_alloc_line_pre" ON "stock_allocation" USING btree ("environment_id","order_line_id") WHERE "stock_allocation"."kind" = 'preorder';--> statement-breakpoint
CREATE INDEX "ix_alloc_stock" ON "stock_allocation" USING btree ("environment_id","stock_id") WHERE "stock_allocation"."quantity" > 0;--> statement-breakpoint
CREATE INDEX "ix_alloc_order" ON "stock_allocation" USING btree ("environment_id","order_id");--> statement-breakpoint
CREATE INDEX "ix_alloc_line" ON "stock_allocation" USING btree ("environment_id","order_line_id");--> statement-breakpoint
CREATE INDEX "ix_alloc_backorder" ON "stock_allocation" USING btree ("environment_id","variant_id") WHERE "stock_allocation"."quantity_backordered" > 0;--> statement-breakpoint
CREATE INDEX "ix_alloc_preorder" ON "stock_allocation" USING btree ("environment_id","variant_id","channel_id") WHERE "stock_allocation"."kind" = 'preorder';--> statement-breakpoint
CREATE UNIQUE INDEX "ux_res_line_stock" ON "stock_reservation" USING btree ("environment_id","reference_type","reference_id","stock_id") WHERE "stock_reservation"."stock_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_res_line_pre" ON "stock_reservation" USING btree ("environment_id","reference_type","reference_id") WHERE "stock_reservation"."kind" = 'preorder';--> statement-breakpoint
CREATE INDEX "ix_res_expiry" ON "stock_reservation" USING btree ("environment_id","expires_at");--> statement-breakpoint
CREATE INDEX "ix_res_stock" ON "stock_reservation" USING btree ("environment_id","stock_id");--> statement-breakpoint
CREATE INDEX "ix_res_checkout" ON "stock_reservation" USING btree ("environment_id","checkout_id");--> statement-breakpoint
CREATE INDEX "ix_res_preorder" ON "stock_reservation" USING btree ("environment_id","variant_id","channel_id") WHERE "stock_reservation"."kind" = 'preorder';--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "stock_allocation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "stock_reservation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));