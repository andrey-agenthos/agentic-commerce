CREATE TABLE "checkout_gift_card" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"checkout_id" uuid NOT NULL,
	"gift_card_id" uuid NOT NULL,
	"sort" smallint NOT NULL,
	"last4" text NOT NULL,
	"status" text DEFAULT 'applied' NOT NULL,
	"inactive_reason" text,
	"applied_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"balance_snapshot_amount" numeric(19, 4) DEFAULT '0' NOT NULL,
	"attached_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "checkout_gift_card_checkout_id_gift_card_id_pk" PRIMARY KEY("checkout_id","gift_card_id"),
	CONSTRAINT "checkout_gift_card_status" CHECK ("checkout_gift_card"."status" IN ('applied', 'inactive')),
	CONSTRAINT "checkout_gift_card_reason" CHECK ("checkout_gift_card"."inactive_reason" IS NULL OR "checkout_gift_card"."inactive_reason" IN ('expired', 'deactivated', 'zero_balance', 'currency_mismatch', 'channel_not_allowed', 'cannot_pay_for_gift_card', 'not_needed')),
	CONSTRAINT "checkout_gift_card_last4" CHECK (char_length("checkout_gift_card"."last4") = 4),
	CONSTRAINT "checkout_gift_card_applied" CHECK ("checkout_gift_card"."applied_amount" >= 0)
);
--> statement-breakpoint
ALTER TABLE "checkout_gift_card" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP INDEX "ux_checkout_gift_line";--> statement-breakpoint
ALTER TABLE "checkout_line" ADD COLUMN "gift_voucher_id" uuid;--> statement-breakpoint
ALTER TABLE "checkout_gift_card" ADD CONSTRAINT "checkout_gift_card_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_gift_card" ADD CONSTRAINT "checkout_gift_card_checkout_id_checkout_id_fk" FOREIGN KEY ("checkout_id") REFERENCES "public"."checkout"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_gift_card" ADD CONSTRAINT "checkout_gift_card_gift_card_id_gift_card_id_fk" FOREIGN KEY ("gift_card_id") REFERENCES "public"."gift_card"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_checkout_gift_card" ON "checkout_gift_card" USING btree ("environment_id","checkout_id","sort");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_checkout_voucher_gift_line" ON "checkout_line" USING btree ("environment_id","checkout_id","gift_voucher_id","variant_id") WHERE "checkout_line"."is_gift" AND "checkout_line"."gift_voucher_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_checkout_gift_line" ON "checkout_line" USING btree ("environment_id","checkout_id","gift_promotion_rule_id","variant_id") WHERE "checkout_line"."is_gift" AND "checkout_line"."gift_promotion_rule_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "checkout_line" ADD CONSTRAINT "checkout_line_gift_source" CHECK (("checkout_line"."gift_promotion_rule_id" IS NOT NULL OR "checkout_line"."gift_voucher_id" IS NOT NULL) = "checkout_line"."is_gift"
        AND ("checkout_line"."gift_promotion_rule_id" IS NULL OR "checkout_line"."gift_voucher_id" IS NULL));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "checkout_gift_card" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));