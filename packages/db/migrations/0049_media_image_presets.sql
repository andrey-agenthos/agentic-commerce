CREATE TABLE "asset_rendition" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"asset_version_id" uuid,
	"role" text NOT NULL,
	"preset_id" uuid,
	"params_hash" char(16),
	"format" text,
	"mime_type" text NOT NULL,
	"storage_key" text,
	"bytes" bigint,
	"width" integer,
	"height" integer,
	"duration_ms" integer,
	"bitrate_kbps" integer,
	"codec" text,
	"label" text,
	"sequence_index" integer,
	"locale" text,
	"caption_kind" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"source" text DEFAULT 'derived' NOT NULL,
	"source_app_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"error_code" text,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_rendition_role_enum" CHECK ("asset_rendition"."role" IN ('image_preset', 'placeholder', 'hls_master', 'hls_media_playlist', 'dash_manifest', 'video_ladder_rung', 'mp4_fallback', 'poster', 'thumbnail_sprite', 'sprite_vtt', 'loop_clip', 'caption', 'audio_transcode', 'waveform', 'document_preview', 'document_text', 'model_glb', 'model_glb_optimized', 'model_usdz', 'model_poster', 'model_validation_report', 'spin_frame', 'external_poster', 'app_output')),
	CONSTRAINT "asset_rendition_source_enum" CHECK ("asset_rendition"."source" IN ('derived', 'uploaded', 'app')),
	CONSTRAINT "asset_rendition_status_enum" CHECK ("asset_rendition"."status" IN ('pending', 'processing', 'ready', 'failed')),
	CONSTRAINT "asset_rendition_attempts_range" CHECK ("asset_rendition"."attempts" between 0 and 5),
	CONSTRAINT "asset_rendition_label_length" CHECK ("asset_rendition"."label" is null or char_length("asset_rendition"."label") <= 64),
	CONSTRAINT "asset_rendition_caption_kind" CHECK (("asset_rendition"."role" = 'caption') = ("asset_rendition"."caption_kind" is not null)),
	CONSTRAINT "asset_rendition_sequence" CHECK ("asset_rendition"."sequence_index" is null or "asset_rendition"."sequence_index" >= 0)
);
--> statement-breakpoint
ALTER TABLE "asset_rendition" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "image_transform_preset" (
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
	"params" jsonb NOT NULL,
	"allow_overrides" text[] DEFAULT '{dpr,f}'::text[] NOT NULL,
	"srcset_widths" integer[],
	"pregenerate" boolean DEFAULT false NOT NULL,
	"applies_to" text[] DEFAULT '{image}'::text[] NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "image_transform_preset_name_length" CHECK (char_length("image_transform_preset"."name") between 1 and 100),
	CONSTRAINT "image_transform_preset_slug_format" CHECK ("image_transform_preset"."slug" ~ '^[a-z0-9][a-z0-9_]{1,47}$'),
	CONSTRAINT "image_transform_preset_description_length" CHECK ("image_transform_preset"."description" is null or char_length("image_transform_preset"."description") <= 500),
	CONSTRAINT "image_transform_preset_srcset_count" CHECK ("image_transform_preset"."srcset_widths" is null or cardinality("image_transform_preset"."srcset_widths") between 1 and 12)
);
--> statement-breakpoint
ALTER TABLE "image_transform_preset" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "asset_rendition" ADD CONSTRAINT "asset_rendition_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_rendition" ADD CONSTRAINT "asset_rendition_asset_id_asset_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."asset"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_rendition" ADD CONSTRAINT "asset_rendition_asset_version_id_asset_version_id_fk" FOREIGN KEY ("asset_version_id") REFERENCES "public"."asset_version"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_rendition" ADD CONSTRAINT "asset_rendition_preset_id_image_transform_preset_id_fk" FOREIGN KEY ("preset_id") REFERENCES "public"."image_transform_preset"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_transform_preset" ADD CONSTRAINT "image_transform_preset_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "asset_rendition_asset_idx" ON "asset_rendition" USING btree ("environment_id","asset_id","role");--> statement-breakpoint
CREATE INDEX "asset_rendition_version_idx" ON "asset_rendition" USING btree ("asset_version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "asset_rendition_preset_uq" ON "asset_rendition" USING btree ("asset_version_id","preset_id","params_hash","format") WHERE "asset_rendition"."role" = 'image_preset';--> statement-breakpoint
CREATE INDEX "asset_rendition_pending_idx" ON "asset_rendition" USING btree ("status","updated_at") WHERE "asset_rendition"."status" in ('pending', 'processing');--> statement-breakpoint
CREATE UNIQUE INDEX "image_transform_preset_env_slug_uq" ON "image_transform_preset" USING btree ("environment_id","slug");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "asset_rendition" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "image_transform_preset" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));