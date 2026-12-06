CREATE TYPE "public"."user_mfa_factor_status" AS ENUM('pending', 'active', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."user_mfa_factor_type" AS ENUM('totp', 'webauthn', 'sms');--> statement-breakpoint
CREATE TYPE "public"."user_mfa_factor_totp_algorithm" AS ENUM('sha1', 'sha256');--> statement-breakpoint
ALTER TYPE "public"."user_token_purpose" ADD VALUE 'email_otp';--> statement-breakpoint
CREATE TABLE "user_mfa_factor" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_account_id" uuid NOT NULL,
	"type" "user_mfa_factor_type" NOT NULL,
	"status" "user_mfa_factor_status" DEFAULT 'pending' NOT NULL,
	"name" text NOT NULL,
	"totp_secret_ref" text,
	"totp_algorithm" "user_mfa_factor_totp_algorithm",
	"totp_digits" smallint,
	"totp_period_seconds" smallint,
	"totp_last_used_step" bigint,
	"webauthn_credential_id" "bytea",
	"webauthn_public_key" "bytea",
	"webauthn_sign_count" bigint,
	"webauthn_aaguid" uuid,
	"webauthn_transports" text[],
	"webauthn_backup_eligible" boolean,
	"webauthn_backed_up" boolean,
	"webauthn_user_handle" "bytea",
	"is_passwordless" boolean DEFAULT false NOT NULL,
	"sms_phone" text,
	"last_used_at" timestamp with time zone,
	"last_used_ip" "inet",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	"updated_by_type" text,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "user_mfa_factor_shape" CHECK (("user_mfa_factor"."type" = 'totp') = ("user_mfa_factor"."totp_secret_ref" IS NOT NULL) AND ("user_mfa_factor"."type" = 'webauthn') = ("user_mfa_factor"."webauthn_credential_id" IS NOT NULL) AND ("user_mfa_factor"."type" = 'sms') = ("user_mfa_factor"."sms_phone" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "user_recovery_code" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_account_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"used_at" timestamp with time zone,
	"used_ip" "inet",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_mfa_factor" ADD CONSTRAINT "user_mfa_factor_user_account_id_user_account_id_fk" FOREIGN KEY ("user_account_id") REFERENCES "public"."user_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_recovery_code" ADD CONSTRAINT "user_recovery_code_user_account_id_user_account_id_fk" FOREIGN KEY ("user_account_id") REFERENCES "public"."user_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_user_mfa_factor_user" ON "user_mfa_factor" USING btree ("user_account_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_user_mfa_factor_cred" ON "user_mfa_factor" USING btree ("webauthn_credential_id") WHERE "user_mfa_factor"."webauthn_credential_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_user_mfa_factor_one_totp" ON "user_mfa_factor" USING btree ("user_account_id") WHERE "user_mfa_factor"."type" = 'totp' AND "user_mfa_factor"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "ux_user_mfa_factor_one_sms" ON "user_mfa_factor" USING btree ("user_account_id") WHERE "user_mfa_factor"."type" = 'sms' AND "user_mfa_factor"."status" = 'active';--> statement-breakpoint
CREATE INDEX "ix_user_recovery_code_user" ON "user_recovery_code" USING btree ("user_account_id","used_at");
--> statement-breakpoint
-- F01.5: the preferred factor of a user (F01 §5.1). Added by hand: a circular reference between
-- user_account and user_mfa_factor cannot be written in the drizzle schema of two files.
ALTER TABLE "user_account" ADD CONSTRAINT "user_account_mfa_default_factor_id_fk" FOREIGN KEY ("mfa_default_factor_id") REFERENCES "public"."user_mfa_factor"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
-- F01.7 `me.get` shows what each of the user's organizations requires of them (§8.12 step 5), which
-- needs the join date for the MFA grace period; no organization scope exists yet (06 TN-09).
CREATE FUNCTION scope_resolution.member_security_of_user(p_user_id uuid)
RETURNS TABLE (organization_id uuid, member_id uuid, status text, joined_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT m.organization_id, m.id, m.status, m.joined_at
  FROM public.organization_member m
  WHERE m.user_account_id = p_user_id
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.member_security_of_user(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.member_security_of_user(uuid) TO commerce_app;
