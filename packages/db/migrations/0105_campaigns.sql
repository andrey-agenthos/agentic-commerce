CREATE TABLE "segment" (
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
	"description" text,
	"kind" text DEFAULT 'dynamic' NOT NULL,
	"definition" jsonb NOT NULL,
	"member_count" integer DEFAULT 0 NOT NULL,
	"member_count_reachable_email" integer DEFAULT 0 NOT NULL,
	"counted_at" timestamp with time zone,
	"compared_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	CONSTRAINT "segment_name_length" CHECK (char_length("segment"."name") BETWEEN 1 AND 120),
	CONSTRAINT "segment_description_length" CHECK (char_length("segment"."description") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "segment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "segment_membership" (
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
	"segment_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"entered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"exited_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "segment_membership" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "automation_settings" ALTER COLUMN "quiet_hours" SET DEFAULT '{"sms":{"enabled":true,"start":"21:00","end":"08:00","days":[1,2,3,4,5,6,7]},"push":{"enabled":true,"start":"21:00","end":"08:00","days":[1,2,3,4,5,6,7]},"whatsapp":{"enabled":true,"start":"21:00","end":"08:00","days":[1,2,3,4,5,6,7]},"viber":{"enabled":true,"start":"21:00","end":"08:00","days":[1,2,3,4,5,6,7]},"email":{"enabled":true,"start":"21:00","end":"08:00","days":[1,2,3,4,5,6,7]}}'::jsonb;--> statement-breakpoint
ALTER TABLE "segment" ADD CONSTRAINT "segment_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "segment_membership" ADD CONSTRAINT "segment_membership_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "segment_membership" ADD CONSTRAINT "segment_membership_segment_id_segment_id_fk" FOREIGN KEY ("segment_id") REFERENCES "public"."segment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "segment_membership" ADD CONSTRAINT "segment_membership_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_segment_name" ON "segment" USING btree ("environment_id",lower("name")) WHERE "segment"."archived_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_segment_membership_current" ON "segment_membership" USING btree ("environment_id","segment_id","customer_id") WHERE "segment_membership"."exited_at" IS NULL;--> statement-breakpoint
CREATE INDEX "ix_segment_membership_customer" ON "segment_membership" USING btree ("environment_id","customer_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "segment" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "segment_membership" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
-- F19.34 / F26 §5.2: the message namespace of the merchant's campaign screens (F19 §8.20).
INSERT INTO "ui_namespace" ("key", "owner_module", "surface", "load") VALUES
  ('campaigns', 'F19', 'dashboard', 'route');
