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
ALTER TABLE "role_assignment" ADD CONSTRAINT "role_assignment_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignment" ADD CONSTRAINT "role_assignment_member_id_organization_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."organization_member"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignment" ADD CONSTRAINT "role_assignment_role_id_role_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."role"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignment" ADD CONSTRAINT "role_assignment_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignment" ADD CONSTRAINT "role_assignment_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignment" ADD CONSTRAINT "role_assignment_granted_by_user_id_user_account_id_fk" FOREIGN KEY ("granted_by_user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_role_assignment_member" ON "role_assignment" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "ix_role_assignment_role" ON "role_assignment" USING btree ("organization_id","role_id");--> statement-breakpoint
CREATE INDEX "ix_role_assignment_store" ON "role_assignment" USING btree ("store_id") WHERE "role_assignment"."store_id" is not null;--> statement-breakpoint
CREATE INDEX "ix_role_assignment_environment" ON "role_assignment" USING btree ("environment_id") WHERE "role_assignment"."environment_id" is not null;--> statement-breakpoint
CREATE INDEX "ix_role_assignment_expiry" ON "role_assignment" USING btree ("expires_at") WHERE "role_assignment"."expires_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_role_assignment" ON "role_assignment" USING btree ("member_id","role_id","scope_type",coalesce("store_id", '00000000-0000-0000-0000-000000000000'::uuid),coalesce("environment_id", '00000000-0000-0000-0000-000000000000'::uuid),"source");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "role_assignment" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));