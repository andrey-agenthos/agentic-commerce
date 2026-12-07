CREATE TABLE "schema_change_lock" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"scope_kind" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"bulk_operation_id" text NOT NULL,
	"operation" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "schema_change_lock_scope_kind_scope_id_pk" PRIMARY KEY("scope_kind","scope_id")
);
--> statement-breakpoint
ALTER TABLE "schema_change_lock" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "schema_change_lock" ADD CONSTRAINT "schema_change_lock_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_schema_change_lock_operation" ON "schema_change_lock" USING btree ("environment_id","bulk_operation_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "schema_change_lock" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));