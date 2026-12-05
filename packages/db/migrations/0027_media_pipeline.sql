ALTER TABLE "asset_version" ADD COLUMN "pipeline_state" text DEFAULT 'queued' NOT NULL;--> statement-breakpoint
ALTER TABLE "asset_version" ADD COLUMN "pipeline_attempt" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "asset_version" ADD COLUMN "pipeline_next_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "asset_version" ADD COLUMN "pipeline_locked_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "asset_version" ADD COLUMN "pipeline_started_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "asset_version_pipeline_idx" ON "asset_version" USING btree ("pipeline_state","pipeline_next_at") WHERE "asset_version"."pipeline_state" in ('queued', 'running');--> statement-breakpoint
ALTER TABLE "asset_version" ADD CONSTRAINT "asset_version_pipeline_state_enum" CHECK ("asset_version"."pipeline_state" IN ('queued', 'running', 'done', 'failed'));