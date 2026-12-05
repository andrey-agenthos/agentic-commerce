CREATE TABLE "ui_message" (
	"key" text PRIMARY KEY NOT NULL,
	"namespace" text NOT NULL,
	"source_text" text NOT NULL,
	"source_hash" text NOT NULL,
	"description" text NOT NULL,
	"placeholders" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"allowed_tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"max_length" smallint,
	"ui_element" text DEFAULT 'other' NOT NULL,
	"is_overridable" boolean DEFAULT false NOT NULL,
	"override_scope" text DEFAULT 'none' NOT NULL,
	"screenshot_asset_url" text,
	"status" text DEFAULT 'active' NOT NULL,
	"introduced_in_version" text NOT NULL,
	"deprecated_in_version" text,
	"invalidate_on_change" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ui_message_key_format" CHECK ("ui_message"."key" ~ '^[a-z][a-z0-9_]{1,31}(\.[a-z0-9_]+){0,4}\.([a-z0-9_]+|[A-Z][A-Z0-9_]*)$' AND "ui_message"."key" LIKE '%.%'),
	CONSTRAINT "ui_message_namespace_is_key_prefix" CHECK (split_part("ui_message"."key", '.', 1) = "ui_message"."namespace"),
	CONSTRAINT "ui_message_source_text_length" CHECK (char_length("ui_message"."source_text") <= 4000),
	CONSTRAINT "ui_message_description_length" CHECK (char_length("ui_message"."description") BETWEEN 10 AND 1000),
	CONSTRAINT "ui_message_max_length_range" CHECK ("ui_message"."max_length" IS NULL OR "ui_message"."max_length" BETWEEN 1 AND 4000),
	CONSTRAINT "ui_message_ui_element_valid" CHECK (ui_element IN ('button', 'label', 'title', 'heading', 'tooltip', 'placeholder', 'message', 'toast', 'email_subject', 'email_body', 'enum_label', 'aria', 'other')),
	CONSTRAINT "ui_message_override_scope_valid" CHECK (override_scope IN ('none', 'org', 'environment')),
	CONSTRAINT "ui_message_override_consistent" CHECK ("ui_message"."is_overridable" = ("ui_message"."override_scope" <> 'none') AND ("ui_message"."override_scope" <> 'environment' OR "ui_message"."namespace" = 'storefront')),
	CONSTRAINT "ui_message_status_valid" CHECK (status IN ('active', 'deprecated', 'removed')),
	CONSTRAINT "ui_message_screenshot_https" CHECK ("ui_message"."screenshot_asset_url" IS NULL OR "ui_message"."screenshot_asset_url" LIKE 'https://%')
);
--> statement-breakpoint
CREATE TABLE "ui_namespace" (
	"key" text PRIMARY KEY NOT NULL,
	"owner_module" text NOT NULL,
	"surface" text NOT NULL,
	"load" text DEFAULT 'route' NOT NULL,
	"description" text,
	CONSTRAINT "ui_namespace_key_format" CHECK ("ui_namespace"."key" ~ '^[a-z][a-z0-9_]{1,31}$'),
	CONSTRAINT "ui_namespace_owner_module_format" CHECK ("ui_namespace"."owner_module" ~ '^F[0-9]{2}$'),
	CONSTRAINT "ui_namespace_surface_valid" CHECK (surface IN ('dashboard', 'emails', 'api_messages', 'storefront_messages', 'platform_console', 'shared')),
	CONSTRAINT "ui_namespace_load_valid" CHECK (load IN ('eager', 'route', 'on_demand'))
);
--> statement-breakpoint
ALTER TABLE "ui_message" ADD CONSTRAINT "ui_message_namespace_ui_namespace_key_fk" FOREIGN KEY ("namespace") REFERENCES "public"."ui_namespace"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ui_message_namespace_status_idx" ON "ui_message" USING btree ("namespace","status");--> statement-breakpoint
CREATE INDEX "ui_message_introduced_idx" ON "ui_message" USING btree ("introduced_in_version");--> statement-breakpoint
CREATE INDEX "ui_message_source_text_trgm_idx" ON "ui_message" USING gin ("source_text" gin_trgm_ops);
--> statement-breakpoint
-- Seed: the namespaces registered in v1 (F26 §5.2). Kept in step with NAMESPACES in @commerce/messages by a test.
INSERT INTO "ui_namespace" ("key", "owner_module", "surface", "load") VALUES
  ('shell', 'F25', 'dashboard', 'eager'),
  ('errors', 'F04', 'shared', 'eager'),
  ('enums_core', 'F26', 'shared', 'eager'),
  ('auth', 'F01', 'dashboard', 'route'),
  ('org', 'F02', 'dashboard', 'route'),
  ('billing', 'F03', 'dashboard', 'route'),
  ('developers', 'F04', 'dashboard', 'route'),
  ('settings', 'F05', 'dashboard', 'route'),
  ('attributes', 'F06', 'dashboard', 'route'),
  ('products', 'F07', 'dashboard', 'route'),
  ('catalog', 'F08', 'dashboard', 'route'),
  ('media', 'F09', 'dashboard', 'route'),
  ('inventory', 'F10', 'dashboard', 'route'),
  ('merch', 'F11', 'dashboard', 'route'),
  ('pricing', 'F12', 'dashboard', 'route'),
  ('discounts', 'F13', 'dashboard', 'route'),
  ('customers', 'F14', 'dashboard', 'route'),
  ('checkout', 'F15', 'dashboard', 'route'),
  ('payments', 'F16', 'dashboard', 'route'),
  ('shipping', 'F17', 'dashboard', 'route'),
  ('orders', 'F18', 'dashboard', 'route'),
  ('automation', 'F19', 'dashboard', 'route'),
  ('loyalty', 'F20', 'dashboard', 'route'),
  ('content', 'F21', 'dashboard', 'route'),
  ('analytics', 'F22', 'dashboard', 'route'),
  ('data', 'F23', 'dashboard', 'route'),
  ('integrations', 'F24', 'dashboard', 'route'),
  ('i18n', 'F26', 'dashboard', 'route'),
  ('emails_staff', 'F26', 'emails', 'route'),
  ('notifications', 'F25', 'dashboard', 'route'),
  ('activity', 'F02', 'dashboard', 'route'),
  ('assistant', 'F25', 'dashboard', 'route'),
  ('storefront', 'F26', 'storefront_messages', 'route'),
  ('console', 'F26', 'platform_console', 'route');
