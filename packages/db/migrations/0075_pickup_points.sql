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
ALTER TABLE "pickup_point" ADD CONSTRAINT "pickup_point_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pickup_point" ADD CONSTRAINT "pickup_point_carrier_account_id_carrier_account_id_fk" FOREIGN KEY ("carrier_account_id") REFERENCES "public"."carrier_account"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_pp" ON "pickup_point" USING btree ("environment_id","provider","external_id");--> statement-breakpoint
CREATE INDEX "ix_pp_geo" ON "pickup_point" USING btree ("environment_id","provider","country","latitude","longitude") WHERE "pickup_point"."status" = 'active';--> statement-breakpoint
CREATE INDEX "ix_pp_postal" ON "pickup_point" USING btree ("environment_id","provider","country","postal_code");--> statement-breakpoint
CREATE INDEX "ix_pp_account" ON "pickup_point" USING btree ("environment_id","carrier_account_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "pickup_point" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));