CREATE TABLE "country" (
	"code" char(2) PRIMARY KEY NOT NULL,
	"alpha3" char(3) NOT NULL,
	"numeric_code" char(3) NOT NULL,
	"name" text NOT NULL,
	"localized_names" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"continent" text NOT NULL,
	"is_eu_member" boolean DEFAULT false NOT NULL,
	"is_eu_vat_territory" boolean DEFAULT false NOT NULL,
	"vat_excluded_subdivisions" text[] DEFAULT '{}'::text[] NOT NULL,
	"vat_prefix" text,
	"default_currency" char(3),
	"phone_prefix" text,
	"address_format" text DEFAULT '%N%n%O%n%A%n%C %Z' NOT NULL,
	"address_latin_format" text,
	"required_fields" text[] DEFAULT '{street_address_1,city}'::text[] NOT NULL,
	"uppercase_fields" text[] DEFAULT '{}'::text[] NOT NULL,
	"postal_code_regex" text,
	"postal_code_examples" text[] DEFAULT '{}'::text[] NOT NULL,
	"postal_code_normalization" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"postal_code_label" text DEFAULT 'postal' NOT NULL,
	"subdivision_label" text DEFAULT 'region' NOT NULL,
	"city_label" text DEFAULT 'city' NOT NULL,
	"requires_postal_code" boolean DEFAULT false NOT NULL,
	"requires_subdivision" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"data_version" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "country_alpha3_unique" UNIQUE("alpha3"),
	CONSTRAINT "country_code_format" CHECK ("country"."code" ~ '^[A-Z]{2}$'),
	CONSTRAINT "country_phone_prefix_format" CHECK ("country"."phone_prefix" ~ '^\+\d{1,4}$')
);
--> statement-breakpoint
CREATE TABLE "country_subdivision" (
	"code" text PRIMARY KEY NOT NULL,
	"country_code" char(2) NOT NULL,
	"name" text NOT NULL,
	"local_name" text,
	"localized_names" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"short_code" text,
	"type" text NOT NULL,
	"parent_code" text,
	"postal_code_regex" text,
	"is_selectable" boolean DEFAULT true NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "currency" (
	"code" char(3) PRIMARY KEY NOT NULL,
	"numeric_code" char(3) NOT NULL,
	"name" text NOT NULL,
	"localized_names" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"symbol" text NOT NULL,
	"narrow_symbol" text NOT NULL,
	"decimals" smallint DEFAULT 2 NOT NULL,
	"cash_rounding_increment" numeric(10, 4),
	"format_pattern" text DEFAULT '¤#,##0.00' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "currency_code_format" CHECK ("currency"."code" ~ '^[A-Z]{3}$'),
	CONSTRAINT "currency_decimals_range" CHECK ("currency"."decimals" between 0 and 4)
);
--> statement-breakpoint
ALTER TABLE "country" ADD CONSTRAINT "country_default_currency_currency_code_fk" FOREIGN KEY ("default_currency") REFERENCES "public"."currency"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "country_subdivision" ADD CONSTRAINT "country_subdivision_country_code_country_code_fk" FOREIGN KEY ("country_code") REFERENCES "public"."country"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "country_subdivision" ADD CONSTRAINT "country_subdivision_parent_code_country_subdivision_code_fk" FOREIGN KEY ("parent_code") REFERENCES "public"."country_subdivision"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_subdivision_country" ON "country_subdivision" USING btree ("country_code","sort_order");