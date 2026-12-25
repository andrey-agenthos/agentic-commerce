CREATE TABLE "bundle_choice_group_translation" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"bundle_choice_group_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text,
	"description" text,
	"translated_by" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bundle_choice_group_translation_pk" PRIMARY KEY("bundle_choice_group_id","locale"),
	CONSTRAINT "bundle_choice_group_translation_name" CHECK (char_length("bundle_choice_group_translation"."name") <= 120),
	CONSTRAINT "bundle_choice_group_translation_description" CHECK (char_length("bundle_choice_group_translation"."description") <= 500)
);
--> statement-breakpoint
ALTER TABLE "bundle_choice_group_translation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bundle_choice_group_translation" ADD CONSTRAINT "bundle_choice_group_translation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bundle_choice_group_translation" ADD CONSTRAINT "bundle_choice_group_translation_group_fk" FOREIGN KEY ("bundle_choice_group_id") REFERENCES "public"."bundle_choice_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bundle_choice_group_translation" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));