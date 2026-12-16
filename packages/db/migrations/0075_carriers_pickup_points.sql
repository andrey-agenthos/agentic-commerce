CREATE TABLE "carrier_account" (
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
	"name" text NOT NULL,
	"carrier" text NOT NULL,
	"integration_connection_id" uuid,
	"app_id" uuid,
	"mode" text DEFAULT 'test' NOT NULL,
	"account_number" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"services" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"capabilities" jsonb DEFAULT '{"rates":false,"labels":false,"multi_parcel":false,"void":false,"return_labels":false,"tracking_webhook":false,"tracking_poll":false,"pickup_points":false,"pickup_points_sync":false,"cod":false,"insurance":false,"label_formats":["pdf"]}'::jsonb NOT NULL,
	"default_label_format" text DEFAULT 'pdf' NOT NULL,
	"default_label_size" text DEFAULT 'a6' NOT NULL,
	"sender_address_source" text DEFAULT 'warehouse' NOT NULL,
	"custom_sender_address" jsonb,
	"dim_divisor" integer DEFAULT 5000 NOT NULL,
	"tracking_poll_interval_minutes" integer DEFAULT 120 NOT NULL,
	"rate_cache_ttl_seconds" integer DEFAULT 600 NOT NULL,
	"health_status" text DEFAULT 'unknown' NOT NULL,
	"last_health_check_at" timestamp with time zone,
	"last_error" text,
	CONSTRAINT "cra_name_length" CHECK (char_length("carrier_account"."name") BETWEEN 1 AND 100),
	CONSTRAINT "cra_carrier_key" CHECK ("carrier_account"."carrier" ~ '^[a-z0-9_]{2,40}$'),
	CONSTRAINT "cra_account_number_length" CHECK (char_length("carrier_account"."account_number") <= 64),
	CONSTRAINT "cra_last_error_length" CHECK (char_length("carrier_account"."last_error") <= 1000),
	CONSTRAINT "cra_binding" CHECK (("carrier_account"."carrier" = 'custom_app') = ("carrier_account"."app_id" IS NOT NULL)
        AND ("carrier_account"."carrier" = 'custom_app' OR "carrier_account"."integration_connection_id" IS NOT NULL)),
	CONSTRAINT "cra_custom_sender" CHECK (("carrier_account"."sender_address_source" = 'custom') = ("carrier_account"."custom_sender_address" IS NOT NULL)),
	CONSTRAINT "cra_services_limit" CHECK (jsonb_array_length("carrier_account"."services") <= 100),
	CONSTRAINT "cra_dim_divisor_range" CHECK ("carrier_account"."dim_divisor" BETWEEN 1000 AND 10000),
	CONSTRAINT "cra_poll_interval_range" CHECK ("carrier_account"."tracking_poll_interval_minutes" BETWEEN 15 AND 1440),
	CONSTRAINT "cra_rate_cache_range" CHECK ("carrier_account"."rate_cache_ttl_seconds" BETWEEN 0 AND 86400),
	CONSTRAINT "cra_mode_enum" CHECK ("carrier_account"."mode" IN ('test', 'live')),
	CONSTRAINT "cra_label_format_enum" CHECK ("carrier_account"."default_label_format" IN ('pdf', 'zpl', 'png')),
	CONSTRAINT "cra_label_size_enum" CHECK ("carrier_account"."default_label_size" IN ('a4', 'a6', '4x6')),
	CONSTRAINT "cra_sender_source_enum" CHECK ("carrier_account"."sender_address_source" IN ('warehouse', 'custom')),
	CONSTRAINT "cra_health_enum" CHECK ("carrier_account"."health_status" IN ('unknown', 'ok', 'degraded', 'failing'))
);
--> statement-breakpoint
ALTER TABLE "carrier_account" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pickup_point" (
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
	"provider" text NOT NULL,
	"carrier_account_id" uuid,
	"external_id" text NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"address" jsonb NOT NULL,
	"country" char(2) GENERATED ALWAYS AS ((address->>'country')) STORED,
	"postal_code" text GENERATED ALWAYS AS (upper(replace(address->>'postal_code', ' ', ''))) STORED,
	"city" text GENERATED ALWAYS AS ((address->>'city')) STORED,
	"latitude" numeric(9, 6) NOT NULL,
	"longitude" numeric(9, 6) NOT NULL,
	"location_description" text,
	"opening_hours" jsonb,
	"is_24_7" boolean DEFAULT false NOT NULL,
	"services" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"max_parcel" jsonb,
	"status" text DEFAULT 'active' NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pp_external_id_length" CHECK (char_length("pickup_point"."external_id") BETWEEN 1 AND 64),
	CONSTRAINT "pp_name_length" CHECK (char_length("pickup_point"."name") BETWEEN 1 AND 200),
	CONSTRAINT "pp_location_length" CHECK (char_length("pickup_point"."location_description") <= 500),
	CONSTRAINT "pp_provider_key" CHECK ("pickup_point"."provider" ~ '^[a-z0-9_]{2,40}$'),
	CONSTRAINT "pp_latitude_range" CHECK ("pickup_point"."latitude" BETWEEN -90 AND 90),
	CONSTRAINT "pp_longitude_range" CHECK ("pickup_point"."longitude" BETWEEN -180 AND 180),
	CONSTRAINT "pp_type_enum" CHECK ("pickup_point"."type" IN ('locker', 'shop', 'post_office', 'depot')),
	CONSTRAINT "pp_status_enum" CHECK ("pickup_point"."status" IN ('active', 'temporarily_unavailable', 'removed'))
);
--> statement-breakpoint
ALTER TABLE "pickup_point" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "carrier_account" ADD CONSTRAINT "carrier_account_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carrier_account" ADD CONSTRAINT "carrier_account_integration_connection_id_integration_connection_id_fk" FOREIGN KEY ("integration_connection_id") REFERENCES "public"."integration_connection"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pickup_point" ADD CONSTRAINT "pickup_point_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pickup_point" ADD CONSTRAINT "pickup_point_carrier_account_id_carrier_account_id_fk" FOREIGN KEY ("carrier_account_id") REFERENCES "public"."carrier_account"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_cra_name" ON "carrier_account" USING btree ("environment_id",lower("name"));--> statement-breakpoint
CREATE INDEX "ix_cra_carrier" ON "carrier_account" USING btree ("environment_id","carrier");--> statement-breakpoint
CREATE INDEX "ix_cra_connection" ON "carrier_account" USING btree ("environment_id","integration_connection_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_pp" ON "pickup_point" USING btree ("environment_id","provider","external_id");--> statement-breakpoint
CREATE INDEX "ix_pp_geo" ON "pickup_point" USING btree ("environment_id","provider","country","latitude","longitude") WHERE "pickup_point"."status" = 'active';--> statement-breakpoint
CREATE INDEX "ix_pp_postal" ON "pickup_point" USING btree ("environment_id","provider","country","postal_code");--> statement-breakpoint
CREATE INDEX "ix_pp_account" ON "pickup_point" USING btree ("environment_id","carrier_account_id");--> statement-breakpoint
ALTER TABLE "shipping_method" ADD CONSTRAINT "shipping_method_carrier_account_id_carrier_account_id_fk" FOREIGN KEY ("carrier_account_id") REFERENCES "public"."carrier_account"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "carrier_account" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "pickup_point" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));