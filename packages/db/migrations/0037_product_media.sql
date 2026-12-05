CREATE TABLE "product_media" (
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
	"product_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"role" text DEFAULT 'gallery' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"alt" text,
	"caption" text,
	"is_hidden_from_gallery" boolean DEFAULT false NOT NULL,
	CONSTRAINT "product_media_role_enum" CHECK ("product_media"."role" IN ('gallery', 'thumbnail', 'hero', 'swatch', 'size_chart', 'video', 'model_3d')),
	CONSTRAINT "product_media_sort_order" CHECK ("product_media"."sort_order" >= 0),
	CONSTRAINT "product_media_alt_length" CHECK (char_length("product_media"."alt") <= 250),
	CONSTRAINT "product_media_caption_length" CHECK (char_length("product_media"."caption") <= 500)
);
--> statement-breakpoint
ALTER TABLE "product_media" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "product_media_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"product_media_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"alt" text,
	"caption" text,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_type" text,
	"updated_by_id" uuid,
	CONSTRAINT "product_media_translation_product_media_id_locale_pk" PRIMARY KEY("product_media_id","locale"),
	CONSTRAINT "product_media_translation_alt_length" CHECK (char_length("product_media_translation"."alt") <= 250),
	CONSTRAINT "product_media_translation_caption_length" CHECK (char_length("product_media_translation"."caption") <= 500)
);
--> statement-breakpoint
ALTER TABLE "product_media_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "variant_media" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"product_media_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "variant_media_variant_id_product_media_id_pk" PRIMARY KEY("variant_id","product_media_id")
);
--> statement-breakpoint
ALTER TABLE "variant_media" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "product_media" ADD CONSTRAINT "product_media_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_media" ADD CONSTRAINT "product_media_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_media" ADD CONSTRAINT "product_media_asset_id_asset_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."asset"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_media_translation" ADD CONSTRAINT "product_media_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_media_translation" ADD CONSTRAINT "product_media_translation_product_media_id_product_media_id_fk" FOREIGN KEY ("product_media_id") REFERENCES "public"."product_media"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_media" ADD CONSTRAINT "variant_media_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_media" ADD CONSTRAINT "variant_media_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_media" ADD CONSTRAINT "variant_media_product_media_id_product_media_id_fk" FOREIGN KEY ("product_media_id") REFERENCES "public"."product_media"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_pmd_product_asset_role" ON "product_media" USING btree ("environment_id","product_id","asset_id","role");--> statement-breakpoint
CREATE INDEX "ix_pmd_product_sort" ON "product_media" USING btree ("environment_id","product_id","sort_order");--> statement-breakpoint
CREATE INDEX "ix_pmd_asset" ON "product_media" USING btree ("environment_id","asset_id");--> statement-breakpoint
CREATE INDEX "ix_vm_media" ON "variant_media" USING btree ("environment_id","product_media_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "product_media" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "product_media_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "variant_media" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));