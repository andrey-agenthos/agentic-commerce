CREATE TABLE "saved_view" (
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
	"resource_key" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"owner_user_id" uuid,
	"visibility" text DEFAULT 'private' NOT NULL,
	"shared_role_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"definition" jsonb NOT NULL,
	"definition_schema_version" integer DEFAULT 1 NOT NULL,
	"icon" text,
	"color" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "saved_view_visibility" CHECK ("saved_view"."visibility" in ('private', 'shared')),
	CONSTRAINT "saved_view_name_length" CHECK (char_length("saved_view"."name") between 1 and 80),
	CONSTRAINT "saved_view_definition_size" CHECK (pg_column_size("saved_view"."definition") <= 32768),
	CONSTRAINT "saved_view_color" CHECK ("saved_view"."color" is null or "saved_view"."color" ~ '^#[0-9A-Fa-f]{6}$')
);
--> statement-breakpoint
ALTER TABLE "saved_view" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "user_preference" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_preference_environment_id_user_id_key_pk" PRIMARY KEY("environment_id","user_id","key"),
	CONSTRAINT "user_preference_value_size" CHECK (pg_column_size("user_preference"."value") <= 16384)
);
--> statement-breakpoint
ALTER TABLE "user_preference" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "saved_view" ADD CONSTRAINT "saved_view_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_view" ADD CONSTRAINT "saved_view_owner_user_id_user_account_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user_account"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_preference" ADD CONSTRAINT "user_preference_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_preference" ADD CONSTRAINT "user_preference_user_id_user_account_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_svw_resource" ON "saved_view" USING btree ("environment_id","resource_key","visibility","sort_order");--> statement-breakpoint
CREATE INDEX "ix_svw_owner" ON "saved_view" USING btree ("environment_id","owner_user_id","resource_key");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_svw_name_private" ON "saved_view" USING btree ("environment_id","owner_user_id","resource_key",lower("name")) WHERE "saved_view"."visibility" = 'private';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_svw_name_shared" ON "saved_view" USING btree ("environment_id","resource_key",lower("name")) WHERE "saved_view"."visibility" = 'shared';--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "saved_view" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "user_preference" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));