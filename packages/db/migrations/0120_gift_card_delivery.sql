ALTER TABLE "gift_card" ADD COLUMN "expiry_reminder_days" smallint;--> statement-breakpoint
ALTER TABLE "gift_card" ADD COLUMN "expiry_reminder_for" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "gift_card" ADD COLUMN "delivery_message_id" uuid;--> statement-breakpoint
ALTER TABLE "gift_card" ADD COLUMN "delivery_attempts" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "gift_card" ADD COLUMN "delivery_retry_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "ix_gift_card_delivery_message" ON "gift_card" USING btree ("environment_id","delivery_message_id") WHERE "gift_card"."delivery_message_id" IS NOT NULL;