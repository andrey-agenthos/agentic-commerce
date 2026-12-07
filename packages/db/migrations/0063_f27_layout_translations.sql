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
ALTER TABLE "storefront_layout_translation" ADD CONSTRAINT "storefront_layout_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_layout_translation" ADD CONSTRAINT "storefront_layout_translation_storefront_layout_id_storefront_layout_id_fk" FOREIGN KEY ("storefront_layout_id") REFERENCES "public"."storefront_layout"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_storefront_layout_translation_status" ON "storefront_layout_translation" USING btree ("environment_id","locale","status");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "storefront_layout_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));