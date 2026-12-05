CREATE TABLE "attribute_group" (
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
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_collapsed_by_default" boolean DEFAULT false NOT NULL,
	"visible_in_storefront" boolean DEFAULT true NOT NULL,
	"applies_to" text DEFAULT 'product_type' NOT NULL,
	CONSTRAINT "attribute_group_name_length" CHECK (char_length("attribute_group"."name") BETWEEN 1 AND 100),
	CONSTRAINT "attribute_group_slug_length" CHECK (char_length("attribute_group"."slug") BETWEEN 1 AND 100),
	CONSTRAINT "attribute_group_description_length" CHECK (char_length("attribute_group"."description") <= 500)
);
--> statement-breakpoint
ALTER TABLE "attribute_group" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attribute_group_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"attribute_group_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text,
	"description" text,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attribute_group_translation_attribute_group_id_locale_pk" PRIMARY KEY("attribute_group_id","locale"),
	CONSTRAINT "attribute_group_translation_name_length" CHECK (char_length("attribute_group_translation"."name") <= 100),
	CONSTRAINT "attribute_group_translation_description_length" CHECK (char_length("attribute_group_translation"."description") <= 500)
);
--> statement-breakpoint
ALTER TABLE "attribute_group_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attribute_group" ADD CONSTRAINT "attribute_group_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_group_translation" ADD CONSTRAINT "attribute_group_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_group_translation" ADD CONSTRAINT "attribute_group_translation_attribute_group_id_attribute_group_id_fk" FOREIGN KEY ("attribute_group_id") REFERENCES "public"."attribute_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attribute_group_slug" ON "attribute_group" USING btree ("environment_id","slug");--> statement-breakpoint
CREATE INDEX "ix_attribute_group_sort" ON "attribute_group" USING btree ("environment_id","sort_order");--> statement-breakpoint
CREATE INDEX "ix_attribute_group_translation_locale" ON "attribute_group_translation" USING btree ("environment_id","locale");--> statement-breakpoint
ALTER TABLE "attribute" ADD CONSTRAINT "attribute_attribute_group_id_attribute_group_id_fk" FOREIGN KEY ("attribute_group_id") REFERENCES "public"."attribute_group"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attribute_group" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attribute_group_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));