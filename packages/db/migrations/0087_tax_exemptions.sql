CREATE TABLE "tax_exemption" (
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
	"subject_type" text NOT NULL,
	"customer_id" uuid,
	"customer_group_id" uuid,
	"kind" text DEFAULT 'exempt' NOT NULL,
	"reason" text NOT NULL,
	"reason_note" text,
	"certificate_number" text,
	"certificate_asset_id" uuid,
	"issuing_country" char(2),
	"issuing_subdivision" text,
	"countries" char(2)[] DEFAULT '{}' NOT NULL,
	"subdivisions" text[] DEFAULT '{}' NOT NULL,
	"tax_class_ids" uuid[] DEFAULT '{}' NOT NULL,
	"applies_to_shipping" boolean DEFAULT true NOT NULL,
	"valid_from" date DEFAULT current_date NOT NULL,
	"valid_until" date,
	"status" text DEFAULT 'active' NOT NULL,
	"tax_app_exemption_code" text,
	"reviewed_by_type" text,
	"reviewed_by_id" uuid,
	"reviewed_at" timestamp with time zone,
	"rejection_reason" text,
	CONSTRAINT "tax_exemption_subject_enum" CHECK ("tax_exemption"."subject_type" IN ('customer', 'customer_group')),
	CONSTRAINT "tax_exemption_kind_enum" CHECK ("tax_exemption"."kind" IN ('exempt', 'reverse_charge')),
	CONSTRAINT "tax_exemption_reason_enum" CHECK ("tax_exemption"."reason" IN ('resale', 'nonprofit', 'government', 'diplomatic', 'education', 'medical', 'agricultural', 'manufacturing', 'export', 'b2b_verified', 'other')),
	CONSTRAINT "tax_exemption_status_enum" CHECK ("tax_exemption"."status" IN ('pending_review', 'active', 'rejected', 'revoked', 'expired')),
	CONSTRAINT "tax_exemption_subject" CHECK (("tax_exemption"."subject_type" = 'customer' and "tax_exemption"."customer_id" is not null and "tax_exemption"."customer_group_id" is null)
        or ("tax_exemption"."subject_type" = 'customer_group' and "tax_exemption"."customer_group_id" is not null and "tax_exemption"."customer_id" is null)),
	CONSTRAINT "tax_exemption_reason_note" CHECK ("tax_exemption"."reason" <> 'other' or "tax_exemption"."reason_note" is not null),
	CONSTRAINT "tax_exemption_reason_note_length" CHECK (char_length("tax_exemption"."reason_note") <= 500),
	CONSTRAINT "tax_exemption_certificate_length" CHECK (char_length("tax_exemption"."certificate_number") <= 64),
	CONSTRAINT "tax_exemption_app_code_length" CHECK (char_length("tax_exemption"."tax_app_exemption_code") <= 32),
	CONSTRAINT "tax_exemption_rejection_length" CHECK (char_length("tax_exemption"."rejection_reason") <= 500),
	CONSTRAINT "tax_exemption_validity" CHECK ("tax_exemption"."valid_until" is null or "tax_exemption"."valid_until" >= "tax_exemption"."valid_from")
);
--> statement-breakpoint
ALTER TABLE "tax_exemption" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tax_exemption" ADD CONSTRAINT "tax_exemption_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_exemption" ADD CONSTRAINT "tax_exemption_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_exemption" ADD CONSTRAINT "tax_exemption_customer_group_id_customer_group_id_fk" FOREIGN KEY ("customer_group_id") REFERENCES "public"."customer_group"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_exemption" ADD CONSTRAINT "tax_exemption_issuing_country_country_code_fk" FOREIGN KEY ("issuing_country") REFERENCES "public"."country"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_txe_customer" ON "tax_exemption" USING btree ("environment_id","customer_id","status");--> statement-breakpoint
CREATE INDEX "ix_txe_group" ON "tax_exemption" USING btree ("environment_id","customer_group_id","status");--> statement-breakpoint
CREATE INDEX "ix_txe_expiry" ON "tax_exemption" USING btree ("environment_id","status","valid_until");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tax_exemption" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));