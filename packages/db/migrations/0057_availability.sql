CREATE TABLE "availability_recompute" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "availability_recompute_variant_id_channel_id_pk" PRIMARY KEY("variant_id","channel_id")
);
--> statement-breakpoint
ALTER TABLE "availability_recompute" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "variant_channel_availability" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"quantity_sellable" integer DEFAULT 0 NOT NULL,
	"quantity_backorderable" integer,
	"quantity_preorderable" integer,
	"click_and_collect_quantity" integer DEFAULT 0 NOT NULL,
	"state" text NOT NULL,
	"state_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_state" text NOT NULL,
	"published_state_at" timestamp with time zone DEFAULT now() NOT NULL,
	"pending_state_since" timestamp with time zone,
	"low_stock_threshold" integer NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "variant_channel_availability_variant_id_channel_id_pk" PRIMARY KEY("variant_id","channel_id"),
	CONSTRAINT "vca_sellable_non_negative" CHECK ("variant_channel_availability"."quantity_sellable" >= 0),
	CONSTRAINT "vca_state" CHECK ("variant_channel_availability"."state" IN ('in_stock','low_stock','out_of_stock','backorder','preorder','not_tracked')),
	CONSTRAINT "vca_published_state" CHECK ("variant_channel_availability"."published_state" IN ('in_stock','low_stock','out_of_stock','backorder','preorder','not_tracked'))
);
--> statement-breakpoint
ALTER TABLE "variant_channel_availability" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "availability_recompute" ADD CONSTRAINT "availability_recompute_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "availability_recompute" ADD CONSTRAINT "availability_recompute_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "availability_recompute" ADD CONSTRAINT "availability_recompute_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_channel_availability" ADD CONSTRAINT "variant_channel_availability_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_channel_availability" ADD CONSTRAINT "variant_channel_availability_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_channel_availability" ADD CONSTRAINT "variant_channel_availability_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_availability_recompute_due" ON "availability_recompute" USING btree ("requested_at");--> statement-breakpoint
CREATE INDEX "ix_vca_state" ON "variant_channel_availability" USING btree ("environment_id","channel_id","state");--> statement-breakpoint
CREATE INDEX "ix_vca_pending" ON "variant_channel_availability" USING btree ("environment_id","pending_state_since") WHERE "variant_channel_availability"."pending_state_since" IS NOT NULL;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "availability_recompute" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "variant_channel_availability" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));