CREATE TABLE "discount_price_state" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"refreshed_at" timestamp with time zone NOT NULL,
	"next_boundary_at" timestamp with time zone,
	CONSTRAINT "discount_price_state_variant_id_channel_id_pk" PRIMARY KEY("variant_id","channel_id")
);
--> statement-breakpoint
ALTER TABLE "discount_price_state" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "discount_refresh_queue" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"kind" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discount_refresh_queue_kind_subject_id_pk" PRIMARY KEY("kind","subject_id"),
	CONSTRAINT "discount_refresh_queue_kind" CHECK ("kind" IN ('promotion','product','variant'))
);
--> statement-breakpoint
ALTER TABLE "discount_refresh_queue" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "discount_price_state" ADD CONSTRAINT "discount_price_state_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_price_state" ADD CONSTRAINT "discount_price_state_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_price_state" ADD CONSTRAINT "discount_price_state_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_refresh_queue" ADD CONSTRAINT "discount_refresh_queue_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_discount_price_state_boundary" ON "discount_price_state" USING btree ("environment_id","next_boundary_at") WHERE "discount_price_state"."next_boundary_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_discount_refresh_queue_due" ON "discount_refresh_queue" USING btree ("environment_id","requested_at");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "discount_price_state" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "discount_refresh_queue" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));