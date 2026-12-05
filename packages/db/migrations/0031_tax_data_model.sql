CREATE TABLE "tax_class" (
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
	"code" text NOT NULL,
	"description" text,
	"rate_category" text DEFAULT 'custom' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"tax_app_codes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"external_reference" text,
	CONSTRAINT "tax_class_rate_category_enum" CHECK ("tax_class"."rate_category" IN ('standard', 'reduced', 'reduced_alt', 'super_reduced', 'parking', 'zero', 'exempt', 'not_taxable', 'custom')),
	CONSTRAINT "tax_class_name_length" CHECK (char_length("tax_class"."name") between 1 and 100),
	CONSTRAINT "tax_class_code_length" CHECK (char_length("tax_class"."code") between 1 and 64),
	CONSTRAINT "tax_class_description_length" CHECK (char_length("tax_class"."description") <= 500)
);
--> statement-breakpoint
ALTER TABLE "tax_class" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tax_class_country_rate" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"tax_class_id" uuid,
	"country_code" char(2) NOT NULL,
	"subdivision_code" text,
	"rate" numeric(7, 4) NOT NULL,
	"label" text,
	"jurisdiction_name" text,
	"valid_from" date,
	"valid_until" date,
	"source" text DEFAULT 'manual' NOT NULL,
	"reference_version" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	"updated_by_type" text,
	"updated_by_id" uuid,
	CONSTRAINT "tax_class_country_rate_range" CHECK ("tax_class_country_rate"."rate" >= 0 and "tax_class_country_rate"."rate" <= 100),
	CONSTRAINT "tax_class_country_rate_window" CHECK ("tax_class_country_rate"."valid_until" is null or "tax_class_country_rate"."valid_from" is null or "tax_class_country_rate"."valid_until" > "tax_class_country_rate"."valid_from"),
	CONSTRAINT "tax_class_country_rate_source_enum" CHECK ("tax_class_country_rate"."source" IN ('manual', 'eu_reference', 'import')),
	CONSTRAINT "tax_class_country_rate_label_length" CHECK (char_length("tax_class_country_rate"."label") <= 64),
	CONSTRAINT "tax_class_country_rate_jurisdiction_length" CHECK (char_length("tax_class_country_rate"."jurisdiction_name") <= 128)
);
--> statement-breakpoint
ALTER TABLE "tax_class_country_rate" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tax_configuration" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"default_tax_class_id" uuid,
	"default_shipping_tax_class_id" uuid,
	"gift_card_tax_class_id" uuid,
	"shipping_tax_mode" text DEFAULT 'tax_class' NOT NULL,
	"origin_country" char(2),
	"origin_subdivision" text,
	"eu_rate_basis" text DEFAULT 'destination' NOT NULL,
	"oss_registered" boolean DEFAULT false NOT NULL,
	"oss_member_state" char(2),
	"ioss_registered" boolean DEFAULT false NOT NULL,
	"eu_distance_sales_threshold_alert" boolean DEFAULT true NOT NULL,
	"vat_registrations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reverse_charge_enabled" boolean DEFAULT true NOT NULL,
	"vat_validation_mode" text DEFAULT 'vies' NOT NULL,
	"vat_validation_unavailable_policy" text DEFAULT 'charge_tax' NOT NULL,
	"vat_validation_cache_days" integer DEFAULT 30 NOT NULL,
	"missing_rate_policy" text DEFAULT 'zero' NOT NULL,
	"tax_app_timeout_ms" integer DEFAULT 10000 NOT NULL,
	"tax_app_failure_policy" text DEFAULT 'block' NOT NULL,
	"exemption_requires_review" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	"updated_by_type" text,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"private_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "tax_configuration_environment_id_pk" PRIMARY KEY("environment_id"),
	CONSTRAINT "tax_configuration_shipping_mode_enum" CHECK ("tax_configuration"."shipping_tax_mode" IN ('tax_class', 'weighted_by_lines')),
	CONSTRAINT "tax_configuration_eu_rate_basis_enum" CHECK ("tax_configuration"."eu_rate_basis" IN ('destination', 'origin')),
	CONSTRAINT "tax_configuration_vat_mode_enum" CHECK ("tax_configuration"."vat_validation_mode" IN ('off', 'format_only', 'vies')),
	CONSTRAINT "tax_configuration_vat_unavailable_enum" CHECK ("tax_configuration"."vat_validation_unavailable_policy" IN ('charge_tax', 'accept_format_valid', 'block_checkout')),
	CONSTRAINT "tax_configuration_missing_rate_enum" CHECK ("tax_configuration"."missing_rate_policy" IN ('zero', 'use_country_default', 'error')),
	CONSTRAINT "tax_configuration_failure_policy_enum" CHECK ("tax_configuration"."tax_app_failure_policy" IN ('block', 'fallback_flat_rates')),
	CONSTRAINT "tax_configuration_cache_days" CHECK ("tax_configuration"."vat_validation_cache_days" between 1 and 365),
	CONSTRAINT "tax_configuration_timeout" CHECK ("tax_configuration"."tax_app_timeout_ms" between 1000 and 20000),
	CONSTRAINT "tax_configuration_oss_member_state" CHECK (not "tax_configuration"."oss_registered" or "tax_configuration"."oss_member_state" is not null)
);
--> statement-breakpoint
ALTER TABLE "tax_configuration" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tax_class" ADD CONSTRAINT "tax_class_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_class_country_rate" ADD CONSTRAINT "tax_class_country_rate_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_class_country_rate" ADD CONSTRAINT "tax_class_country_rate_tax_class_id_tax_class_id_fk" FOREIGN KEY ("tax_class_id") REFERENCES "public"."tax_class"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_class_country_rate" ADD CONSTRAINT "tax_class_country_rate_country_code_country_code_fk" FOREIGN KEY ("country_code") REFERENCES "public"."country"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_class_country_rate" ADD CONSTRAINT "tax_class_country_rate_subdivision_code_country_subdivision_code_fk" FOREIGN KEY ("subdivision_code") REFERENCES "public"."country_subdivision"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_configuration" ADD CONSTRAINT "tax_configuration_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_configuration" ADD CONSTRAINT "tax_configuration_origin_country_country_code_fk" FOREIGN KEY ("origin_country") REFERENCES "public"."country"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_configuration" ADD CONSTRAINT "tax_configuration_origin_subdivision_country_subdivision_code_fk" FOREIGN KEY ("origin_subdivision") REFERENCES "public"."country_subdivision"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_configuration" ADD CONSTRAINT "tax_configuration_oss_member_state_country_code_fk" FOREIGN KEY ("oss_member_state") REFERENCES "public"."country"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_configuration" ADD CONSTRAINT "tax_configuration_default_class_fk" FOREIGN KEY ("default_tax_class_id") REFERENCES "public"."tax_class"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_configuration" ADD CONSTRAINT "tax_configuration_shipping_class_fk" FOREIGN KEY ("default_shipping_tax_class_id") REFERENCES "public"."tax_class"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_configuration" ADD CONSTRAINT "tax_configuration_gift_card_class_fk" FOREIGN KEY ("gift_card_tax_class_id") REFERENCES "public"."tax_class"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_tax_class_name" ON "tax_class" USING btree ("environment_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "uq_tax_class_code" ON "tax_class" USING btree ("environment_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_tax_class_default" ON "tax_class" USING btree ("environment_id") WHERE "tax_class"."is_default";--> statement-breakpoint
CREATE UNIQUE INDEX "uq_tax_class_extref" ON "tax_class" USING btree ("environment_id","external_reference") WHERE "tax_class"."external_reference" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_tccr" ON "tax_class_country_rate" USING btree ("environment_id",coalesce("tax_class_id", '00000000-0000-0000-0000-000000000000'::uuid),"country_code",coalesce("subdivision_code", ''),coalesce("valid_from", '-infinity'::date));--> statement-breakpoint
CREATE INDEX "ix_tccr_lookup" ON "tax_class_country_rate" USING btree ("environment_id","country_code","tax_class_id","subdivision_code");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tax_class" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tax_class_country_rate" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tax_configuration" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));