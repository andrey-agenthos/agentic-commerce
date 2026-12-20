CREATE TABLE "review_request" (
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
	"order_id" uuid NOT NULL,
	"fulfillment_id" uuid NOT NULL,
	"customer_id" uuid,
	"email" "citext",
	"basis" text NOT NULL,
	"base_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"skip_reason" text,
	"sent_at" timestamp with time zone,
	"product_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"order_lines" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"token_hash" text,
	"token_expires_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "review_request" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "review_request" ADD CONSTRAINT "review_request_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_request" ADD CONSTRAINT "review_request_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "review_request_fulfillment_unique" ON "review_request" USING btree ("environment_id","fulfillment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "review_request_token_unique" ON "review_request" USING btree ("token_hash") WHERE "review_request"."token_hash" is not null;--> statement-breakpoint
CREATE INDEX "review_request_due" ON "review_request" USING btree ("environment_id","status","base_at");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "review_request" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));