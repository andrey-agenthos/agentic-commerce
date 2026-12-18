CREATE TABLE "digital_content" (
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
	"asset_id" uuid,
	"external_url" text,
	"use_default_settings" boolean DEFAULT true NOT NULL,
	"max_downloads" integer,
	"url_valid_days" integer,
	"automatic_fulfillment" boolean DEFAULT true NOT NULL,
	"license_text" text,
	CONSTRAINT "digital_content_source" CHECK (("digital_content"."asset_id" IS NULL) <> ("digital_content"."external_url" IS NULL)),
	CONSTRAINT "digital_content_external_url" CHECK ("digital_content"."external_url" IS NULL OR ("digital_content"."external_url" LIKE 'https://%' AND length("digital_content"."external_url") <= 2048)),
	CONSTRAINT "digital_content_max_downloads" CHECK ("digital_content"."max_downloads" IS NULL OR "digital_content"."max_downloads" BETWEEN 1 AND 1000),
	CONSTRAINT "digital_content_valid_days" CHECK ("digital_content"."url_valid_days" IS NULL OR "digital_content"."url_valid_days" BETWEEN 1 AND 3650),
	CONSTRAINT "digital_content_license" CHECK ("digital_content"."license_text" IS NULL OR length("digital_content"."license_text") <= 5000)
);
--> statement-breakpoint
ALTER TABLE "digital_content" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "digital_download_link" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"digital_content_id" uuid NOT NULL,
	"order_line_id" uuid NOT NULL,
	"customer_id" uuid,
	"token_hash" text NOT NULL,
	"token_last4" char(4) NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"max_downloads" integer,
	"download_count" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone,
	"first_downloaded_at" timestamp with time zone,
	"last_downloaded_at" timestamp with time zone,
	"last_download_ip" "inet",
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	"replaced_by_link_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dlk_download_count" CHECK ("digital_download_link"."download_count" >= 0),
	CONSTRAINT "dlk_revoked_reason" CHECK ("digital_download_link"."revoked_reason" IS NULL OR length("digital_download_link"."revoked_reason") <= 500)
);
--> statement-breakpoint
ALTER TABLE "digital_download_link" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "digital_content" ADD CONSTRAINT "digital_content_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "digital_content" ADD CONSTRAINT "digital_content_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "digital_content" ADD CONSTRAINT "digital_content_asset_id_asset_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."asset"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "digital_download_link" ADD CONSTRAINT "digital_download_link_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "digital_download_link" ADD CONSTRAINT "digital_download_link_digital_content_id_digital_content_id_fk" FOREIGN KEY ("digital_content_id") REFERENCES "public"."digital_content"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "digital_download_link" ADD CONSTRAINT "digital_download_link_order_line_id_order_line_id_fk" FOREIGN KEY ("order_line_id") REFERENCES "public"."order_line"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "digital_download_link" ADD CONSTRAINT "digital_download_link_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "digital_download_link" ADD CONSTRAINT "digital_download_link_replaced_by_link_id_digital_download_link_id_fk" FOREIGN KEY ("replaced_by_link_id") REFERENCES "public"."digital_download_link"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_digital_content_variant" ON "digital_content" USING btree ("environment_id","variant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_dlk_token" ON "digital_download_link" USING btree ("environment_id","token_hash");--> statement-breakpoint
CREATE INDEX "ix_dlk_order_line" ON "digital_download_link" USING btree ("environment_id","order_line_id");--> statement-breakpoint
CREATE INDEX "ix_dlk_expiry" ON "digital_download_link" USING btree ("environment_id","expires_at") WHERE "digital_download_link"."status" = 'active';--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "digital_content" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "digital_download_link" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));