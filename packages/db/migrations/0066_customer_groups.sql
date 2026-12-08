CREATE TABLE "customer_group" (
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
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text,
	"kind" text DEFAULT 'static' NOT NULL,
	"rules" jsonb,
	"status" text DEFAULT 'active' NOT NULL,
	"color" text,
	"auto_assign_on_signup" boolean DEFAULT false NOT NULL,
	"is_storefront_visible" boolean DEFAULT false NOT NULL,
	"member_count" integer DEFAULT 0 NOT NULL,
	"recompute_status" text DEFAULT 'idle' NOT NULL,
	"recompute_due_at" timestamp with time zone,
	"recompute_attempts" smallint DEFAULT 0 NOT NULL,
	"last_recomputed_at" timestamp with time zone,
	"last_recompute_error" text,
	"rules_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "customer_group_name_length" CHECK (char_length("customer_group"."name") BETWEEN 1 AND 100),
	CONSTRAINT "customer_group_description_length" CHECK ("customer_group"."description" IS NULL OR char_length("customer_group"."description") <= 1000),
	CONSTRAINT "customer_group_kind_valid" CHECK ("customer_group"."kind" IN ('static','rule_based')),
	CONSTRAINT "customer_group_status_valid" CHECK ("customer_group"."status" IN ('active','archived')),
	CONSTRAINT "customer_group_recompute_status_valid" CHECK ("customer_group"."recompute_status" IN ('idle','queued','running','failed')),
	CONSTRAINT "customer_group_color" CHECK ("customer_group"."color" IS NULL OR "customer_group"."color" ~ '^#[0-9a-f]{6}$'),
	CONSTRAINT "customer_group_rules_iff_rule_based" CHECK (("customer_group"."kind" = 'rule_based') = ("customer_group"."rules" IS NOT NULL)),
	CONSTRAINT "customer_group_auto_assign_static" CHECK (NOT "customer_group"."auto_assign_on_signup" OR "customer_group"."kind" = 'static')
);
--> statement-breakpoint
ALTER TABLE "customer_group" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "customer_group_member" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"customer_group_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"source" text NOT NULL,
	"rules_version" integer,
	"valid_until" timestamp with time zone,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"added_by_type" text,
	"added_by_id" uuid,
	CONSTRAINT "customer_group_member_environment_id_customer_group_id_customer_id_pk" PRIMARY KEY("environment_id","customer_group_id","customer_id"),
	CONSTRAINT "customer_group_member_source_valid" CHECK ("customer_group_member"."source" IN ('manual','rule','import','api','signup_default','merge'))
);
--> statement-breakpoint
ALTER TABLE "customer_group_member" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_group" ADD CONSTRAINT "customer_group_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_group_member" ADD CONSTRAINT "customer_group_member_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_group_member" ADD CONSTRAINT "customer_group_member_customer_group_id_customer_group_id_fk" FOREIGN KEY ("customer_group_id") REFERENCES "public"."customer_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_group_member" ADD CONSTRAINT "customer_group_member_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_customer_group_slug" ON "customer_group" USING btree ("environment_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_customer_group_name" ON "customer_group" USING btree ("environment_id",lower("name"));--> statement-breakpoint
CREATE INDEX "ix_customer_group_recompute" ON "customer_group" USING btree ("recompute_status") WHERE "customer_group"."recompute_status" in ('queued','failed');--> statement-breakpoint
CREATE INDEX "ix_cgm_customer" ON "customer_group_member" USING btree ("environment_id","customer_id");--> statement-breakpoint
ALTER TABLE "price_list_assignment" ADD CONSTRAINT "price_list_assignment_customer_group_id_customer_group_id_fk" FOREIGN KEY ("customer_group_id") REFERENCES "public"."customer_group"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_group" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_group_member" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));