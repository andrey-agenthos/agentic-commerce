CREATE TABLE "wishlist" (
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
	"customer_id" uuid,
	"anonymous_token_hash" text,
	"visitor_id" uuid,
	"channel_id" uuid NOT NULL,
	"name" text DEFAULT 'Wishlist' NOT NULL,
	"description" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"visibility" text DEFAULT 'private' NOT NULL,
	"share_token" text,
	"item_count" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wishlist_owner_one" CHECK (("wishlist"."customer_id" IS NULL) <> ("wishlist"."anonymous_token_hash" IS NULL)),
	CONSTRAINT "wishlist_name_length" CHECK (char_length("wishlist"."name") BETWEEN 1 AND 100),
	CONSTRAINT "wishlist_description_length" CHECK (char_length("wishlist"."description") <= 500),
	CONSTRAINT "wishlist_visibility_valid" CHECK ("wishlist"."visibility" IN ('private','link','public'))
);
--> statement-breakpoint
ALTER TABLE "wishlist" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "wishlist_item" (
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
	"wishlist_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"variant_id" uuid,
	"quantity" integer DEFAULT 1 NOT NULL,
	"note" text,
	"added_price_amount" numeric(19, 4),
	"added_price_currency" char(3),
	"added_channel_id" uuid,
	"lowest_seen_price_amount" numeric(19, 4),
	"last_price_alert_at" timestamp with time zone,
	"last_price_alert_amount" numeric(19, 4),
	"last_back_in_stock_alert_at" timestamp with time zone,
	"sort" integer DEFAULT 0 NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wishlist_item_quantity" CHECK ("wishlist_item"."quantity" BETWEEN 1 AND 999),
	CONSTRAINT "wishlist_item_note_length" CHECK (char_length("wishlist_item"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "wishlist_item" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_account_settings" ADD COLUMN "max_wishlists_per_customer" smallint DEFAULT 20 NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_account_settings" ADD COLUMN "anonymous_wishlist_ttl_days" smallint DEFAULT 90 NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_account_settings" ADD COLUMN "price_drop_threshold_percent" numeric(7, 4) DEFAULT '5.0000' NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_account_settings" ADD COLUMN "price_drop_cooldown_days" smallint DEFAULT 7 NOT NULL;--> statement-breakpoint
ALTER TABLE "wishlist" ADD CONSTRAINT "wishlist_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist" ADD CONSTRAINT "wishlist_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist" ADD CONSTRAINT "wishlist_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist_item" ADD CONSTRAINT "wishlist_item_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist_item" ADD CONSTRAINT "wishlist_item_wishlist_id_wishlist_id_fk" FOREIGN KEY ("wishlist_id") REFERENCES "public"."wishlist"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist_item" ADD CONSTRAINT "wishlist_item_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist_item" ADD CONSTRAINT "wishlist_item_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist_item" ADD CONSTRAINT "wishlist_item_added_channel_id_channel_id_fk" FOREIGN KEY ("added_channel_id") REFERENCES "public"."channel"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_wishlist_customer" ON "wishlist" USING btree ("environment_id","customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_wishlist_default" ON "wishlist" USING btree ("environment_id","customer_id") WHERE "wishlist"."is_default";--> statement-breakpoint
CREATE UNIQUE INDEX "ux_wishlist_share" ON "wishlist" USING btree ("environment_id","share_token") WHERE "wishlist"."share_token" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_wishlist_anon" ON "wishlist" USING btree ("anonymous_token_hash") WHERE "wishlist"."anonymous_token_hash" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_wishlist_expires" ON "wishlist" USING btree ("expires_at") WHERE "wishlist"."expires_at" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_wishlist_item" ON "wishlist_item" USING btree ("environment_id","wishlist_id","product_id",coalesce("variant_id", '00000000-0000-0000-0000-000000000000'::uuid));--> statement-breakpoint
CREATE INDEX "ix_wishlist_item_variant" ON "wishlist_item" USING btree ("environment_id","variant_id");--> statement-breakpoint
CREATE INDEX "ix_wishlist_item_product" ON "wishlist_item" USING btree ("environment_id","product_id");--> statement-breakpoint
ALTER TABLE "customer_account_settings" ADD CONSTRAINT "cas_max_wishlists" CHECK ("customer_account_settings"."max_wishlists_per_customer" BETWEEN 1 AND 100);--> statement-breakpoint
ALTER TABLE "customer_account_settings" ADD CONSTRAINT "cas_anonymous_wishlist_ttl" CHECK ("customer_account_settings"."anonymous_wishlist_ttl_days" BETWEEN 1 AND 365);--> statement-breakpoint
ALTER TABLE "customer_account_settings" ADD CONSTRAINT "cas_price_drop_threshold" CHECK ("customer_account_settings"."price_drop_threshold_percent" BETWEEN 0.5 AND 90);--> statement-breakpoint
ALTER TABLE "customer_account_settings" ADD CONSTRAINT "cas_price_drop_cooldown" CHECK ("customer_account_settings"."price_drop_cooldown_days" BETWEEN 1 AND 90);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "wishlist" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "wishlist_item" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));