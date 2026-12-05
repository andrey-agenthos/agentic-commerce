CREATE TABLE "organization_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"type" text NOT NULL,
	"schema_version" integer DEFAULT 1 NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"actor_via" jsonb,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"subject_sequence" bigint NOT NULL,
	"data" jsonb NOT NULL,
	"changes" jsonb,
	"correlation_id" text,
	"causation_id" uuid,
	"published_at" timestamp with time zone,
	"payload_bytes" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "organization_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "organization_event_subject_counter" (
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"subject_id" uuid NOT NULL,
	"last_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "organization_event_subject_counter_organization_id_subject_id_pk" PRIMARY KEY("organization_id","subject_id")
);
--> statement-breakpoint
ALTER TABLE "organization_event_subject_counter" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "permission" (
	"code" text PRIMARY KEY NOT NULL,
	"resource" text NOT NULL,
	"action" text NOT NULL,
	"scope" text NOT NULL,
	"module" text NOT NULL,
	"group_key" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"implies" text[] DEFAULT '{}'::text[] NOT NULL,
	"is_sensitive" boolean DEFAULT false NOT NULL,
	"is_channel_scoped" boolean DEFAULT false NOT NULL,
	"requires_entitlement" text,
	"is_grantable_to_users" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"introduced_in_version" text NOT NULL,
	"deprecated_at" timestamp with time zone,
	CONSTRAINT "permission_code_format" CHECK ("permission"."code" ~ '^(org\.)?[a-z_]+:[a-z_]+$'),
	CONSTRAINT "permission_scope_matches_code" CHECK (("permission"."scope" = 'org') = ("permission"."code" like 'org.%')),
	CONSTRAINT "permission_module_format" CHECK ("permission"."module" ~ '^F\d{2}$'),
	CONSTRAINT "permission_scope_enum" CHECK ("permission"."scope" IN ('org', 'environment'))
);
--> statement-breakpoint
CREATE TABLE "role" (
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
	"level" text NOT NULL,
	"key" text,
	"is_system" boolean DEFAULT false NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"color" text,
	"has_super_access" boolean DEFAULT false NOT NULL,
	"system_version" integer,
	"assignment_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "role_system_has_key" CHECK ("role"."is_system" = ("role"."key" is not null)),
	CONSTRAINT "role_name_length" CHECK (char_length("role"."name") between 2 and 64),
	CONSTRAINT "role_color_format" CHECK ("role"."color" is null or "role"."color" ~ '^#[0-9a-f]{6}$'),
	CONSTRAINT "role_super_access_keys" CHECK ("role"."has_super_access" = false or "role"."key" in ('owner', 'admin')),
	CONSTRAINT "role_level_enum" CHECK ("role"."level" IN ('org', 'store'))
);
--> statement-breakpoint
ALTER TABLE "role" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "role_assignment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	"updated_by_type" text,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"scope_type" text NOT NULL,
	"store_id" uuid,
	"environment_id" uuid,
	"environment_types" text[],
	"channel_ids" uuid[],
	"expires_at" timestamp with time zone,
	"source" text DEFAULT 'manual' NOT NULL,
	"source_ref" text,
	"granted_by_user_id" uuid,
	CONSTRAINT "role_assignment_scope_enum" CHECK ("role_assignment"."scope_type" IN ('organization', 'store', 'environment')),
	CONSTRAINT "role_assignment_source_enum" CHECK ("role_assignment"."source" IN ('manual', 'invitation', 'jit', 'scim', 'system')),
	CONSTRAINT "role_assignment_scope_columns" CHECK (("role_assignment"."scope_type" = 'store') = ("role_assignment"."store_id" is not null)
        and ("role_assignment"."scope_type" = 'environment') = ("role_assignment"."environment_id" is not null)),
	CONSTRAINT "role_assignment_types_scope" CHECK ("role_assignment"."environment_types" is null or ("role_assignment"."scope_type" <> 'environment'
        and "role_assignment"."environment_types" <@ array['production','staging','development','sandbox']::text[])),
	CONSTRAINT "role_assignment_channels_scope" CHECK ("role_assignment"."channel_ids" is null or ("role_assignment"."scope_type" = 'environment'
        and cardinality("role_assignment"."channel_ids") <= 50))
);
--> statement-breakpoint
ALTER TABLE "role_assignment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "role_permission" (
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"permission_code" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "role_permission_role_id_permission_code_pk" PRIMARY KEY("role_id","permission_code")
);
--> statement-breakpoint
ALTER TABLE "role_permission" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organization_event" ADD CONSTRAINT "organization_event_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_event_subject_counter" ADD CONSTRAINT "organization_event_subject_counter_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission" ADD CONSTRAINT "permission_introduced_in_version_platform_release_version_fk" FOREIGN KEY ("introduced_in_version") REFERENCES "public"."platform_release"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role" ADD CONSTRAINT "role_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignment" ADD CONSTRAINT "role_assignment_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignment" ADD CONSTRAINT "role_assignment_member_id_organization_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."organization_member"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignment" ADD CONSTRAINT "role_assignment_role_id_role_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."role"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignment" ADD CONSTRAINT "role_assignment_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignment" ADD CONSTRAINT "role_assignment_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignment" ADD CONSTRAINT "role_assignment_granted_by_user_id_user_account_id_fk" FOREIGN KEY ("granted_by_user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permission" ADD CONSTRAINT "role_permission_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permission" ADD CONSTRAINT "role_permission_role_id_role_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."role"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permission" ADD CONSTRAINT "role_permission_permission_code_permission_code_fk" FOREIGN KEY ("permission_code") REFERENCES "public"."permission"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_organization_event_unpublished" ON "organization_event" USING btree ("recorded_at","id") WHERE "organization_event"."published_at" is null;--> statement-breakpoint
CREATE INDEX "ix_organization_event_type" ON "organization_event" USING btree ("organization_id","type","occurred_at" desc);--> statement-breakpoint
CREATE INDEX "ix_organization_event_subject" ON "organization_event" USING btree ("organization_id","subject_id","subject_sequence");--> statement-breakpoint
CREATE INDEX "ix_permission_module" ON "permission" USING btree ("module");--> statement-breakpoint
CREATE INDEX "ix_permission_group" ON "permission" USING btree ("group_key","sort");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_role_name" ON "role" USING btree ("organization_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "ux_role_key" ON "role" USING btree ("organization_id","key") WHERE "role"."key" is not null;--> statement-breakpoint
CREATE INDEX "ix_role_level" ON "role" USING btree ("organization_id","level");--> statement-breakpoint
CREATE INDEX "ix_role_assignment_member" ON "role_assignment" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "ix_role_assignment_role" ON "role_assignment" USING btree ("organization_id","role_id");--> statement-breakpoint
CREATE INDEX "ix_role_assignment_store" ON "role_assignment" USING btree ("store_id") WHERE "role_assignment"."store_id" is not null;--> statement-breakpoint
CREATE INDEX "ix_role_assignment_environment" ON "role_assignment" USING btree ("environment_id") WHERE "role_assignment"."environment_id" is not null;--> statement-breakpoint
CREATE INDEX "ix_role_assignment_expiry" ON "role_assignment" USING btree ("expires_at") WHERE "role_assignment"."expires_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_role_assignment" ON "role_assignment" USING btree ("member_id","role_id","scope_type",coalesce("store_id", '00000000-0000-0000-0000-000000000000'::uuid),coalesce("environment_id", '00000000-0000-0000-0000-000000000000'::uuid),"source");--> statement-breakpoint
CREATE INDEX "ix_role_permission_code" ON "role_permission" USING btree ("permission_code");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "organization_event" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "organization_event_subject_counter" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "role" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "role_assignment" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "role_permission" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));