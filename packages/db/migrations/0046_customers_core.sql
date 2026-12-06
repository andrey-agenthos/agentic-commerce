CREATE TABLE "customer" (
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
	"email" "citext" NOT NULL,
	"is_email_confirmed" boolean DEFAULT false NOT NULL,
	"email_confirmed_at" timestamp with time zone,
	"first_name" text,
	"last_name" text,
	"phone" text,
	"is_phone_confirmed" boolean DEFAULT false NOT NULL,
	"locale" text,
	"birth_date" date,
	"gender" text,
	"status" text DEFAULT 'active' NOT NULL,
	"disabled_reason" text,
	"is_guest_profile" boolean DEFAULT false NOT NULL,
	"source" text DEFAULT 'storefront_signup' NOT NULL,
	"signup_channel_id" uuid,
	"customer_type_id" uuid,
	"default_billing_address_id" uuid,
	"default_shipping_address_id" uuid,
	"company_name" text,
	"vat_id" text,
	"vat_id_status" text DEFAULT 'unvalidated' NOT NULL,
	"vat_id_validated_at" timestamp with time zone,
	"note" text,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"external_reference" text,
	"last_login_at" timestamp with time zone,
	"login_locked_until" timestamp with time zone,
	"failed_login_count" integer DEFAULT 0 NOT NULL,
	"orders_count" integer DEFAULT 0 NOT NULL,
	"spend_stats" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ltv_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"ltv_currency" char(3),
	"aov_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"first_order_at" timestamp with time zone,
	"last_order_at" timestamp with time zone,
	"last_order_id" uuid,
	"returns_count" integer DEFAULT 0 NOT NULL,
	"refunded_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"rfm_recency" smallint,
	"rfm_frequency" smallint,
	"rfm_monetary" smallint,
	"rfm_segment" text,
	"stats_refreshed_at" timestamp with time zone,
	"merged_into_customer_id" uuid,
	"deleted_at" timestamp with time zone,
	"erased_at" timestamp with time zone,
	"erasure_scheduled_for" timestamp with time zone,
	CONSTRAINT "customer_email_length" CHECK (char_length("customer"."email"::text) BETWEEN 3 AND 254),
	CONSTRAINT "customer_status_valid" CHECK ("customer"."status" IN ('active','disabled','deleted','merged','erased')),
	CONSTRAINT "customer_gender_valid" CHECK ("customer"."gender" IS NULL OR "customer"."gender" IN ('female','male','non_binary','other','prefer_not_to_say')),
	CONSTRAINT "customer_vat_id_status_valid" CHECK ("customer"."vat_id_status" IN ('unvalidated','valid','invalid','unavailable')),
	CONSTRAINT "customer_tags_limit" CHECK (cardinality("customer"."tags") <= 50),
	CONSTRAINT "customer_note_length" CHECK (char_length("customer"."note") <= 2000),
	CONSTRAINT "customer_orders_count_non_negative" CHECK ("customer"."orders_count" >= 0),
	CONSTRAINT "customer_merged_into_iff_merged" CHECK (("customer"."status" = 'merged') = ("customer"."merged_into_customer_id" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "customer" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "customer_address" (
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
	"customer_id" uuid NOT NULL,
	"label" text,
	"first_name" text,
	"last_name" text,
	"company_name" text,
	"street_address_1" text NOT NULL,
	"street_address_2" text,
	"city" text NOT NULL,
	"city_area" text,
	"postal_code" text,
	"country" char(2) NOT NULL,
	"country_area" text,
	"phone" text,
	"vat_id" text,
	"validation_status" text DEFAULT 'unvalidated' NOT NULL,
	"address_hash" text NOT NULL,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "customer_address_validation_status_valid" CHECK ("customer_address"."validation_status" IN ('unvalidated','valid','invalid','overridden'))
);
--> statement-breakpoint
ALTER TABLE "customer_address" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "customer_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"type" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"order_id" uuid,
	"related_customer_id" uuid,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ip_address" text
);
--> statement-breakpoint
ALTER TABLE "customer_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "customer_note" (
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
	"customer_id" uuid NOT NULL,
	"body" text NOT NULL,
	"is_pinned" boolean DEFAULT false NOT NULL,
	"order_id" uuid,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "customer_note_body_length" CHECK (char_length("customer_note"."body") BETWEEN 1 AND 5000)
);
--> statement-breakpoint
ALTER TABLE "customer_note" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer" ADD CONSTRAINT "customer_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer" ADD CONSTRAINT "customer_signup_channel_id_channel_id_fk" FOREIGN KEY ("signup_channel_id") REFERENCES "public"."channel"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer" ADD CONSTRAINT "customer_ltv_currency_currency_code_fk" FOREIGN KEY ("ltv_currency") REFERENCES "public"."currency"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_address" ADD CONSTRAINT "customer_address_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_address" ADD CONSTRAINT "customer_address_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_address" ADD CONSTRAINT "customer_address_country_country_code_fk" FOREIGN KEY ("country") REFERENCES "public"."country"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_event" ADD CONSTRAINT "customer_event_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_event" ADD CONSTRAINT "customer_event_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_note" ADD CONSTRAINT "customer_note_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_note" ADD CONSTRAINT "customer_note_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_customer_email" ON "customer" USING btree ("environment_id","email") WHERE "customer"."status" IN ('active','disabled');--> statement-breakpoint
CREATE UNIQUE INDEX "ux_customer_external_ref" ON "customer" USING btree ("environment_id","external_reference") WHERE "customer"."external_reference" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_customer_phone" ON "customer" USING btree ("environment_id","phone") WHERE "customer"."phone" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_customer_name_trgm" ON "customer" USING gin ((coalesce("first_name", '') || ' ' || coalesce("last_name", '') || ' ' || coalesce("company_name", '')) gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "ix_customer_email_trgm" ON "customer" USING gin (("email"::text) gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "ix_customer_tags" ON "customer" USING gin ("tags");--> statement-breakpoint
CREATE INDEX "ix_customer_ltv" ON "customer" USING btree ("environment_id","ltv_amount" DESC);--> statement-breakpoint
CREATE INDEX "ix_customer_orders_count" ON "customer" USING btree ("environment_id","orders_count");--> statement-breakpoint
CREATE INDEX "ix_customer_last_order" ON "customer" USING btree ("environment_id","last_order_at");--> statement-breakpoint
CREATE INDEX "ix_customer_created" ON "customer" USING btree ("environment_id","created_at");--> statement-breakpoint
CREATE INDEX "ix_customer_rfm" ON "customer" USING btree ("environment_id","rfm_segment");--> statement-breakpoint
CREATE INDEX "ix_customer_status" ON "customer" USING btree ("environment_id","status","is_guest_profile");--> statement-breakpoint
CREATE INDEX "ix_customer_address_customer" ON "customer_address" USING btree ("environment_id","customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_customer_address_hash" ON "customer_address" USING btree ("environment_id","customer_id","address_hash");--> statement-breakpoint
CREATE INDEX "ix_customer_event" ON "customer_event" USING btree ("environment_id","customer_id","occurred_at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "ix_customer_note" ON "customer_note" USING btree ("environment_id","customer_id","created_at" DESC);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_address" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_event" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_note" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));