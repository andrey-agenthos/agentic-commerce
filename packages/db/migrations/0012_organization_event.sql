CREATE TABLE "organization_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"type" text NOT NULL,
	"schema_version" integer DEFAULT 1 NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"actor_via" jsonb,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"subject_sequence" bigint NOT NULL,
	"data" jsonb NOT NULL,
	"changes" jsonb,
	"correlation_id" text,
	"causation_id" uuid,
	"published_at" timestamp with time zone,
	"payload_bytes" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "organization_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "organization_event_subject_counter" (
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"subject_id" uuid NOT NULL,
	"last_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "organization_event_subject_counter_organization_id_subject_id_pk" PRIMARY KEY("organization_id","subject_id")
);
--> statement-breakpoint
ALTER TABLE "organization_event_subject_counter" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organization_event" ADD CONSTRAINT "organization_event_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_event_subject_counter" ADD CONSTRAINT "organization_event_subject_counter_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_organization_event_unpublished" ON "organization_event" USING btree ("recorded_at","id") WHERE "organization_event"."published_at" is null;--> statement-breakpoint
CREATE INDEX "ix_organization_event_type" ON "organization_event" USING btree ("organization_id","type","occurred_at" desc);--> statement-breakpoint
CREATE INDEX "ix_organization_event_subject" ON "organization_event" USING btree ("organization_id","subject_id","subject_sequence");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "organization_event" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "organization_event_subject_counter" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));