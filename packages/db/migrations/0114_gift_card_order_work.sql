CREATE TABLE "gift_card_order_work" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"last_error" text,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gift_card_order_work_kind" CHECK ("kind" IN ('paid','fulfilled'))
);
--> statement-breakpoint
ALTER TABLE "gift_card_order_work" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "gift_card_order_work" ADD CONSTRAINT "gift_card_order_work_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_gift_card_order_work" ON "gift_card_order_work" USING btree ("environment_id","order_id","kind");--> statement-breakpoint
CREATE INDEX "ix_gift_card_order_work_due" ON "gift_card_order_work" USING btree ("environment_id","created_at") WHERE "gift_card_order_work"."processed_at" IS NULL;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "gift_card_order_work" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));