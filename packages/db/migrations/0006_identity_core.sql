CREATE TYPE "public"."user_account_date_format" AS ENUM('locale', 'iso', 'us', 'eu');--> statement-breakpoint
CREATE TYPE "public"."user_identity_provider" AS ENUM('credential', 'google', 'github', 'microsoft', 'saml', 'oidc');--> statement-breakpoint
CREATE TYPE "public"."user_session_mfa_method" AS ENUM('totp', 'webauthn', 'recovery_code', 'sms', 'idp', 'passkey');--> statement-breakpoint
CREATE TYPE "public"."user_account_numbering_system" AS ENUM('locale_default', 'latn');--> statement-breakpoint
CREATE TYPE "public"."user_account_platform_role" AS ENUM('none', 'support', 'support_admin', 'platform_admin');--> statement-breakpoint
CREATE TYPE "public"."security_event_actor_type" AS ENUM('user', 'system', 'platform_support', 'scim', 'idp');--> statement-breakpoint
CREATE TYPE "public"."security_event_outcome" AS ENUM('success', 'failure');--> statement-breakpoint
CREATE TYPE "public"."security_event_severity" AS ENUM('info', 'warning', 'critical');--> statement-breakpoint
CREATE TYPE "public"."user_session_auth_method" AS ENUM('password', 'magic_link', 'oauth_google', 'oauth_github', 'oauth_microsoft', 'saml', 'oidc', 'passkey', 'invitation_signup', 'impersonation');--> statement-breakpoint
CREATE TYPE "public"."user_session_revoked_reason" AS ENUM('user_signout', 'user_revoked', 'revoke_all', 'password_changed', 'mfa_reset', 'admin_revoked', 'org_policy', 'account_disabled', 'account_deleted', 'grant_revoked', 'grant_expired', 'scim_deprovisioned', 'evicted');--> statement-breakpoint
CREATE TYPE "public"."user_session_status" AS ENUM('mfa_pending', 'active', 'revoked', 'expired');--> statement-breakpoint
CREATE TYPE "public"."user_account_signup_source" AS ENUM('direct', 'invitation', 'oauth_google', 'oauth_github', 'oauth_microsoft', 'sso_jit', 'scim', 'magic_link');--> statement-breakpoint
CREATE TYPE "public"."user_session_ua_device_type" AS ENUM('desktop', 'mobile', 'tablet', 'cli', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."user_account_status" AS ENUM('pending_verification', 'active', 'disabled', 'deleted');--> statement-breakpoint
CREATE TYPE "public"."user_token_purpose" AS ENUM('email_verification', 'password_reset', 'magic_link', 'email_change', 'email_change_revert', 'account_unlock', 'account_deletion_confirm', 'webauthn_challenge', 'mfa_pending', 'step_up_link');--> statement-breakpoint
CREATE TABLE "security_event" (
	"id" uuid NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_account_id" uuid,
	"email_attempted" "citext",
	"organization_id" uuid,
	"session_id" uuid,
	"type" text NOT NULL,
	"severity" "security_event_severity" DEFAULT 'info' NOT NULL,
	"outcome" "security_event_outcome" DEFAULT 'success' NOT NULL,
	"auth_method" text,
	"failure_code" text,
	"ip" "inet",
	"country" char(2),
	"city" text,
	"user_agent" text,
	"device_id" uuid,
	"actor_type" "security_event_actor_type" DEFAULT 'user' NOT NULL,
	"actor_id" uuid,
	"support_access_grant_id" uuid,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "security_event_id_occurred_at_pk" PRIMARY KEY("id","occurred_at")
) PARTITION BY RANGE ("occurred_at");
--> statement-breakpoint
-- security_event is partitioned monthly (F01 5.9). drizzle-kit cannot express partitions, so they
-- are created here: 36 months from the month of this migration, plus a default partition so an
-- insert never fails. The F01.13 sweeper creates later months ahead of time and drops those past
-- retention. Rows that land in the default partition must be moved before a month is created.
CREATE TABLE "security_event_default" PARTITION OF "security_event" DEFAULT;--> statement-breakpoint
DO $$
DECLARE
  first_month date := '2026-12-01';
  month date;
BEGIN
  FOR i IN 0..35 LOOP
    month := (first_month + make_interval(months => i))::date;
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF security_event FOR VALUES FROM (%L) TO (%L)',
      'security_event_' || to_char(month, 'YYYY_MM'),
      (month::timestamp AT TIME ZONE 'UTC'),
      ((month + interval '1 month')::timestamp AT TIME ZONE 'UTC')
    );
  END LOOP;
