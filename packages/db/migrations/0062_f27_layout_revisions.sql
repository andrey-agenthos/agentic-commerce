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
ALTER TABLE "storefront_layout" ADD COLUMN "draft_restored_from_revision_id" uuid;--> statement-breakpoint
ALTER TABLE "storefront_layout_revision" ADD CONSTRAINT "storefront_layout_revision_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_layout_revision" ADD CONSTRAINT "storefront_layout_revision_storefront_layout_id_storefront_layout_id_fk" FOREIGN KEY ("storefront_layout_id") REFERENCES "public"."storefront_layout"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_layout_revision" ADD CONSTRAINT "storefront_layout_revision_definition_version_id_layout_definition_version_id_fk" FOREIGN KEY ("definition_version_id") REFERENCES "public"."layout_definition_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_layout_revision" ADD CONSTRAINT "storefront_layout_revision_restored_from_revision_id_storefront_layout_revision_id_fk" FOREIGN KEY ("restored_from_revision_id") REFERENCES "public"."storefront_layout_revision"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_storefront_layout_revision_number" ON "storefront_layout_revision" USING btree ("environment_id","storefront_layout_id","number");--> statement-breakpoint
CREATE INDEX "ix_storefront_layout_revision_published_at" ON "storefront_layout_revision" USING btree ("environment_id","published_at");--> statement-breakpoint
ALTER TABLE "storefront_layout" ADD CONSTRAINT "storefront_layout_published_revision_id_storefront_layout_revision_id_fk" FOREIGN KEY ("published_revision_id") REFERENCES "public"."storefront_layout_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_layout" ADD CONSTRAINT "storefront_layout_draft_restored_from_revision_id_storefront_layout_revision_id_fk" FOREIGN KEY ("draft_restored_from_revision_id") REFERENCES "public"."storefront_layout_revision"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "storefront_layout_revision" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));