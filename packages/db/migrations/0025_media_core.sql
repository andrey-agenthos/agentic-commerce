CREATE TABLE "asset" (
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
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending_upload' NOT NULL,
	"visibility" text DEFAULT 'public' NOT NULL,
	"name" text NOT NULL,
	"seo_filename" text NOT NULL,
	"original_filename" text,
	"extension" text,
	"mime_type" text,
	"bytes" bigint,
	"checksum_sha256" char(64),
	"current_version_id" uuid,
	"version_number" integer DEFAULT 0 NOT NULL,
	"delivery_rev" integer DEFAULT 1 NOT NULL,
	"width" integer,
	"height" integer,
	"orientation" text,
	"has_alpha" boolean,
	"is_animated" boolean,
	"frame_count" integer,
	"duration_ms" integer,
	"frame_rate" numeric(6, 3),
	"has_audio_track" boolean,
	"page_count" integer,
	"dominant_colors" jsonb,
	"blurhash" text,
	"lqip_data_uri" text,
	"focal_point_x" numeric(5, 4),
	"focal_point_y" numeric(5, 4),
	"default_crop" jsonb,
	"rotation" smallint DEFAULT 0 NOT NULL,
	"alt" text,
	"title" text,
	"caption" text,
	"description" text,
	"alt_source" text,
	"ai_alt_suggestion" text,
	"ai_labels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source" text NOT NULL,
	"source_url" text,
	"source_app_id" uuid,
	"folder_id" uuid,
	"external_provider" text,
	"external_id" text,
	"external_embed_url" text,
	"external_status" text,
	"oembed" jsonb,
	"media_details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"exif" jsonb,
	"metadata_stripped" boolean DEFAULT false NOT NULL,
	"scan_status" text DEFAULT 'pending' NOT NULL,
	"scan_signature" text,
	"processing" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"failure_code" text,
	"failure_message" text,
	"credit" text,
	"copyright_holder" text,
	"license_type" text DEFAULT 'unknown' NOT NULL,
	"license_url" text,
	"license_expires_on" date,
	"license_status" text DEFAULT 'none' NOT NULL,
	"rights_notes" text,
	"usage_count" integer DEFAULT 0 NOT NULL,
	"last_used_at" timestamp with time zone,
	"search_tags" text DEFAULT '' NOT NULL,
	"search_text" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple', coalesce(name, '')), 'A') || setweight(to_tsvector('simple', coalesce(alt, '') || ' ' || coalesce(title, '')), 'A') || setweight(to_tsvector('simple', coalesce(search_tags, '')), 'B') || setweight(to_tsvector('simple', coalesce(caption, '') || ' ' || coalesce(description, '')), 'C')) STORED,
	"uploaded_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"external_reference" text,
	"deleted_at" timestamp with time zone,
	"deleted_by_type" text,
	"deleted_by_id" uuid,
	"purge_after" timestamp with time zone,
	CONSTRAINT "asset_kind_enum" CHECK ("asset"."kind" IN ('image', 'video', 'external_video', 'audio', 'document', 'model_3d', 'spin_360', 'other')),
	CONSTRAINT "asset_status_enum" CHECK ("asset"."status" IN ('pending_upload', 'processing', 'ready', 'failed', 'quarantined')),
	CONSTRAINT "asset_visibility_enum" CHECK ("asset"."visibility" IN ('public', 'private')),
	CONSTRAINT "asset_source_enum" CHECK ("asset"."source" IN ('upload', 'url_import', 'zip_import', 'api', 'app', 'migration', 'system', 'storefront')),
	CONSTRAINT "asset_scan_status_enum" CHECK ("asset"."scan_status" IN ('pending', 'clean', 'infected', 'error', 'skipped')),
	CONSTRAINT "asset_license_type_enum" CHECK ("asset"."license_type" IN ('owned', 'royalty_free', 'rights_managed', 'creative_commons', 'editorial_only', 'supplier_provided', 'unknown')),
	CONSTRAINT "asset_license_status_enum" CHECK ("asset"."license_status" IN ('none', 'valid', 'expiring', 'expired')),
	CONSTRAINT "asset_name_length" CHECK (char_length("asset"."name") between 1 and 255),
	CONSTRAINT "asset_seo_filename_format" CHECK ("asset"."seo_filename" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length("asset"."seo_filename") <= 120),
	CONSTRAINT "asset_bytes_nonneg" CHECK ("asset"."bytes" is null or "asset"."bytes" >= 0),
	CONSTRAINT "asset_version_number_nonneg" CHECK ("asset"."version_number" >= 0),
	CONSTRAINT "asset_delivery_rev_positive" CHECK ("asset"."delivery_rev" >= 1),
	CONSTRAINT "asset_dimensions_range" CHECK (("asset"."width" is null or "asset"."width" between 1 and 65535) and ("asset"."height" is null or "asset"."height" between 1 and 65535)),
	CONSTRAINT "asset_focal_point_range" CHECK (("asset"."focal_point_x" is null) = ("asset"."focal_point_y" is null) and ("asset"."focal_point_x" is null or ("asset"."focal_point_x" between 0 and 1 and "asset"."focal_point_y" between 0 and 1))),
	CONSTRAINT "asset_rotation_values" CHECK ("asset"."rotation" in (0, 90, 180, 270)),
	CONSTRAINT "asset_text_lengths" CHECK (("asset"."alt" is null or char_length("asset"."alt") <= 512) and ("asset"."title" is null or char_length("asset"."title") <= 255) and ("asset"."caption" is null or char_length("asset"."caption") <= 1000) and ("asset"."description" is null or char_length("asset"."description") <= 5000)),
	CONSTRAINT "asset_external_video_fields" CHECK (("asset"."kind" = 'external_video') = ("asset"."external_provider" is not null)),
	CONSTRAINT "asset_usage_count_nonneg" CHECK ("asset"."usage_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "asset" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "asset_folder" (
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
	"parent_id" uuid,
	"name" text NOT NULL,
	"path_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"path_names" text NOT NULL,
	"depth" smallint DEFAULT 0 NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"color" text,
	"description" text,
	"default_visibility" text,
	"is_system" boolean DEFAULT false NOT NULL,
	"system_key" text,
	"asset_count" integer DEFAULT 0 NOT NULL,
	"total_bytes" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "asset_folder_name_length" CHECK (char_length("asset_folder"."name") between 1 and 100),
	CONSTRAINT "asset_folder_name_chars" CHECK ("asset_folder"."name" !~ '[/\\]'),
	CONSTRAINT "asset_folder_depth_range" CHECK ("asset_folder"."depth" between 0 and 7),
	CONSTRAINT "asset_folder_color_format" CHECK ("asset_folder"."color" is null or "asset_folder"."color" ~ '^#[0-9A-Fa-f]{6}$'),
	CONSTRAINT "asset_folder_description_length" CHECK ("asset_folder"."description" is null or char_length("asset_folder"."description") <= 500)
);
--> statement-breakpoint
ALTER TABLE "asset_folder" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "asset_tag" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"tag" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	CONSTRAINT "asset_tag_environment_id_asset_id_tag_pk" PRIMARY KEY("environment_id","asset_id","tag"),
	CONSTRAINT "asset_tag_length" CHECK (char_length("asset_tag"."tag") between 1 and 64)
);
--> statement-breakpoint
ALTER TABLE "asset_tag" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "asset_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"alt" text,
	"title" text,
	"caption" text,
	"description" text,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" char(64) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_type" text,
	"updated_by_id" uuid,
	CONSTRAINT "asset_translation_environment_id_asset_id_locale_pk" PRIMARY KEY("environment_id","asset_id","locale"),
	CONSTRAINT "asset_translation_by_enum" CHECK ("asset_translation"."translated_by" IN ('human', 'machine')),
	CONSTRAINT "asset_translation_status_enum" CHECK ("asset_translation"."status" IN ('draft', 'published')),
	CONSTRAINT "asset_translation_text_lengths" CHECK (("asset_translation"."alt" is null or char_length("asset_translation"."alt") <= 512) and ("asset_translation"."title" is null or char_length("asset_translation"."title") <= 255) and ("asset_translation"."caption" is null or char_length("asset_translation"."caption") <= 1000) and ("asset_translation"."description" is null or char_length("asset_translation"."description") <= 5000))
);
--> statement-breakpoint
ALTER TABLE "asset_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "asset_version" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"version_number" integer NOT NULL,
	"storage_key" text NOT NULL,
	"storage_class" text DEFAULT 'standard' NOT NULL,
	"original_filename" text NOT NULL,
	"mime_type" text NOT NULL,
	"declared_mime_type" text,
	"bytes" bigint NOT NULL,
	"uploaded_bytes" bigint NOT NULL,
	"checksum_sha256" char(64) NOT NULL,
	"uploaded_checksum_sha256" char(64) NOT NULL,
	"width" integer,
	"height" integer,
	"duration_ms" integer,
	"page_count" integer,
	"scan_status" text DEFAULT 'pending' NOT NULL,
	"upload_session_id" uuid,
	"change_note" text,
	"is_current" boolean DEFAULT false NOT NULL,
	"replaced_at" timestamp with time zone,
	"purge_after" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	CONSTRAINT "asset_version_storage_class_enum" CHECK ("asset_version"."storage_class" IN ('standard', 'infrequent', 'archive')),
	CONSTRAINT "asset_version_scan_status_enum" CHECK ("asset_version"."scan_status" IN ('pending', 'clean', 'infected', 'error', 'skipped')),
	CONSTRAINT "asset_version_number_positive" CHECK ("asset_version"."version_number" >= 1),
	CONSTRAINT "asset_version_change_note_length" CHECK ("asset_version"."change_note" is null or char_length("asset_version"."change_note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "asset_version" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "media_settings" (
	"environment_id" uuid PRIMARY KEY DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"media_path_token" char(10) NOT NULL,
	"custom_domain_id" uuid,
	"signing_mode" text DEFAULT 'presets_unsigned' NOT NULL,
	"signing_secret_ref" text NOT NULL,
	"previous_signing_secret_ref" text,
	"previous_secret_expires_at" timestamp with time zone,
	"allowed_widths" integer[] DEFAULT '{16,32,48,64,96,128,160,240,320,400,480,560,640,768,960,1024,1280,1440,1600,1920,2048,2560,3200,3840}'::integer[] NOT NULL,
	"max_output_dimension" integer DEFAULT 4096 NOT NULL,
	"default_quality" smallint DEFAULT 80 NOT NULL,
	"auto_format" boolean DEFAULT true NOT NULL,
	"allowed_mime_types" jsonb DEFAULT '{"image":["image/jpeg","image/png","image/webp","image/avif","image/gif","image/heic","image/heif","image/tiff","image/svg+xml","image/bmp"],"video":["video/mp4","video/quicktime","video/webm","video/x-matroska","video/x-msvideo","video/mpeg"],"audio":["audio/mpeg","audio/mp4","audio/aac","audio/wav","audio/x-wav","audio/flac","audio/ogg"],"document":["application/pdf","text/plain","text/csv","application/vnd.openxmlformats-officedocument.*","application/msword","application/vnd.ms-excel","application/epub+zip","application/rtf","application/json","application/xml"],"model_3d":["model/gltf-binary","model/gltf+json","model/vnd.usdz+zip"],"spin_360":["image/jpeg","image/png","image/webp"],"other":["application/zip","application/x-7z-compressed","application/gzip","font/*","application/octet-stream"]}'::jsonb NOT NULL,
	"max_bytes" jsonb DEFAULT '{"image":52428800,"video":5368709120,"audio":524288000,"document":209715200,"model_3d":209715200,"other":2147483648}'::jsonb NOT NULL,
	"max_image_megapixels" integer DEFAULT 100 NOT NULL,
	"max_video_duration_s" integer DEFAULT 1800 NOT NULL,
	"default_visibility" text DEFAULT 'public' NOT NULL,
	"dedupe_mode" text DEFAULT 'warn' NOT NULL,
	"strip_metadata" boolean DEFAULT true NOT NULL,
	"strip_gps" boolean DEFAULT true NOT NULL,
	"retain_exif_fields" text[] DEFAULT '{Make,Model,LensModel,ISO,ExposureTime,FNumber,DateTimeOriginal}'::text[] NOT NULL,
	"virus_scan" text DEFAULT 'all' NOT NULL,
	"svg_policy" text DEFAULT 'sanitize' NOT NULL,
	"video_ladder_profile" text DEFAULT 'standard' NOT NULL,
	"video_formats" text[] DEFAULT '{hls,dash,mp4}'::text[] NOT NULL,
	"loop_clip_default" jsonb DEFAULT '{"enabled":true,"start_ms":0,"duration_ms":5000,"height":720}'::jsonb NOT NULL,
	"delete_policy" text DEFAULT 'block' NOT NULL,
	"trash_retention_days" smallint DEFAULT 30 NOT NULL,
	"version_retention_days" smallint DEFAULT 30 NOT NULL,
	"private_url_ttl_s" integer DEFAULT 900 NOT NULL,
	"license_warning_days" smallint DEFAULT 30 NOT NULL,
	"license_expiry_action" text DEFAULT 'warn' NOT NULL,
	"hotlink_allowed_referrers" text[],
	"ai_alt_text" text DEFAULT 'suggest' NOT NULL,
	"ai_alt_app_id" uuid,
	"storefront_uploads" jsonb DEFAULT '{"enabled":false,"max_bytes":10485760,"kinds":["image"],"per_customer_per_day":20}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_type" text,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "media_settings_signing_mode_enum" CHECK ("media_settings"."signing_mode" IN ('off', 'presets_unsigned', 'required')),
	CONSTRAINT "media_settings_dedupe_mode_enum" CHECK ("media_settings"."dedupe_mode" IN ('off', 'warn', 'reuse')),
	CONSTRAINT "media_settings_virus_scan_enum" CHECK ("media_settings"."virus_scan" IN ('all', 'non_images', 'off')),
	CONSTRAINT "media_settings_svg_policy_enum" CHECK ("media_settings"."svg_policy" IN ('sanitize', 'rasterize_only', 'reject')),
	CONSTRAINT "media_settings_ladder_enum" CHECK ("media_settings"."video_ladder_profile" IN ('economy', 'standard', 'premium')),
	CONSTRAINT "media_settings_delete_policy_enum" CHECK ("media_settings"."delete_policy" IN ('block', 'detach')),
	CONSTRAINT "media_settings_visibility_enum" CHECK ("media_settings"."default_visibility" IN ('public', 'private')),
	CONSTRAINT "media_settings_license_action_enum" CHECK ("media_settings"."license_expiry_action" IN ('warn', 'block_delivery')),
	CONSTRAINT "media_settings_ai_alt_enum" CHECK ("media_settings"."ai_alt_text" IN ('off', 'suggest', 'auto_fill')),
	CONSTRAINT "media_settings_output_dimension" CHECK ("media_settings"."max_output_dimension" between 256 and 8192),
	CONSTRAINT "media_settings_quality_range" CHECK ("media_settings"."default_quality" between 30 and 100),
	CONSTRAINT "media_settings_megapixels_range" CHECK ("media_settings"."max_image_megapixels" between 1 and 250),
	CONSTRAINT "media_settings_trash_days" CHECK ("media_settings"."trash_retention_days" between 1 and 90),
	CONSTRAINT "media_settings_version_days" CHECK ("media_settings"."version_retention_days" between 0 and 365),
	CONSTRAINT "media_settings_ttl_range" CHECK ("media_settings"."private_url_ttl_s" between 60 and 604800),
	CONSTRAINT "media_settings_license_days" CHECK ("media_settings"."license_warning_days" between 1 and 180)
);
--> statement-breakpoint
ALTER TABLE "media_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "asset" ADD CONSTRAINT "asset_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset" ADD CONSTRAINT "asset_current_version_id_asset_version_id_fk" FOREIGN KEY ("current_version_id") REFERENCES "public"."asset_version"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset" ADD CONSTRAINT "asset_folder_id_asset_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."asset_folder"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_folder" ADD CONSTRAINT "asset_folder_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_folder" ADD CONSTRAINT "asset_folder_parent_id_asset_folder_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."asset_folder"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_tag" ADD CONSTRAINT "asset_tag_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_tag" ADD CONSTRAINT "asset_tag_asset_id_asset_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."asset"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_translation" ADD CONSTRAINT "asset_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_translation" ADD CONSTRAINT "asset_translation_asset_id_asset_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."asset"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_version" ADD CONSTRAINT "asset_version_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_version" ADD CONSTRAINT "asset_version_asset_id_asset_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."asset"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_settings" ADD CONSTRAINT "media_settings_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "asset_env_folder_idx" ON "asset" USING btree ("environment_id","folder_id","created_at" desc) WHERE "asset"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "asset_env_kind_idx" ON "asset" USING btree ("environment_id","kind","status") WHERE "asset"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "asset_env_checksum_idx" ON "asset" USING btree ("environment_id","checksum_sha256") WHERE "asset"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "asset_env_extref_uq" ON "asset" USING btree ("environment_id","external_reference") WHERE "asset"."external_reference" is not null and "asset"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "asset_env_search_gin" ON "asset" USING gin ("search_text");--> statement-breakpoint
CREATE INDEX "asset_env_name_trgm" ON "asset" USING gin ("environment_id","name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "asset_env_unused_idx" ON "asset" USING btree ("environment_id","usage_count","created_at") WHERE "asset"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "asset_env_license_idx" ON "asset" USING btree ("environment_id","license_expires_on") WHERE "asset"."license_expires_on" is not null;--> statement-breakpoint
CREATE INDEX "asset_env_missing_alt_idx" ON "asset" USING btree ("environment_id","kind") WHERE "asset"."alt" is null and "asset"."kind" in ('image', 'spin_360') and "asset"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "asset_purge_idx" ON "asset" USING btree ("purge_after") WHERE "asset"."deleted_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "asset_env_external_uq" ON "asset" USING btree ("environment_id","external_provider","external_id") WHERE "asset"."kind" = 'external_video' and "asset"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "asset_env_current_version_idx" ON "asset" USING btree ("current_version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "asset_folder_sibling_name_uq" ON "asset_folder" USING btree ("environment_id",coalesce("parent_id", '00000000-0000-0000-0000-000000000000'::uuid),lower("name"));--> statement-breakpoint
CREATE INDEX "asset_folder_env_parent_sort_idx" ON "asset_folder" USING btree ("environment_id","parent_id","sort");--> statement-breakpoint
CREATE INDEX "asset_folder_env_path_gin" ON "asset_folder" USING gin ("environment_id","path_ids");--> statement-breakpoint
CREATE UNIQUE INDEX "asset_folder_env_system_key_uq" ON "asset_folder" USING btree ("environment_id","system_key") WHERE "asset_folder"."system_key" is not null;--> statement-breakpoint
CREATE INDEX "asset_tag_env_tag_idx" ON "asset_tag" USING btree ("environment_id","tag");--> statement-breakpoint
CREATE INDEX "asset_translation_locale_idx" ON "asset_translation" USING btree ("environment_id","locale","status");--> statement-breakpoint
CREATE UNIQUE INDEX "asset_version_number_uq" ON "asset_version" USING btree ("environment_id","asset_id","version_number");--> statement-breakpoint
CREATE UNIQUE INDEX "asset_version_storage_key_uq" ON "asset_version" USING btree ("storage_key");--> statement-breakpoint
CREATE UNIQUE INDEX "asset_version_current_uq" ON "asset_version" USING btree ("asset_id") WHERE "asset_version"."is_current";--> statement-breakpoint
CREATE INDEX "asset_version_checksum_idx" ON "asset_version" USING btree ("environment_id","uploaded_checksum_sha256");--> statement-breakpoint
CREATE INDEX "asset_version_purge_idx" ON "asset_version" USING btree ("purge_after") WHERE "asset_version"."purge_after" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "media_settings_path_token_uq" ON "media_settings" USING btree ("media_path_token");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "asset" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "asset_folder" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "asset_tag" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "asset_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "asset_version" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "media_settings" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));