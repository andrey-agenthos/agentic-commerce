CREATE TABLE "exchange_rate" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"base_currency" char(3) NOT NULL,
	"quote_currency" char(3) NOT NULL,
	"rate" numeric(20, 10) NOT NULL,
	"source" text NOT NULL,
	"provider" text,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_on" date NOT NULL,
	"fetched_at" timestamp with time zone,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	CONSTRAINT "exchange_rate_currencies_differ" CHECK ("exchange_rate"."base_currency" <> "exchange_rate"."quote_currency"),
	CONSTRAINT "exchange_rate_positive" CHECK ("exchange_rate"."rate" > 0 and "exchange_rate"."rate" <= 1000000000),
	CONSTRAINT "exchange_rate_source_enum" CHECK ("exchange_rate"."source" in ('manual', 'provider', 'derived')),
	CONSTRAINT "exchange_rate_note_length" CHECK (char_length("exchange_rate"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "exchange_rate" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "exchange_rate" ADD CONSTRAINT "exchange_rate_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exchange_rate" ADD CONSTRAINT "exchange_rate_base_currency_currency_code_fk" FOREIGN KEY ("base_currency") REFERENCES "public"."currency"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exchange_rate" ADD CONSTRAINT "exchange_rate_quote_currency_currency_code_fk" FOREIGN KEY ("quote_currency") REFERENCES "public"."currency"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_xr" ON "exchange_rate" USING btree ("environment_id","base_currency","quote_currency","effective_from");--> statement-breakpoint
CREATE INDEX "ix_xr_lookup" ON "exchange_rate" USING btree ("environment_id","base_currency","quote_currency","effective_from" desc);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "exchange_rate" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));