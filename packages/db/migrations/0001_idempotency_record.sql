CREATE TABLE "idempotency_record" (
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"environment_id" uuid,
	"credential_fingerprint" text NOT NULL,
	"key" text NOT NULL,
	"operation" text NOT NULL,
	"request_hash" "bytea" NOT NULL,
	"status" text DEFAULT 'in_progress' NOT NULL,
	"locked_until" timestamp with time zone DEFAULT now() + interval '60 seconds' NOT NULL,
	"response_status" smallint,
	"response_body" "bytea",
	"resource_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone DEFAULT now() + interval '24 hours' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "idempotency_record" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "idempotency_record_pk" ON "idempotency_record" USING btree ("organization_id",coalesce("environment_id", '00000000-0000-0000-0000-000000000000'::uuid),"credential_fingerprint","key");--> statement-breakpoint
CREATE INDEX "idempotency_record_expires_idx" ON "idempotency_record" USING btree ("expires_at");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "idempotency_record" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));