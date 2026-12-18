CREATE TABLE "vat_number_validation" (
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
	"vat_id" text NOT NULL,
	"country_prefix" char(2) NOT NULL,
	"status" text NOT NULL,
	"registered_name" text,
	"registered_address" text,
	"consultation_number" text,
	"requester_vat_id" text,
	"source" text DEFAULT 'vies' NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"note" text,
	"checked_by_type" text,
	"checked_by_id" uuid,
	"context" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "vat_number_validation_status_enum" CHECK ("vat_number_validation"."status" IN ('valid', 'invalid', 'format_invalid', 'unavailable', 'error')),
	CONSTRAINT "vat_number_validation_source_enum" CHECK ("vat_number_validation"."source" IN ('vies', 'hmrc', 'ch_uid', 'tax_app', 'format_only', 'manual')),
	CONSTRAINT "vat_number_validation_note_length" CHECK (char_length("vat_number_validation"."note") <= 500),
	CONSTRAINT "vat_number_validation_vat_id_length" CHECK (char_length("vat_number_validation"."vat_id") between 3 and 20)
);
--> statement-breakpoint
ALTER TABLE "vat_number_validation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "vat_number_validation" ADD CONSTRAINT "vat_number_validation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_vnv_lookup" ON "vat_number_validation" USING btree ("environment_id","vat_id","checked_at" desc);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "vat_number_validation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));