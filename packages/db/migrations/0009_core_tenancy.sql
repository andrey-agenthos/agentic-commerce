CREATE TABLE "environment" (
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
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"previous_slug" text,
	"previous_slug_expires_at" timestamp with time zone,
	"type" text NOT NULL,
	"region_code" text NOT NULL,
	"data_plane_cell" text DEFAULT 'primary' NOT NULL,
	"status" text DEFAULT 'provisioning' NOT NULL,
	"status_reason" text DEFAULT 'none' NOT NULL,
	"status_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status_before_suspension" text,
	"maintenance_message" text,
	"maintenance_started_at" timestamp with time zone,
	"maintenance_expected_end_at" timestamp with time zone,
	"is_storefront_traffic_allowed" boolean DEFAULT true NOT NULL,
	"platform_version" text NOT NULL,
	"target_platform_version" text,
	"release_channel" text DEFAULT 'stable' NOT NULL,
	"auto_upgrade_minor" boolean DEFAULT false NOT NULL,
	"maintenance_window" jsonb DEFAULT '{"day_of_week":"sun","start_time_utc":"02:00","duration_minutes":120}'::jsonb NOT NULL,
	"color" text,
	"description" text,
	"cloned_from_environment_id" uuid,
	"created_from_snapshot_id" uuid,
	"has_live_transactions" boolean DEFAULT false NOT NULL,
	"last_admin_activity_at" timestamp with time zone,
	"last_order_at" timestamp with time zone,
	"deletion_requested_at" timestamp with time zone,
	"deletion_requested_by_type" text,
	"deletion_requested_by_id" uuid,
	"scheduled_deletion_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"provisioned_at" timestamp with time zone,
	CONSTRAINT "environment_name_length" CHECK (char_length(btrim("environment"."name")) between 2 and 64),
	CONSTRAINT "environment_slug_format" CHECK ("environment"."status" = 'deleted' or ("environment"."slug" ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' and char_length("environment"."slug") between 3 and 40)),
	CONSTRAINT "environment_color_format" CHECK ("environment"."color" is null or "environment"."color" ~ '^#[0-9a-f]{6}$'),
	CONSTRAINT "environment_description_length" CHECK (char_length("environment"."description") <= 500),
	CONSTRAINT "environment_maintenance_message_length" CHECK (char_length("environment"."maintenance_message") <= 500),
	CONSTRAINT "environment_early_access_non_production" CHECK ("environment"."release_channel" = 'stable' or "environment"."type" <> 'production'),
	CONSTRAINT "environment_maintenance_window_shape" CHECK ("environment"."maintenance_window"->>'day_of_week' in ('mon','tue','wed','thu','fri','sat','sun')
        and "environment"."maintenance_window"->>'start_time_utc' ~ '^([01][0-9]|2[0-3]):(00|15|30|45)$'
        and jsonb_typeof("environment"."maintenance_window"->'duration_minutes') = 'number'
        and ("environment"."maintenance_window"->>'duration_minutes')::numeric between 60 and 480
        and ("environment"."maintenance_window"->>'duration_minutes')::numeric % 30 = 0),
	CONSTRAINT "environment_type_enum" CHECK ("environment"."type" IN ('production', 'staging', 'development', 'sandbox')),
	CONSTRAINT "environment_status_enum" CHECK ("environment"."status" IN ('provisioning', 'active', 'maintenance', 'suspended', 'pending_deletion', 'deleting', 'deleted', 'failed')),
	CONSTRAINT "environment_status_reason_enum" CHECK ("environment"."status_reason" IN ('none', 'manual', 'platform_upgrade', 'platform_operation', 'billing', 'inactivity', 'abuse', 'org_deletion', 'store_deletion', 'user_request', 'provisioning_error')),
	CONSTRAINT "environment_release_channel_enum" CHECK ("environment"."release_channel" IN ('stable', 'early_access')),
	CONSTRAINT "environment_status_before_suspension_enum" CHECK (coalesce("environment"."status_before_suspension", 'active') IN ('active', 'maintenance'))
);
--> statement-breakpoint
ALTER TABLE "environment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "organization" (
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
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"logo_storage_key" text,
	"primary_email" "citext" NOT NULL,
	"primary_email_verified_at" timestamp with time zone,
	"default_region_code" text NOT NULL,
	"default_ui_language" text DEFAULT 'en' NOT NULL,
	"home_region_code" text NOT NULL,
	"website_url" text,
	"company_size" text,
	"industry" text,
	"status" text DEFAULT 'active' NOT NULL,
	"status_reason" text DEFAULT 'none' NOT NULL,
	"status_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status_before_deletion" text,
	"mfa_required" boolean DEFAULT false NOT NULL,
	"mfa_required_since" timestamp with time zone,
	"mfa_grace_period_days" integer DEFAULT 7 NOT NULL,
	"mfa_allowed_methods" text[] DEFAULT '{totp,webauthn}'::text[] NOT NULL,
	"session_idle_timeout_minutes" integer,
	"session_absolute_lifetime_hours" integer,
	"ip_allowlist" text[] DEFAULT '{}'::text[] NOT NULL,
	"allowed_email_domains" text[] DEFAULT '{}'::text[] NOT NULL,
	"support_access_enabled" boolean DEFAULT true NOT NULL,
	"ownership_transfer_to_member_id" uuid,
	"ownership_transfer_requested_by" uuid,
	"ownership_transfer_expires_at" timestamp with time zone,
	"ownership_transfer_demote_to_role_id" uuid,
	"ownership_transfer_token_hash" "bytea",
	"deletion_requested_at" timestamp with time zone,
	"deletion_requested_by" uuid,
	"deletion_reason" text,
	"scheduled_deletion_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"last_activity_at" timestamp with time zone,
	CONSTRAINT "organization_name_length" CHECK (char_length(btrim("organization"."name")) between 2 and 80),
	CONSTRAINT "organization_slug_format" CHECK ("organization"."status" = 'deleted' or ("organization"."slug" ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' and char_length("organization"."slug") between 3 and 48)),
	CONSTRAINT "organization_mfa_grace_range" CHECK ("organization"."mfa_grace_period_days" between 0 and 30),
	CONSTRAINT "organization_mfa_methods" CHECK ("organization"."mfa_allowed_methods" <@ array['totp','webauthn']::text[] and cardinality("organization"."mfa_allowed_methods") > 0),
	CONSTRAINT "organization_idle_timeout_range" CHECK ("organization"."session_idle_timeout_minutes" is null or "organization"."session_idle_timeout_minutes" between 15 and 10080),
	CONSTRAINT "organization_absolute_lifetime_range" CHECK ("organization"."session_absolute_lifetime_hours" is null or "organization"."session_absolute_lifetime_hours" between 1 and 2160),
	CONSTRAINT "organization_ip_allowlist_size" CHECK (cardinality("organization"."ip_allowlist") <= 100),
	CONSTRAINT "organization_allowed_email_domains_size" CHECK (cardinality("organization"."allowed_email_domains") <= 50),
	CONSTRAINT "organization_website_https" CHECK ("organization"."website_url" is null or ("organization"."website_url" ~ '^https://' and char_length("organization"."website_url") <= 255)),
	CONSTRAINT "organization_industry_length" CHECK (char_length("organization"."industry") <= 64),
	CONSTRAINT "organization_deletion_reason_length" CHECK (char_length("organization"."deletion_reason") <= 500),
	CONSTRAINT "organization_status_enum" CHECK ("organization"."status" IN ('active', 'read_only', 'suspended', 'pending_deletion', 'deleted')),
	CONSTRAINT "organization_status_reason_enum" CHECK ("organization"."status_reason" IN ('none', 'billing_past_due', 'billing_unpaid', 'trial_expired', 'plan_limits_exceeded', 'abuse', 'inactivity', 'owner_request', 'platform')),
	CONSTRAINT "organization_status_before_deletion_enum" CHECK (coalesce("organization"."status_before_deletion", 'active') IN ('active', 'read_only', 'suspended', 'pending_deletion', 'deleted')),
	CONSTRAINT "organization_company_size_enum" CHECK (coalesce("organization"."company_size", '1') IN ('1', '2_10', '11_50', '51_200', '201_1000', '1000_plus'))
);
--> statement-breakpoint
CREATE TABLE "organization_member" (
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
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"user_account_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"source" text NOT NULL,
	"invitation_id" uuid,
	"scim_external_id" text,
	"invited_by_user_id" uuid,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_active_at" timestamp with time zone,
	"suspended_at" timestamp with time zone,
	"suspended_by_type" text,
	"suspended_by_id" uuid,
	"suspended_reason" text,
	"title" text,
	"note" text,
	CONSTRAINT "organization_member_scim_length" CHECK (char_length("organization_member"."scim_external_id") <= 255),
	CONSTRAINT "organization_member_reason_length" CHECK (char_length("organization_member"."suspended_reason") <= 500),
	CONSTRAINT "organization_member_title_length" CHECK (char_length("organization_member"."title") <= 100),
	CONSTRAINT "organization_member_note_length" CHECK (char_length("organization_member"."note") <= 1000),
	CONSTRAINT "organization_member_status_enum" CHECK ("organization_member"."status" IN ('active', 'suspended')),
	CONSTRAINT "organization_member_source_enum" CHECK ("organization_member"."source" IN ('owner_bootstrap', 'invitation', 'jit', 'scim', 'platform'))
);
--> statement-breakpoint
ALTER TABLE "organization_member" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "platform_release" (
	"id" uuid PRIMARY KEY NOT NULL,
	"version" text NOT NULL,
	"kind" text NOT NULL,
	"channel" text DEFAULT 'stable' NOT NULL,
	"status" text DEFAULT 'preview' NOT NULL,
	"released_at" timestamp with time zone,
	"deprecated_at" timestamp with time zone,
	"end_of_life_at" timestamp with time zone,
	"min_upgrade_from" text,
	"has_breaking_changes" boolean DEFAULT false NOT NULL,
	"expected_downtime_seconds" integer DEFAULT 0 NOT NULL,
	"release_notes_url" text,
	"highlights" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_security_release" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_release_version_unique" UNIQUE("version"),
	CONSTRAINT "platform_release_version_semver" CHECK ("platform_release"."version" ~ '^\d+\.\d+\.\d+$'),
	CONSTRAINT "platform_release_min_upgrade_semver" CHECK ("platform_release"."min_upgrade_from" is null or "platform_release"."min_upgrade_from" ~ '^\d+\.\d+\.\d+$'),
	CONSTRAINT "platform_release_downtime_range" CHECK ("platform_release"."expected_downtime_seconds" between 0 and 900),
	CONSTRAINT "platform_release_eol_after_deprecation" CHECK ("platform_release"."end_of_life_at" is null or "platform_release"."deprecated_at" is null or "platform_release"."end_of_life_at" >= "platform_release"."deprecated_at" + interval '90 days'),
	CONSTRAINT "platform_release_kind_enum" CHECK ("platform_release"."kind" IN ('major', 'minor', 'patch')),
	CONSTRAINT "platform_release_channel_enum" CHECK ("platform_release"."channel" IN ('stable', 'early_access')),
	CONSTRAINT "platform_release_status_enum" CHECK ("platform_release"."status" IN ('preview', 'available', 'deprecated', 'end_of_life', 'withdrawn'))
);
--> statement-breakpoint
CREATE TABLE "region" (
	"code" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"jurisdiction" text NOT NULL,
	"cloud_location" text NOT NULL,
	"dr_region_code" text,
	"status" text DEFAULT 'available' NOT NULL,
	"is_standard" boolean DEFAULT false NOT NULL,
	"supports_types" text[] DEFAULT '{production,staging,development,sandbox}'::text[] NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "region_code_format" CHECK ("region"."code" ~ '^[a-z]{2,6}-[a-z]+(-\d)?$'),
	CONSTRAINT "region_jurisdiction_enum" CHECK ("region"."jurisdiction" IN ('EU', 'US', 'UK', 'APAC', 'CA', 'AU')),
	CONSTRAINT "region_status_enum" CHECK ("region"."status" IN ('available', 'limited', 'deprecated', 'unavailable'))
);
--> statement-breakpoint
CREATE TABLE "store" (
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
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text,
	"logo_storage_key" text,
	"color" text,
	"default_region_code" text NOT NULL,
	"production_environment_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"deletion_requested_at" timestamp with time zone,
	"scheduled_deletion_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"sort" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "store_slug_format" CHECK ("store"."status" = 'deleted' or ("store"."slug" ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' and char_length("store"."slug") between 2 and 40)),
	CONSTRAINT "store_name_length" CHECK (char_length(btrim("store"."name")) between 2 and 80),
	CONSTRAINT "store_description_length" CHECK (char_length("store"."description") <= 500),
	CONSTRAINT "store_color_format" CHECK ("store"."color" is null or "store"."color" ~ '^#[0-9a-f]{6}$'),
	CONSTRAINT "store_status_enum" CHECK ("store"."status" IN ('active', 'pending_deletion', 'deleted'))
);
--> statement-breakpoint
ALTER TABLE "store" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "environment" ADD CONSTRAINT "environment_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment" ADD CONSTRAINT "environment_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment" ADD CONSTRAINT "environment_region_code_region_code_fk" FOREIGN KEY ("region_code") REFERENCES "public"."region"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment" ADD CONSTRAINT "environment_platform_version_platform_release_version_fk" FOREIGN KEY ("platform_version") REFERENCES "public"."platform_release"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment" ADD CONSTRAINT "environment_target_platform_version_platform_release_version_fk" FOREIGN KEY ("target_platform_version") REFERENCES "public"."platform_release"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment" ADD CONSTRAINT "environment_cloned_from_environment_id_environment_id_fk" FOREIGN KEY ("cloned_from_environment_id") REFERENCES "public"."environment"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization" ADD CONSTRAINT "organization_default_region_code_region_code_fk" FOREIGN KEY ("default_region_code") REFERENCES "public"."region"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization" ADD CONSTRAINT "organization_home_region_code_region_code_fk" FOREIGN KEY ("home_region_code") REFERENCES "public"."region"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization" ADD CONSTRAINT "organization_ownership_transfer_to_member_id_organization_member_id_fk" FOREIGN KEY ("ownership_transfer_to_member_id") REFERENCES "public"."organization_member"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization" ADD CONSTRAINT "organization_ownership_transfer_requested_by_user_account_id_fk" FOREIGN KEY ("ownership_transfer_requested_by") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization" ADD CONSTRAINT "organization_deletion_requested_by_user_account_id_fk" FOREIGN KEY ("deletion_requested_by") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_member" ADD CONSTRAINT "organization_member_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_member" ADD CONSTRAINT "organization_member_user_account_id_user_account_id_fk" FOREIGN KEY ("user_account_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_member" ADD CONSTRAINT "organization_member_invited_by_user_id_user_account_id_fk" FOREIGN KEY ("invited_by_user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "region" ADD CONSTRAINT "region_dr_region_code_region_code_fk" FOREIGN KEY ("dr_region_code") REFERENCES "public"."region"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store" ADD CONSTRAINT "store_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store" ADD CONSTRAINT "store_default_region_code_region_code_fk" FOREIGN KEY ("default_region_code") REFERENCES "public"."region"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_environment_slug" ON "environment" USING btree ("slug") WHERE "environment"."status" <> 'deleted';--> statement-breakpoint
CREATE UNIQUE INDEX "ux_environment_production" ON "environment" USING btree ("store_id") WHERE "environment"."type" = 'production' and "environment"."status" <> 'deleted';--> statement-breakpoint
CREATE UNIQUE INDEX "ux_environment_name" ON "environment" USING btree ("store_id",lower("name"));--> statement-breakpoint
CREATE INDEX "ix_environment_store" ON "environment" USING btree ("organization_id","store_id","type");--> statement-breakpoint
CREATE INDEX "ix_environment_deletion" ON "environment" USING btree ("status","scheduled_deletion_at");--> statement-breakpoint
CREATE INDEX "ix_environment_cell" ON "environment" USING btree ("region_code","data_plane_cell");--> statement-breakpoint
CREATE INDEX "ix_environment_target_version" ON "environment" USING btree ("target_platform_version") WHERE "environment"."target_platform_version" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_organization_slug" ON "organization" USING btree ("slug") WHERE "organization"."status" <> 'deleted';--> statement-breakpoint
CREATE INDEX "ix_organization_pending_deletion" ON "organization" USING btree ("status","scheduled_deletion_at") WHERE "organization"."status" = 'pending_deletion';--> statement-breakpoint
CREATE INDEX "ix_organization_ownership_transfer" ON "organization" USING btree ("ownership_transfer_expires_at") WHERE "organization"."ownership_transfer_to_member_id" is not null;--> statement-breakpoint
CREATE INDEX "ix_organization_home_region" ON "organization" USING btree ("home_region_code");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_organization_member_user" ON "organization_member" USING btree ("organization_id","user_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_organization_member_scim" ON "organization_member" USING btree ("organization_id","scim_external_id") WHERE "organization_member"."scim_external_id" is not null;--> statement-breakpoint
CREATE INDEX "ix_organization_member_user" ON "organization_member" USING btree ("user_account_id","status");--> statement-breakpoint
CREATE INDEX "ix_organization_member_active" ON "organization_member" USING btree ("organization_id","status","last_active_at" desc);--> statement-breakpoint
CREATE INDEX "ix_platform_release_status" ON "platform_release" USING btree ("status","channel","version");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_store_slug" ON "store" USING btree ("organization_id","slug") WHERE "store"."status" <> 'deleted';--> statement-breakpoint
CREATE INDEX "ix_store_status" ON "store" USING btree ("organization_id","status","sort");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "environment" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "organization_member" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "store" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));
--> statement-breakpoint
-- store.production_environment_id: DEFERRABLE FK (F02 §5.8), so a store and its production environment can be created in one transaction. Drizzle cannot express DEFERRABLE.
ALTER TABLE "store" ADD CONSTRAINT "store_production_environment_id_environment_id_fk" FOREIGN KEY ("production_environment_id") REFERENCES "public"."environment"("id") DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
-- Seed: regions (F02 §5.13). DR regions stay inside the jurisdiction.
INSERT INTO "region" ("code", "name", "jurisdiction", "cloud_location", "status", "is_standard", "sort") VALUES
  ('eu-central', 'EU (Frankfurt)', 'EU', 'aws:eu-central-1', 'available', true, 10),
  ('us-east', 'US East (N. Virginia)', 'US', 'aws:us-east-1', 'available', true, 20),
  ('eu-west', 'EU (Ireland)', 'EU', 'aws:eu-west-1', 'available', false, 30),
  ('us-west', 'US West (Oregon)', 'US', 'aws:us-west-2', 'available', false, 40),
  ('uk-south', 'UK (London)', 'UK', 'aws:eu-west-2', 'available', false, 50),
  ('ap-southeast', 'Asia Pacific (Singapore)', 'APAC', 'aws:ap-southeast-1', 'available', false, 60);--> statement-breakpoint
UPDATE "region" SET "dr_region_code" = 'eu-west' WHERE "code" = 'eu-central';--> statement-breakpoint
UPDATE "region" SET "dr_region_code" = 'eu-central' WHERE "code" = 'eu-west';--> statement-breakpoint
UPDATE "region" SET "dr_region_code" = 'us-west' WHERE "code" = 'us-east';--> statement-breakpoint
UPDATE "region" SET "dr_region_code" = 'us-east' WHERE "code" = 'us-west';--> statement-breakpoint
-- Seed: the first platform release (F02 §5.14). Later releases are added by platform operators (F02.20).
INSERT INTO "platform_release" ("id", "version", "kind", "channel", "status", "released_at") VALUES
  ('019a0000-0000-7000-8000-000000000001', '1.0.0', 'major', 'stable', 'available', now());
