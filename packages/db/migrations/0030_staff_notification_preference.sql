CREATE TABLE "staff_notification_preference" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"alert_type" text NOT NULL,
	"in_app" boolean NOT NULL,
	"email" boolean NOT NULL,
	"slack" boolean DEFAULT false NOT NULL,
	"slack_target" jsonb,
	"delivery" text DEFAULT 'immediate' NOT NULL,
	"channel_ids" uuid[],
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"muted_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_notification_preference_environment_id_user_id_alert_type_pk" PRIMARY KEY("environment_id","user_id","alert_type"),
	CONSTRAINT "staff_notification_preference_delivery" CHECK ("staff_notification_preference"."delivery" in ('immediate', 'hourly_digest', 'daily_digest')),
	CONSTRAINT "staff_notification_preference_slack_target" CHECK (not "staff_notification_preference"."slack" or "staff_notification_preference"."slack_target" is not null)
);
--> statement-breakpoint
ALTER TABLE "staff_notification_preference" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "staff_notification_preference" ADD CONSTRAINT "staff_notification_preference_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_notification_preference" ADD CONSTRAINT "staff_notification_preference_user_id_user_account_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_snp_alert" ON "staff_notification_preference" USING btree ("environment_id","alert_type");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "staff_notification_preference" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));