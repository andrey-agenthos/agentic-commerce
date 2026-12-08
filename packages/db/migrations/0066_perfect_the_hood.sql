CREATE TABLE "api_request_log" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"environment_id" uuid,
	"surface" text NOT NULL,
	"operation" text,
	"http_method" text NOT NULL,
	"path" text NOT NULL,
	"api_version" text,
	"status_code" smallint NOT NULL,
	"error_code" text,
	"duration_ms" integer NOT NULL,
	"query_cost" integer,
	"rate_limited" boolean DEFAULT false NOT NULL,
	"credential_type" text NOT NULL,
	"credential_id" uuid,
	"user_account_id" uuid,
	"app_id" uuid,
	"mcp_session_id" uuid,
	"channel_id" uuid,
	"client_request_id" text,
	"idempotency_key" text,
	"ip" "inet",
	"user_agent" text,
	"origin" text,
	"request_body" jsonb,
	"response_body" jsonb,
	"sampled_reason" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "api_request_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "api_request_log_env_started_idx" ON "api_request_log" USING btree ("environment_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "api_request_log_status_idx" ON "api_request_log" USING btree ("environment_id","status_code","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "api_request_log_credential_idx" ON "api_request_log" USING btree ("environment_id","credential_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "api_request_log_operation_idx" ON "api_request_log" USING btree ("environment_id","operation","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "api_request_log_client_request_idx" ON "api_request_log" USING btree ("client_request_id");--> statement-breakpoint
CREATE INDEX "api_request_log_org_started_idx" ON "api_request_log" USING btree ("organization_id","started_at");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "api_request_log" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));