END $$;
--> statement-breakpoint
CREATE TABLE "user_account" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" "citext" NOT NULL,
	"email_verified_at" timestamptz,
	"full_name" text,
	"phone" text,
	"avatar_url" text,
	"avatar_storage_key" text,
	"locale" text DEFAULT 'en' NOT NULL,
	"dashboard_language" text DEFAULT 'en' NOT NULL,
	"show_test_languages" boolean DEFAULT false NOT NULL,
	"numbering_system" "user_account_numbering_system" DEFAULT 'locale_default' NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"date_format" "user_account_date_format" DEFAULT 'locale' NOT NULL,
	"status" "user_account_status" DEFAULT 'pending_verification' NOT NULL,
	"status_reason" text,
	"disabled_at" timestamp with time zone,
	"password_set_at" timestamp with time zone,
	"password_history" text[] DEFAULT '{}'::text[] NOT NULL,
	"password_breach_checked_at" timestamp with time zone,
	"must_change_password" boolean DEFAULT false NOT NULL,
	"mfa_enabled" boolean DEFAULT false NOT NULL,
	"mfa_default_factor_id" uuid,
	"failed_login_count" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"last_login_at" timestamp with time zone,
	"last_login_ip" "inet",
	"last_active_at" timestamp with time zone,
	"platform_role" "user_account_platform_role" DEFAULT 'none' NOT NULL,
	"terms_accepted_at" timestamp with time zone,
	"terms_version" text,
	"marketing_opt_in" boolean DEFAULT false NOT NULL,
	"onboarding_completed_at" timestamp with time zone,
	"signup_source" "user_account_signup_source" DEFAULT 'direct' NOT NULL,
	"deletion_requested_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"private_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	"updated_by_type" text,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_identity" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_account_id" uuid NOT NULL,
	"provider" "user_identity_provider" NOT NULL,
	"sso_connection_id" uuid,
	"provider_subject" text NOT NULL,
	"provider_email" "citext",
	"provider_email_verified" boolean DEFAULT false NOT NULL,
	"password_hash" text,
	"profile" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"scim_external_id" text,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	"updated_by_type" text,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_session" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_account_id" uuid NOT NULL,
	"status" "user_session_status" DEFAULT 'active' NOT NULL,
	"token" text NOT NULL,
	"auth_method" "user_session_auth_method" NOT NULL,
	"sso_connection_id" uuid,
	"aal" smallint DEFAULT 1 NOT NULL,
	"mfa_verified_at" timestamp with time zone,
	"mfa_method" "user_session_mfa_method",
	"authenticated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reauthenticated_at" timestamp with time zone,
	"last_refreshed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"idle_timeout_minutes" integer DEFAULT 720 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"is_remembered" boolean DEFAULT true NOT NULL,
	"device_id" uuid NOT NULL,
	"device_name" text,
	"user_agent" text,
	"ua_browser" text,
	"ua_os" text,
	"ua_device_type" "user_session_ua_device_type" DEFAULT 'unknown' NOT NULL,
	"created_ip" "inet" NOT NULL,
	"last_ip" "inet" NOT NULL,
	"last_country" char(2),
	"last_city" text,
	"last_active_at" timestamp with time zone DEFAULT now() NOT NULL,
	"active_organization_id" uuid,
	"impersonator_user_id" uuid,
	"support_access_grant_id" uuid,
	"revoked_at" timestamp with time zone,
	"revoked_reason" "user_session_revoked_reason",
	"revoked_by_type" text,
	"revoked_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_token" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_account_id" uuid,
	"purpose" "user_token_purpose" NOT NULL,
	"token_hash" "bytea" NOT NULL,
	"email" "citext",
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"session_id" uuid,
	"requested_ip" "inet",
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_identity" ADD CONSTRAINT "user_identity_user_account_id_user_account_id_fk" FOREIGN KEY ("user_account_id") REFERENCES "public"."user_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_session" ADD CONSTRAINT "user_session_user_account_id_user_account_id_fk" FOREIGN KEY ("user_account_id") REFERENCES "public"."user_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_token" ADD CONSTRAINT "user_token_user_account_id_user_account_id_fk" FOREIGN KEY ("user_account_id") REFERENCES "public"."user_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_token" ADD CONSTRAINT "user_token_session_id_user_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."user_session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_security_event_user" ON "security_event" USING btree ("user_account_id","occurred_at" DESC);--> statement-breakpoint
CREATE INDEX "ix_security_event_org" ON "security_event" USING btree ("organization_id","occurred_at" DESC);--> statement-breakpoint
CREATE INDEX "ix_security_event_ip" ON "security_event" USING btree ("ip","occurred_at" DESC);--> statement-breakpoint
CREATE INDEX "ix_security_event_type" ON "security_event" USING btree ("type","occurred_at" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "ux_user_account_email" ON "user_account" USING btree ("email") WHERE "user_account"."status" <> 'deleted';--> statement-breakpoint
CREATE INDEX "ix_user_account_status" ON "user_account" USING btree ("status");--> statement-breakpoint
CREATE INDEX "ix_user_account_deletion" ON "user_account" USING btree ("deletion_requested_at") WHERE "user_account"."deletion_requested_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_user_account_platform_role" ON "user_account" USING btree ("platform_role") WHERE "user_account"."platform_role" <> 'none';--> statement-breakpoint
CREATE UNIQUE INDEX "ux_user_identity_subject" ON "user_identity" USING btree ("provider",coalesce("sso_connection_id", '00000000-0000-0000-0000-000000000000'::uuid),"provider_subject");--> statement-breakpoint
CREATE INDEX "ix_user_identity_user" ON "user_identity" USING btree ("user_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_user_identity_user_provider" ON "user_identity" USING btree ("user_account_id","provider") WHERE "user_identity"."provider" IN ('credential', 'google', 'github', 'microsoft');--> statement-breakpoint
CREATE UNIQUE INDEX "ux_user_identity_user_connection" ON "user_identity" USING btree ("user_account_id","sso_connection_id") WHERE "user_identity"."sso_connection_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_user_session_user_status" ON "user_session" USING btree ("user_account_id","status","last_active_at" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "ux_user_session_token" ON "user_session" USING btree ("token");--> statement-breakpoint
CREATE INDEX "ix_user_session_device" ON "user_session" USING btree ("user_account_id","device_id");--> statement-breakpoint
CREATE INDEX "ix_user_session_grant" ON "user_session" USING btree ("support_access_grant_id") WHERE "user_session"."support_access_grant_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_user_session_expiry" ON "user_session" USING btree ("status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_user_token_hash" ON "user_token" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "ix_user_token_user_purpose" ON "user_token" USING btree ("user_account_id","purpose","created_at" DESC);--> statement-breakpoint
CREATE INDEX "ix_user_token_expiry" ON "user_token" USING btree ("expires_at");