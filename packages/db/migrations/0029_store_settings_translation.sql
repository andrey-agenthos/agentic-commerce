CREATE TABLE "store_settings_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"locale" text NOT NULL,
	"store_description" text,
	"header_text" text,
	"support_hours" text,
	"sender_name" text,
	"email_footer_text" text,
	"maintenance_message" text,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"source_hash" char(64) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_type" text,
	"updated_by_id" uuid,
	CONSTRAINT "store_settings_translation_environment_id_locale_pk" PRIMARY KEY("environment_id","locale"),
	CONSTRAINT "store_settings_translation_lengths" CHECK (("store_settings_translation"."store_description" is null or char_length("store_settings_translation"."store_description") <= 500) and ("store_settings_translation"."header_text" is null or char_length("store_settings_translation"."header_text") <= 200) and ("store_settings_translation"."support_hours" is null or char_length("store_settings_translation"."support_hours") <= 200) and ("store_settings_translation"."sender_name" is null or char_length("store_settings_translation"."sender_name") <= 100) and ("store_settings_translation"."email_footer_text" is null or char_length("store_settings_translation"."email_footer_text") <= 1000) and ("store_settings_translation"."maintenance_message" is null or char_length("store_settings_translation"."maintenance_message") <= 500)),
	CONSTRAINT "store_settings_translation_enums" CHECK ("store_settings_translation"."translated_by" in ('human', 'machine') and "store_settings_translation"."status" in ('draft', 'published'))
);
--> statement-breakpoint
ALTER TABLE "store_settings_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "store_settings_translation" ADD CONSTRAINT "store_settings_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_store_settings_translation_locale" ON "store_settings_translation" USING btree ("environment_id","locale","status");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "store_settings_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));