CREATE TABLE "loyalty_points_ledger" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"program_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"entry_type" text NOT NULL,
	"points" integer NOT NULL,
	"credit_status" text,
	"lot_id" uuid,
	"lot_allocations" jsonb,
	"unallocated_points" integer DEFAULT 0 NOT NULL,
	"debt_repaid_points" integer DEFAULT 0 NOT NULL,
	"earn_rule_id" uuid,
	"rule_type" text,
	"source_type" text NOT NULL,
	"source_id" uuid,
	"source_ref" text,
	"order_id" uuid,
	"related_entry_id" uuid,
	"reason_code" text,
	"note" text,
	"is_note_public" boolean DEFAULT false NOT NULL,
	"breakdown" jsonb,
	"idempotency_key" text NOT NULL,
	"balance_after_available" integer NOT NULL,
	"balance_after_pending" integer NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_ledger_points" CHECK ("loyalty_points_ledger"."points" <> 0),
	CONSTRAINT "loyalty_ledger_entry_type" CHECK ("loyalty_points_ledger"."entry_type" in ('earn', 'earn_reversal', 'redeem', 'redeem_reversal', 'expire', 'adjust', 'import', 'debt_settlement')),
	CONSTRAINT "loyalty_ledger_source_type" CHECK ("loyalty_points_ledger"."source_type" in ('order', 'review', 'customer', 'consent', 'tracked_event', 'referral', 'birthday', 'anniversary', 'social', 'journey', 'admin', 'import', 'redemption', 'system', 'api')),
	CONSTRAINT "loyalty_ledger_amounts" CHECK ("loyalty_points_ledger"."unallocated_points" >= 0 and "loyalty_points_ledger"."debt_repaid_points" >= 0),
	CONSTRAINT "loyalty_ledger_note" CHECK ("loyalty_points_ledger"."note" is null or length("loyalty_points_ledger"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "loyalty_points_ledger" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "loyalty_points_lot" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"ledger_entry_id" uuid NOT NULL,
	"source_type" text NOT NULL,
	"order_id" uuid,
	"points_original" integer NOT NULL,
	"points_remaining" integer NOT NULL,
	"points_reversed" integer DEFAULT 0 NOT NULL,
	"points_expired" integer DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"earned_at" timestamp with time zone NOT NULL,
	"available_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"expiry_warnings_sent" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"closed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "loyalty_lot_status" CHECK ("loyalty_points_lot"."status" in ('pending', 'available', 'consumed', 'expired', 'reversed')),
	CONSTRAINT "loyalty_lot_points" CHECK ("loyalty_points_lot"."points_original" > 0 and "loyalty_points_lot"."points_remaining" >= 0 and "loyalty_points_lot"."points_remaining" <= "loyalty_points_lot"."points_original")
);
--> statement-breakpoint
ALTER TABLE "loyalty_points_lot" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "loyalty_points_ledger" ADD CONSTRAINT "loyalty_points_ledger_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_points_ledger" ADD CONSTRAINT "loyalty_points_ledger_program_id_loyalty_program_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."loyalty_program"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_points_ledger" ADD CONSTRAINT "loyalty_points_ledger_member_id_loyalty_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."loyalty_member"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_points_lot" ADD CONSTRAINT "loyalty_points_lot_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_points_lot" ADD CONSTRAINT "loyalty_points_lot_member_id_loyalty_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."loyalty_member"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_points_lot" ADD CONSTRAINT "loyalty_points_lot_ledger_entry_id_loyalty_points_ledger_id_fk" FOREIGN KEY ("ledger_entry_id") REFERENCES "public"."loyalty_points_ledger"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "loyalty_ledger_idempotency" ON "loyalty_points_ledger" USING btree ("environment_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "loyalty_ledger_member" ON "loyalty_points_ledger" USING btree ("environment_id","member_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "loyalty_ledger_order" ON "loyalty_points_ledger" USING btree ("environment_id","order_id") WHERE "loyalty_points_ledger"."order_id" is not null;--> statement-breakpoint
CREATE INDEX "loyalty_ledger_type" ON "loyalty_points_ledger" USING btree ("environment_id","entry_type","occurred_at");--> statement-breakpoint
CREATE INDEX "loyalty_ledger_rule" ON "loyalty_points_ledger" USING btree ("environment_id","earn_rule_id","occurred_at");--> statement-breakpoint
CREATE INDEX "loyalty_ledger_source" ON "loyalty_points_ledger" USING btree ("environment_id","source_type","source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "loyalty_lot_ledger_entry" ON "loyalty_points_lot" USING btree ("environment_id","ledger_entry_id");--> statement-breakpoint
CREATE INDEX "loyalty_lot_fifo" ON "loyalty_points_lot" USING btree ("environment_id","member_id","status","expires_at","available_at","id");--> statement-breakpoint
CREATE INDEX "loyalty_lot_release" ON "loyalty_points_lot" USING btree ("environment_id","status","available_at") WHERE "loyalty_points_lot"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "loyalty_lot_expiry" ON "loyalty_points_lot" USING btree ("environment_id","status","expires_at") WHERE "loyalty_points_lot"."status" = 'available';--> statement-breakpoint
CREATE INDEX "loyalty_lot_order" ON "loyalty_points_lot" USING btree ("environment_id","order_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "loyalty_points_ledger" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "loyalty_points_lot" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));