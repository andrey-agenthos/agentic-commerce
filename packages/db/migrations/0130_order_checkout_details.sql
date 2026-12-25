ALTER TABLE "sales_order" ADD COLUMN "gift_message" text;--> statement-breakpoint
ALTER TABLE "sales_order" ADD COLUMN "purchase_order_number" text;--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "ord_gift_message_length" CHECK (char_length("sales_order"."gift_message") <= 1000);--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "ord_po_number_length" CHECK (char_length("sales_order"."purchase_order_number") <= 64);