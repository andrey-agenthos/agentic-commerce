CREATE TABLE "customer_account_settings" (
	"environment_id" uuid PRIMARY KEY DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"password_login_enabled" boolean DEFAULT true NOT NULL,
	"password_min_length" smallint DEFAULT 8 NOT NULL,
	"password_check_breached" boolean DEFAULT true NOT NULL,
	"require_email_confirmation" boolean DEFAULT true NOT NULL,
	"allow_login_without_confirmation" boolean DEFAULT true NOT NULL,
	"create_guest_profiles" boolean DEFAULT true NOT NULL,
	"guest_claim_mode" text DEFAULT 'on_confirmation' NOT NULL,
	"session_ttl_days" integer DEFAULT 30 NOT NULL,
	"session_absolute_days" integer DEFAULT 90 NOT NULL,
	"session_ttl_without_remember_hours" integer DEFAULT 24 NOT NULL,
	"lockout_threshold" smallint DEFAULT 10 NOT NULL,
	"lockout_minutes" smallint DEFAULT 15 NOT NULL,
	"allowed_redirect_urls" text[] DEFAULT '{}'::text[] NOT NULL,
	"account_deletion_path" text DEFAULT '/account/delete/confirm' NOT NULL,
	"account_deletion_grace_days" smallint DEFAULT 14 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_type" text,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "cas_password_min_length" CHECK ("customer_account_settings"."password_min_length" BETWEEN 8 AND 64),
	CONSTRAINT "cas_guest_claim_mode_valid" CHECK ("customer_account_settings"."guest_claim_mode" IN ('on_confirmation','disabled')),
	CONSTRAINT "cas_session_ttl_days" CHECK ("customer_account_settings"."session_ttl_days" BETWEEN 1 AND 90),
	CONSTRAINT "cas_session_absolute_days" CHECK ("customer_account_settings"."session_absolute_days" >= "customer_account_settings"."session_ttl_days" AND "customer_account_settings"."session_absolute_days" <= 365),
	CONSTRAINT "cas_session_ttl_without_remember" CHECK ("customer_account_settings"."session_ttl_without_remember_hours" BETWEEN 1 AND 168),
	CONSTRAINT "cas_lockout_threshold" CHECK ("customer_account_settings"."lockout_threshold" BETWEEN 3 AND 50),
	CONSTRAINT "cas_lockout_minutes" CHECK ("customer_account_settings"."lockout_minutes" BETWEEN 1 AND 1440),
	CONSTRAINT "cas_redirect_urls_limit" CHECK (cardinality("customer_account_settings"."allowed_redirect_urls") <= 50),
	CONSTRAINT "cas_deletion_grace_days" CHECK ("customer_account_settings"."account_deletion_grace_days" BETWEEN 0 AND 90)
);
--> statement-breakpoint
ALTER TABLE "customer_account_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "customer_identity" (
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
	"customer_login_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"provider_key" text,
	"provider_subject" text NOT NULL,
	"email" "citext",
	"email_verified" boolean DEFAULT false NOT NULL,
	"profile" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_private_relay_email" boolean DEFAULT false NOT NULL,
	"password_hash" text,
	"password_algo" text,
	"password_changed_at" timestamp with time zone,
	"must_change_password" boolean DEFAULT false NOT NULL,
	"last_login_at" timestamp with time zone,
	CONSTRAINT "customer_identity_provider_valid" CHECK ("customer_identity"."provider" IN ('credential','google','apple','facebook','oidc')),
	CONSTRAINT "customer_identity_password_algo_valid" CHECK ("customer_identity"."password_algo" IS NULL OR "customer_identity"."password_algo" IN ('argon2id','bcrypt','pbkdf2_sha256','pbkdf2_sha512','scrypt','sha512_crypt'))
);
--> statement-breakpoint
ALTER TABLE "customer_identity" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "customer_login" (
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
	"customer_id" uuid NOT NULL,
	"email" "citext" NOT NULL,
	"is_email_confirmed" boolean DEFAULT false NOT NULL,
	"name" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "customer_login" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "customer_session" (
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
	"customer_login_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"kind" text DEFAULT 'standard' NOT NULL,
	"auth_method" text NOT NULL,
	"identity_provider_key" text,
	"token" text NOT NULL,
	"remember_me" boolean DEFAULT true NOT NULL,
	"channel_id" uuid,
	"ip_address" text,
	"last_ip_address" text,
	"user_agent" text,
	"device_label" text,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"absolute_expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	"impersonator_user_id" uuid,
	"impersonation_reason" text,
	CONSTRAINT "customer_session_kind_valid" CHECK ("customer_session"."kind" IN ('standard','impersonation')),
	CONSTRAINT "customer_session_impersonation" CHECK (("customer_session"."kind" = 'impersonation') = ("customer_session"."impersonator_user_id" IS NOT NULL)),
	CONSTRAINT "customer_session_user_agent_length" CHECK (char_length("customer_session"."user_agent") <= 512)
);
--> statement-breakpoint
ALTER TABLE "customer_session" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "customer_token" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"customer_id" uuid,
	"kind" text NOT NULL,
	"token_hash" "bytea",
	"code_hash" "bytea",
	"target" "citext" NOT NULL,
	"new_email" "citext",
	"redirect_url" text,
	"channel_id" uuid,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"invalidated_at" timestamp with time zone,
	"requested_ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_token_kind_valid" CHECK ("customer_token"."kind" IN ('email_confirmation','password_reset','set_password','magic_link','email_otp','sms_otp','email_change','account_deletion')),
	CONSTRAINT "customer_token_new_email" CHECK (("customer_token"."kind" = 'email_change') = ("customer_token"."new_email" IS NOT NULL)),
	CONSTRAINT "customer_token_attempts" CHECK ("customer_token"."attempts" BETWEEN 0 AND 5)
);
--> statement-breakpoint
ALTER TABLE "customer_token" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "customer_group" (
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
	"slug" text NOT NULL,
	"description" text,
	"kind" text DEFAULT 'static' NOT NULL,
	"rules" jsonb,
	"status" text DEFAULT 'active' NOT NULL,
	"color" text,
	"auto_assign_on_signup" boolean DEFAULT false NOT NULL,
	"is_storefront_visible" boolean DEFAULT false NOT NULL,
	"member_count" integer DEFAULT 0 NOT NULL,
	"recompute_status" text DEFAULT 'idle' NOT NULL,
	"recompute_due_at" timestamp with time zone,
	"recompute_attempts" smallint DEFAULT 0 NOT NULL,
	"last_recomputed_at" timestamp with time zone,
	"last_recompute_error" text,
	"rules_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "customer_group_name_length" CHECK (char_length("customer_group"."name") BETWEEN 1 AND 100),
	CONSTRAINT "customer_group_description_length" CHECK ("customer_group"."description" IS NULL OR char_length("customer_group"."description") <= 1000),
	CONSTRAINT "customer_group_kind_valid" CHECK ("customer_group"."kind" IN ('static','rule_based')),
	CONSTRAINT "customer_group_status_valid" CHECK ("customer_group"."status" IN ('active','archived')),
	CONSTRAINT "customer_group_recompute_status_valid" CHECK ("customer_group"."recompute_status" IN ('idle','queued','running','failed')),
	CONSTRAINT "customer_group_color" CHECK ("customer_group"."color" IS NULL OR "customer_group"."color" ~ '^#[0-9a-f]{6}$'),
	CONSTRAINT "customer_group_rules_iff_rule_based" CHECK (("customer_group"."kind" = 'rule_based') = ("customer_group"."rules" IS NOT NULL)),
	CONSTRAINT "customer_group_auto_assign_static" CHECK (NOT "customer_group"."auto_assign_on_signup" OR "customer_group"."kind" = 'static')
);
--> statement-breakpoint
ALTER TABLE "customer_group" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "customer_group_member" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"customer_group_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"source" text NOT NULL,
	"rules_version" integer,
	"valid_until" timestamp with time zone,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"added_by_type" text,
	"added_by_id" uuid,
	CONSTRAINT "customer_group_member_environment_id_customer_group_id_customer_id_pk" PRIMARY KEY("environment_id","customer_group_id","customer_id"),
	CONSTRAINT "customer_group_member_source_valid" CHECK ("customer_group_member"."source" IN ('manual','rule','import','api','signup_default','merge'))
);
--> statement-breakpoint
ALTER TABLE "customer_group_member" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_account_settings" ADD CONSTRAINT "customer_account_settings_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_identity" ADD CONSTRAINT "customer_identity_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_identity" ADD CONSTRAINT "customer_identity_customer_login_id_customer_login_id_fk" FOREIGN KEY ("customer_login_id") REFERENCES "public"."customer_login"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_login" ADD CONSTRAINT "customer_login_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_login" ADD CONSTRAINT "customer_login_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_session" ADD CONSTRAINT "customer_session_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_session" ADD CONSTRAINT "customer_session_customer_login_id_customer_login_id_fk" FOREIGN KEY ("customer_login_id") REFERENCES "public"."customer_login"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_session" ADD CONSTRAINT "customer_session_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_session" ADD CONSTRAINT "customer_session_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_token" ADD CONSTRAINT "customer_token_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_token" ADD CONSTRAINT "customer_token_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_token" ADD CONSTRAINT "customer_token_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_group" ADD CONSTRAINT "customer_group_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_group_member" ADD CONSTRAINT "customer_group_member_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_group_member" ADD CONSTRAINT "customer_group_member_customer_group_id_customer_group_id_fk" FOREIGN KEY ("customer_group_id") REFERENCES "public"."customer_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_group_member" ADD CONSTRAINT "customer_group_member_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_customer_identity_credential" ON "customer_identity" USING btree ("environment_id","customer_login_id") WHERE "customer_identity"."provider" = 'credential';--> statement-breakpoint
CREATE UNIQUE INDEX "ux_customer_identity_subject" ON "customer_identity" USING btree ("environment_id","provider_key","provider_subject") WHERE "customer_identity"."provider_key" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_customer_identity_login_provider" ON "customer_identity" USING btree ("environment_id","customer_login_id","provider_key") WHERE "customer_identity"."provider_key" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_customer_login_email" ON "customer_login" USING btree ("environment_id","email");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_customer_login_customer" ON "customer_login" USING btree ("environment_id","customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_customer_session_token" ON "customer_session" USING btree ("token");--> statement-breakpoint
CREATE INDEX "ix_customer_session_customer" ON "customer_session" USING btree ("environment_id","customer_id","revoked_at");--> statement-breakpoint
CREATE INDEX "ix_customer_session_expiry" ON "customer_session" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_customer_token_hash" ON "customer_token" USING btree ("token_hash") WHERE "customer_token"."token_hash" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_customer_token_target" ON "customer_token" USING btree ("environment_id","kind","target","created_at" DESC);--> statement-breakpoint
CREATE INDEX "ix_customer_token_expiry" ON "customer_token" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_customer_group_slug" ON "customer_group" USING btree ("environment_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_customer_group_name" ON "customer_group" USING btree ("environment_id",lower("name"));--> statement-breakpoint
CREATE INDEX "ix_customer_group_recompute" ON "customer_group" USING btree ("recompute_status") WHERE "customer_group"."recompute_status" in ('queued','failed');--> statement-breakpoint
CREATE INDEX "ix_cgm_customer" ON "customer_group_member" USING btree ("environment_id","customer_id");--> statement-breakpoint
ALTER TABLE "price_list_assignment" ADD CONSTRAINT "price_list_assignment_customer_group_id_customer_group_id_fk" FOREIGN KEY ("customer_group_id") REFERENCES "public"."customer_group"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_account_settings" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_identity" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_login" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_session" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_token" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_group" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_group_member" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));