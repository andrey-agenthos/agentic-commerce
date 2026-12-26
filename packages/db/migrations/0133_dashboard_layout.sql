CREATE TABLE "dashboard_layout" (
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
	"layout_key" text DEFAULT 'home' NOT NULL,
	"scope" text NOT NULL,
	"role_id" uuid,
	"user_id" uuid,
	"widgets" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "dashboard_layout_key" CHECK ("dashboard_layout"."layout_key" in ('home', 'analytics_overview')),
	CONSTRAINT "dashboard_layout_owner" CHECK (("dashboard_layout"."scope" = 'role') = ("dashboard_layout"."role_id" is not null) and ("dashboard_layout"."scope" = 'user') = ("dashboard_layout"."user_id" is not null)),
	CONSTRAINT "dashboard_layout_widgets" CHECK (jsonb_array_length("dashboard_layout"."widgets") <= 40)
);
--> statement-breakpoint
ALTER TABLE "dashboard_layout" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "dashboard_layout" ADD CONSTRAINT "dashboard_layout_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_layout" ADD CONSTRAINT "dashboard_layout_role_id_role_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."role"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_layout" ADD CONSTRAINT "dashboard_layout_user_id_user_account_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_dashboard_layout_environment" ON "dashboard_layout" USING btree ("environment_id","layout_key") WHERE "dashboard_layout"."scope" = 'environment_default';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_dashboard_layout_role" ON "dashboard_layout" USING btree ("environment_id","layout_key","role_id") WHERE "dashboard_layout"."scope" = 'role';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_dashboard_layout_user" ON "dashboard_layout" USING btree ("environment_id","layout_key","user_id") WHERE "dashboard_layout"."scope" = 'user';--> statement-breakpoint
CREATE INDEX "ix_dashboard_layout_role" ON "dashboard_layout" USING btree ("role_id");--> statement-breakpoint
CREATE INDEX "ix_dashboard_layout_user" ON "dashboard_layout" USING btree ("user_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "dashboard_layout" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
-- F25.10 / F26 §5.2: the message namespace of the dashboard home page.
INSERT INTO "ui_namespace" ("key", "owner_module", "surface", "load") VALUES
  ('home', 'F25', 'dashboard', 'route');
