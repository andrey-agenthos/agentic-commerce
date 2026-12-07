CREATE TABLE "storefront_layout" (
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
	"storefront_client_id" uuid NOT NULL,
	"target_type" text NOT NULL,
	"target_id" uuid,
	"target_key" text,
	"channel_id" uuid,
	"template_key" text NOT NULL,
	"draft_document" jsonb NOT NULL,
	"draft_definition_version_id" uuid NOT NULL,
	"has_unpublished_changes" boolean DEFAULT true NOT NULL,
	"published_revision_id" uuid,
	"draft_restored_from_revision_id" uuid,
	"attention_state" text DEFAULT 'ok' NOT NULL,
	"attention_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"preview_secret" text NOT NULL,
	"updated_event_at" timestamp with time zone,
	CONSTRAINT "storefront_layout_target_shape" CHECK (case "storefront_layout"."target_type"
        when 'home' then "storefront_layout"."target_id" is null and "storefront_layout"."target_key" is null
        when 'custom' then "storefront_layout"."target_id" is null and "storefront_layout"."target_key" is not null
        when 'product' then "storefront_layout"."target_id" is null or "storefront_layout"."target_key" is null
        when 'page' then "storefront_layout"."target_id" is null or "storefront_layout"."target_key" is null
        else "storefront_layout"."target_key" is null end),
	CONSTRAINT "storefront_layout_target_key_length" CHECK ("storefront_layout"."target_key" is null or char_length("storefront_layout"."target_key") between 1 and 64),
	CONSTRAINT "storefront_layout_attention_reasons_size" CHECK (jsonb_array_length("storefront_layout"."attention_reasons") <= 100)
);
--> statement-breakpoint
ALTER TABLE "storefront_layout" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "storefront_layout_revision" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"storefront_layout_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"document" jsonb NOT NULL,
	"translations" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"definition_version_id" uuid NOT NULL,
	"restored_from_revision_id" uuid,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_by_type" text NOT NULL,
	"published_by_id" uuid,
	CONSTRAINT "storefront_layout_revision_number_positive" CHECK ("storefront_layout_revision"."number" >= 1)
);
--> statement-breakpoint
ALTER TABLE "storefront_layout_revision" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "storefront_layout_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"storefront_layout_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"values" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_type" text,
	"updated_by_id" uuid,
	CONSTRAINT "storefront_layout_translation_environment_id_storefront_layout_id_locale_pk" PRIMARY KEY("environment_id","storefront_layout_id","locale"),
	CONSTRAINT "storefront_layout_translation_size" CHECK (pg_column_size("storefront_layout_translation"."values") <= 524288)
);
--> statement-breakpoint
ALTER TABLE "storefront_layout_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "storefront_layout" ADD CONSTRAINT "storefront_layout_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_layout" ADD CONSTRAINT "storefront_layout_storefront_client_id_storefront_client_id_fk" FOREIGN KEY ("storefront_client_id") REFERENCES "public"."storefront_client"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_layout" ADD CONSTRAINT "storefront_layout_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_layout" ADD CONSTRAINT "storefront_layout_draft_definition_version_id_layout_definition_version_id_fk" FOREIGN KEY ("draft_definition_version_id") REFERENCES "public"."layout_definition_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_layout" ADD CONSTRAINT "storefront_layout_published_revision_id_storefront_layout_revision_id_fk" FOREIGN KEY ("published_revision_id") REFERENCES "public"."storefront_layout_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_layout" ADD CONSTRAINT "storefront_layout_draft_restored_from_revision_id_storefront_layout_revision_id_fk" FOREIGN KEY ("draft_restored_from_revision_id") REFERENCES "public"."storefront_layout_revision"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_layout_revision" ADD CONSTRAINT "storefront_layout_revision_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_layout_revision" ADD CONSTRAINT "storefront_layout_revision_storefront_layout_id_storefront_layout_id_fk" FOREIGN KEY ("storefront_layout_id") REFERENCES "public"."storefront_layout"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_layout_revision" ADD CONSTRAINT "storefront_layout_revision_definition_version_id_layout_definition_version_id_fk" FOREIGN KEY ("definition_version_id") REFERENCES "public"."layout_definition_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_layout_revision" ADD CONSTRAINT "storefront_layout_revision_restored_from_revision_id_storefront_layout_revision_id_fk" FOREIGN KEY ("restored_from_revision_id") REFERENCES "public"."storefront_layout_revision"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_layout_translation" ADD CONSTRAINT "storefront_layout_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_layout_translation" ADD CONSTRAINT "storefront_layout_translation_storefront_layout_id_storefront_layout_id_fk" FOREIGN KEY ("storefront_layout_id") REFERENCES "public"."storefront_layout"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_storefront_layout_target" ON "storefront_layout" USING btree ("environment_id","storefront_client_id","target_type",coalesce("target_id", '00000000-0000-0000-0000-000000000000'::uuid),coalesce("target_key", ''),coalesce("channel_id", '00000000-0000-0000-0000-000000000000'::uuid));--> statement-breakpoint
CREATE INDEX "ix_storefront_layout_entity" ON "storefront_layout" USING btree ("environment_id","target_type","target_id") WHERE "storefront_layout"."target_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_storefront_layout_attention" ON "storefront_layout" USING btree ("environment_id","attention_state") WHERE "storefront_layout"."attention_state" = 'needs_attention';--> statement-breakpoint
CREATE INDEX "ix_storefront_layout_client" ON "storefront_layout" USING btree ("environment_id","storefront_client_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_storefront_layout_revision_number" ON "storefront_layout_revision" USING btree ("environment_id","storefront_layout_id","number");--> statement-breakpoint
CREATE INDEX "ix_storefront_layout_revision_published_at" ON "storefront_layout_revision" USING btree ("environment_id","published_at");--> statement-breakpoint
CREATE INDEX "ix_storefront_layout_translation_status" ON "storefront_layout_translation" USING btree ("environment_id","locale","status");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "storefront_layout" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "storefront_layout_revision" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "storefront_layout_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));