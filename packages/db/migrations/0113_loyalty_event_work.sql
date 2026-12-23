CREATE TABLE "loyalty_event_work" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"kind" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"last_error" text,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_event_work_kind" CHECK ("loyalty_event_work"."kind" in ('review_published', 'review_removed', 'newsletter_opt_in'))
);
--> statement-breakpoint
ALTER TABLE "loyalty_event_work" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "loyalty_event_work" ADD CONSTRAINT "loyalty_event_work_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "loyalty_event_work_unique" ON "loyalty_event_work" USING btree ("environment_id","kind","subject_id");--> statement-breakpoint
CREATE INDEX "loyalty_event_work_due" ON "loyalty_event_work" USING btree ("environment_id","created_at") WHERE "loyalty_event_work"."processed_at" is null;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "loyalty_event_work" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));