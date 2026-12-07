CREATE TABLE "layout_definition_version" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"storefront_client_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"definitions" jsonb NOT NULL,
	"definitions_hash" char(64) NOT NULL,
	"sdk_name" text NOT NULL,
	"sdk_version" text NOT NULL,
	"source" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"compatibility_report" jsonb NOT NULL,
	"applied_with_breaking" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	CONSTRAINT "layout_definition_version_number_positive" CHECK ("layout_definition_version"."number" >= 1),
	CONSTRAINT "layout_definition_version_sdk_length" CHECK (char_length("layout_definition_version"."sdk_name") <= 64 and char_length("layout_definition_version"."sdk_version") <= 64),
	CONSTRAINT "layout_definition_version_source_size" CHECK (pg_column_size("layout_definition_version"."source") <= 4096)
);
--> statement-breakpoint
ALTER TABLE "layout_definition_version" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "storefront_client" (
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
	"key" text NOT NULL,
	"name" text NOT NULL,
	"channel_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"preview_url_template" text,
	"active_definition_version_id" uuid,
	"last_pushed_at" timestamp with time zone,
	CONSTRAINT "storefront_client_key_format" CHECK ("storefront_client"."key" ~ '^[a-z][a-z0-9_-]{1,47}$'),
	CONSTRAINT "storefront_client_name_length" CHECK (char_length("storefront_client"."name") between 1 and 128),
	CONSTRAINT "storefront_client_preview_url" CHECK ("storefront_client"."preview_url_template" is null or ("storefront_client"."preview_url_template" ~ '^https://' and char_length("storefront_client"."preview_url_template") <= 2048 and position('{path}' in "storefront_client"."preview_url_template") > 0 and position('{token}' in "storefront_client"."preview_url_template") > 0))
);
--> statement-breakpoint
ALTER TABLE "storefront_client" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "layout_definition_version" ADD CONSTRAINT "layout_definition_version_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "layout_definition_version" ADD CONSTRAINT "layout_definition_version_storefront_client_id_storefront_client_id_fk" FOREIGN KEY ("storefront_client_id") REFERENCES "public"."storefront_client"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_client" ADD CONSTRAINT "storefront_client_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_client" ADD CONSTRAINT "storefront_client_active_definition_version_id_layout_definition_version_id_fk" FOREIGN KEY ("active_definition_version_id") REFERENCES "public"."layout_definition_version"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_layout_definition_version_number" ON "layout_definition_version" USING btree ("environment_id","storefront_client_id","number");--> statement-breakpoint
CREATE INDEX "ix_layout_definition_version_hash" ON "layout_definition_version" USING btree ("environment_id","storefront_client_id","definitions_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_storefront_client_key" ON "storefront_client" USING btree ("environment_id","key");--> statement-breakpoint
CREATE INDEX "ix_storefront_client_channels" ON "storefront_client" USING gin ("channel_ids");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "layout_definition_version" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "storefront_client" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));