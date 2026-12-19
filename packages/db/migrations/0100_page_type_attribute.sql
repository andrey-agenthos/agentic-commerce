CREATE TABLE "page_type_attribute" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"page_type_id" uuid NOT NULL,
	"attribute_id" uuid NOT NULL,
	"attribute_group_id" uuid,
	"sort" integer DEFAULT 0 NOT NULL,
	"is_required" boolean,
	"is_filterable" boolean DEFAULT false NOT NULL,
	"is_list_column" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_type_attribute_environment_id_page_type_id_attribute_id_pk" PRIMARY KEY("environment_id","page_type_id","attribute_id"),
	CONSTRAINT "page_type_attribute_sort" CHECK ("page_type_attribute"."sort" >= 0)
);
--> statement-breakpoint
ALTER TABLE "page_type_attribute" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "page_type_attribute" ADD CONSTRAINT "page_type_attribute_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_type_attribute" ADD CONSTRAINT "page_type_attribute_page_type_id_page_type_id_fk" FOREIGN KEY ("page_type_id") REFERENCES "public"."page_type"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_type_attribute" ADD CONSTRAINT "page_type_attribute_attribute_id_attribute_id_fk" FOREIGN KEY ("attribute_id") REFERENCES "public"."attribute"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_type_attribute" ADD CONSTRAINT "page_type_attribute_attribute_group_id_attribute_group_id_fk" FOREIGN KEY ("attribute_group_id") REFERENCES "public"."attribute_group"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_page_type_attribute_attribute" ON "page_type_attribute" USING btree ("environment_id","attribute_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "page_type_attribute" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));