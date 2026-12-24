CREATE TABLE "loyalty_tier" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	"updated_by_type" text,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"private_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"program_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"rank" smallint NOT NULL,
	"threshold_value" numeric(19, 4) DEFAULT '0' NOT NULL,
	"retention_threshold_value" numeric(19, 4),
	"is_invite_only" boolean DEFAULT false NOT NULL,
	"earn_multiplier" numeric(6, 3) DEFAULT '1.000' NOT NULL,
	"benefits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"color_hex" char(7),
	"status" text DEFAULT 'active' NOT NULL,
	CONSTRAINT "loyalty_tier_status" CHECK ("loyalty_tier"."status" in ('active', 'archived')),
	CONSTRAINT "loyalty_tier_values" CHECK ("loyalty_tier"."rank" between 0 and 40 and "loyalty_tier"."threshold_value" >= 0
        and ("loyalty_tier"."rank" <> 0 or "loyalty_tier"."threshold_value" = 0)
        and ("loyalty_tier"."retention_threshold_value" is null or "loyalty_tier"."retention_threshold_value" <= "loyalty_tier"."threshold_value")
        and "loyalty_tier"."earn_multiplier" between 1 and 10
        and length("loyalty_tier"."name") between 1 and 64
        and ("loyalty_tier"."description" is null or length("loyalty_tier"."description") <= 1000)
        and ("loyalty_tier"."color_hex" is null or "loyalty_tier"."color_hex" ~ '^#[0-9A-Fa-f]{6}$'))
);
--> statement-breakpoint
ALTER TABLE "loyalty_tier" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "loyalty_tier_history" (
	"id" uuid PRIMARY KEY NOT NULL,
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"from_tier_id" uuid,
	"to_tier_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"reason" text NOT NULL,
	"qualifying_value" numeric(19, 4),
	"period_start" date,
	"period_end" date,
	"locked_until" date,
	"note" text,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_tier_history_direction" CHECK ("loyalty_tier_history"."direction" in ('initial', 'upgrade', 'downgrade', 'lateral')),
	CONSTRAINT "loyalty_tier_history_reason" CHECK ("loyalty_tier_history"."reason" in ('qualification', 'grace_expired', 'period_reset', 'manual', 'program_change', 'import')),
	CONSTRAINT "loyalty_tier_history_note" CHECK ("loyalty_tier_history"."note" is null or length("loyalty_tier_history"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "loyalty_tier_history" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "loyalty_tier" ADD CONSTRAINT "loyalty_tier_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_tier" ADD CONSTRAINT "loyalty_tier_program_id_loyalty_program_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."loyalty_program"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_tier_history" ADD CONSTRAINT "loyalty_tier_history_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_tier_history" ADD CONSTRAINT "loyalty_tier_history_member_id_loyalty_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."loyalty_member"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_tier_history" ADD CONSTRAINT "loyalty_tier_history_from_tier_id_loyalty_tier_id_fk" FOREIGN KEY ("from_tier_id") REFERENCES "public"."loyalty_tier"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_tier_history" ADD CONSTRAINT "loyalty_tier_history_to_tier_id_loyalty_tier_id_fk" FOREIGN KEY ("to_tier_id") REFERENCES "public"."loyalty_tier"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "loyalty_tier_rank" ON "loyalty_tier" USING btree ("environment_id","program_id","rank") WHERE "loyalty_tier"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "loyalty_tier_name" ON "loyalty_tier" USING btree ("environment_id","program_id",lower("name")) WHERE "loyalty_tier"."status" = 'active';--> statement-breakpoint
CREATE INDEX "loyalty_tier_history_member" ON "loyalty_tier_history" USING btree ("environment_id","member_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "loyalty_tier_history_tier" ON "loyalty_tier_history" USING btree ("environment_id","to_tier_id","occurred_at");--> statement-breakpoint
ALTER TABLE "loyalty_member" ADD CONSTRAINT "loyalty_member_tier_id_loyalty_tier_id_fk" FOREIGN KEY ("tier_id") REFERENCES "public"."loyalty_tier"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "loyalty_tier" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "loyalty_tier_history" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));