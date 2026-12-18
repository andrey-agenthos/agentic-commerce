CREATE TABLE "stock_notification_request" (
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
	"product_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"customer_id" uuid,
	"email" "citext",
	"phone" text,
	"delivery_channel" text DEFAULT 'email' NOT NULL,
	"locale" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"source" text NOT NULL,
	"marketing_opt_in" boolean DEFAULT false NOT NULL,
	"consent_reference" text,
	"consent_text_version" text,
	"expires_at" timestamp with time zone NOT NULL,
	"queued_at" timestamp with time zone,
	"notified_at" timestamp with time zone,
	"message_id" uuid,
	"dispatch_wave_id" uuid,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"last_error" text,
	"cancel_token_hash" text NOT NULL,
	"request_ip_hash" text,
	CONSTRAINT "snr_recipient" CHECK (("stock_notification_request"."delivery_channel" <> 'email' OR "stock_notification_request"."email" IS NOT NULL) AND ("stock_notification_request"."delivery_channel" <> 'sms' OR "stock_notification_request"."phone" IS NOT NULL) AND ("stock_notification_request"."delivery_channel" <> 'push' OR "stock_notification_request"."customer_id" IS NOT NULL)),
	CONSTRAINT "snr_attempts" CHECK ("stock_notification_request"."attempts" BETWEEN 0 AND 5)
);
--> statement-breakpoint
ALTER TABLE "stock_notification_request" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stock_notification_request" ADD CONSTRAINT "stock_notification_request_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_notification_request" ADD CONSTRAINT "stock_notification_request_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_notification_request" ADD CONSTRAINT "stock_notification_request_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_notification_request" ADD CONSTRAINT "stock_notification_request_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_notification_request" ADD CONSTRAINT "stock_notification_request_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_snr_active_email" ON "stock_notification_request" USING btree ("environment_id","variant_id","channel_id","email") WHERE "stock_notification_request"."status" IN ('pending','queued') AND "stock_notification_request"."email" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_snr_active_phone" ON "stock_notification_request" USING btree ("environment_id","variant_id","channel_id","phone") WHERE "stock_notification_request"."status" IN ('pending','queued') AND "stock_notification_request"."phone" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_snr_fifo" ON "stock_notification_request" USING btree ("environment_id","variant_id","channel_id","created_at") WHERE "stock_notification_request"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "ix_snr_customer" ON "stock_notification_request" USING btree ("environment_id","customer_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "stock_notification_request" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));