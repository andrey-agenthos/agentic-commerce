CREATE TABLE "asset_usage" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"field" text NOT NULL,
	"locale" text,
	"sub_ref" text,
	"is_storefront_visible" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	CONSTRAINT "asset_usage_field_length" CHECK (char_length("asset_usage"."field") between 1 and 128),
	CONSTRAINT "asset_usage_sub_ref_length" CHECK ("asset_usage"."sub_ref" is null or char_length("asset_usage"."sub_ref") <= 64)
);
--> statement-breakpoint
ALTER TABLE "asset_usage" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "asset_usage" ADD CONSTRAINT "asset_usage_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_usage" ADD CONSTRAINT "asset_usage_asset_id_asset_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."asset"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "asset_usage_key_uq" ON "asset_usage" USING btree ("environment_id","asset_id","entity_type","entity_id","field",coalesce("locale", ''),coalesce("sub_ref", ''));--> statement-breakpoint
CREATE INDEX "asset_usage_entity_idx" ON "asset_usage" USING btree ("environment_id","entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "asset_usage_asset_idx" ON "asset_usage" USING btree ("environment_id","asset_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "asset_usage" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));