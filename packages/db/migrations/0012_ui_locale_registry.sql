CREATE TABLE "ui_catalog_build" (
	"id" uuid PRIMARY KEY NOT NULL,
	"platform_version" text NOT NULL,
	"locale" text NOT NULL,
	"namespace" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"content_hash" text NOT NULL,
	"url" text NOT NULL,
	"message_count" integer NOT NULL,
	"translated_count" integer NOT NULL,
	"completeness" numeric(5, 4) NOT NULL,
	"status" text DEFAULT 'building' NOT NULL,
	"error" jsonb,
	"built_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	CONSTRAINT "ui_catalog_build_revision_positive" CHECK ("ui_catalog_build"."revision" >= 1),
	CONSTRAINT "ui_catalog_build_status_valid" CHECK (status IN ('building', 'published', 'superseded', 'failed')),
	CONSTRAINT "ui_catalog_build_counts" CHECK ("ui_catalog_build"."message_count" >= 0 AND "ui_catalog_build"."translated_count" BETWEEN 0 AND "ui_catalog_build"."message_count"),
	CONSTRAINT "ui_catalog_build_completeness_range" CHECK ("ui_catalog_build"."completeness" BETWEEN 0 AND 1)
);
--> statement-breakpoint
CREATE TABLE "ui_locale" (
	"code" text PRIMARY KEY NOT NULL,
	"english_name" text NOT NULL,
	"native_name" text NOT NULL,
	"direction" text DEFAULT 'ltr' NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"fallback_chain" text[] DEFAULT '{en}'::text[] NOT NULL,
	"plural_categories" text[] NOT NULL,
	"ordinal_categories" text[] NOT NULL,
	"surfaces" text[] DEFAULT '{dashboard,emails,api_messages}'::text[] NOT NULL,
	"is_pseudo" boolean DEFAULT false NOT NULL,
	"visibility" text DEFAULT 'internal' NOT NULL,
	"completeness" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reviewed_completeness" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ga_since_version" text,
	"deprecated_at" timestamp with time zone,
	"deprecation_target" text,
	"help_center_base_url" text,
	"sort" smallint DEFAULT 100 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ui_locale_code_format" CHECK ("ui_locale"."code" ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
	CONSTRAINT "ui_locale_english_name_length" CHECK (char_length("ui_locale"."english_name") BETWEEN 1 AND 64),
	CONSTRAINT "ui_locale_native_name_length" CHECK (char_length("ui_locale"."native_name") BETWEEN 1 AND 64),
	CONSTRAINT "ui_locale_direction_valid" CHECK (direction IN ('ltr', 'rtl')),
	CONSTRAINT "ui_locale_status_valid" CHECK (status IN ('planned', 'alpha', 'beta', 'ga', 'deprecated')),
	CONSTRAINT "ui_locale_visibility_valid" CHECK (visibility IN ('everyone', 'opt_in', 'internal')),
	CONSTRAINT "ui_locale_fallback_chain_valid" CHECK (cardinality("ui_locale"."fallback_chain") BETWEEN 1 AND 4 AND "ui_locale"."fallback_chain"[cardinality("ui_locale"."fallback_chain")] = 'en'),
	CONSTRAINT "ui_locale_plural_categories_valid" CHECK ("ui_locale"."plural_categories" @> ARRAY['other']::text[] AND plural_categories <@ ARRAY['zero', 'one', 'two', 'few', 'many', 'other']::text[]),
	CONSTRAINT "ui_locale_ordinal_categories_valid" CHECK ("ui_locale"."ordinal_categories" @> ARRAY['other']::text[] AND ordinal_categories <@ ARRAY['zero', 'one', 'two', 'few', 'many', 'other']::text[]),
	CONSTRAINT "ui_locale_surfaces_valid" CHECK (cardinality("ui_locale"."surfaces") >= 1 AND surfaces <@ ARRAY['dashboard', 'emails', 'api_messages', 'storefront_messages', 'platform_console']::text[]),
	CONSTRAINT "ui_locale_help_center_https" CHECK ("ui_locale"."help_center_base_url" IS NULL OR "ui_locale"."help_center_base_url" LIKE 'https://%'),
	CONSTRAINT "ui_locale_deprecation_consistent" CHECK ("ui_locale"."deprecation_target" IS NULL OR "ui_locale"."deprecation_target" <> "ui_locale"."code")
);
--> statement-breakpoint
CREATE TABLE "ui_translation" (
	"message_key" text NOT NULL,
	"locale" text NOT NULL,
	"text" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"source_hash" text NOT NULL,
	"origin" text NOT NULL,
	"translator_ref" text,
	"reviewer_ref" text,
	"tms_external_id" text,
	"comment" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ui_translation_pkey" PRIMARY KEY("message_key","locale"),
	CONSTRAINT "ui_translation_locale_not_source" CHECK ("ui_translation"."locale" <> 'en'),
	CONSTRAINT "ui_translation_status_valid" CHECK (status IN ('machine', 'draft', 'translated', 'reviewed', 'approved')),
	CONSTRAINT "ui_translation_origin_valid" CHECK (origin IN ('human', 'machine', 'tms', 'import')),
	CONSTRAINT "ui_translation_comment_length" CHECK (char_length("ui_translation"."comment") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "ui_catalog_build" ADD CONSTRAINT "ui_catalog_build_platform_version_platform_release_version_fk" FOREIGN KEY ("platform_version") REFERENCES "public"."platform_release"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_catalog_build" ADD CONSTRAINT "ui_catalog_build_locale_ui_locale_code_fk" FOREIGN KEY ("locale") REFERENCES "public"."ui_locale"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_catalog_build" ADD CONSTRAINT "ui_catalog_build_namespace_ui_namespace_key_fk" FOREIGN KEY ("namespace") REFERENCES "public"."ui_namespace"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_locale" ADD CONSTRAINT "ui_locale_ga_since_version_platform_release_version_fk" FOREIGN KEY ("ga_since_version") REFERENCES "public"."platform_release"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_locale" ADD CONSTRAINT "ui_locale_deprecation_target_ui_locale_code_fk" FOREIGN KEY ("deprecation_target") REFERENCES "public"."ui_locale"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_translation" ADD CONSTRAINT "ui_translation_message_key_ui_message_key_fk" FOREIGN KEY ("message_key") REFERENCES "public"."ui_message"("key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_translation" ADD CONSTRAINT "ui_translation_locale_ui_locale_code_fk" FOREIGN KEY ("locale") REFERENCES "public"."ui_locale"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ui_catalog_build_revision_uq" ON "ui_catalog_build" USING btree ("platform_version","locale","namespace","revision");--> statement-breakpoint
CREATE INDEX "ui_catalog_build_published_idx" ON "ui_catalog_build" USING btree ("platform_version","locale","status");--> statement-breakpoint
CREATE INDEX "ui_locale_status_sort_idx" ON "ui_locale" USING btree ("status","sort");--> statement-breakpoint
CREATE INDEX "ui_translation_locale_status_idx" ON "ui_translation" USING btree ("locale","status");--> statement-breakpoint
CREATE INDEX "ui_translation_locale_key_idx" ON "ui_translation" USING btree ("locale","message_key","source_hash");