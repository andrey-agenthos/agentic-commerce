CREATE TABLE "referral_invitation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"referral_program_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"email_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "referral_invitation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_login" ADD COLUMN "pending_referral" jsonb;--> statement-breakpoint
ALTER TABLE "referral" ADD COLUMN "referrer_voucher_code" text;--> statement-breakpoint
ALTER TABLE "referral_invitation" ADD CONSTRAINT "referral_invitation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_invitation" ADD CONSTRAINT "referral_invitation_referral_program_id_referral_program_id_fk" FOREIGN KEY ("referral_program_id") REFERENCES "public"."referral_program"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_invitation" ADD CONSTRAINT "referral_invitation_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "referral_invitation_customer" ON "referral_invitation" USING btree ("environment_id","customer_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "referral_invitation_email" ON "referral_invitation" USING btree ("environment_id","email_hash","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "referral_invitation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));