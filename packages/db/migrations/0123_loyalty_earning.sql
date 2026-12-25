ALTER TABLE "loyalty_event_work" DROP CONSTRAINT "loyalty_event_work_kind";--> statement-breakpoint
ALTER TABLE "loyalty_order_work" DROP CONSTRAINT "loyalty_order_work_kind";--> statement-breakpoint
ALTER TABLE "loyalty_member" ADD COLUMN "inactivity_warning_on" date;--> statement-breakpoint
ALTER TABLE "loyalty_member" ADD COLUMN "inactivity_warnings_sent" smallint[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "loyalty_event_work" ADD CONSTRAINT "loyalty_event_work_kind" CHECK ("loyalty_event_work"."kind" in ('review_published', 'review_removed', 'newsletter_opt_in', 'guest_claim', 'order_history'));--> statement-breakpoint
ALTER TABLE "loyalty_order_work" ADD CONSTRAINT "loyalty_order_work_kind" CHECK ("loyalty_order_work"."kind" in ('paid', 'fulfilled', 'delivered', 'cancelled', 'refunded', 'edited'));