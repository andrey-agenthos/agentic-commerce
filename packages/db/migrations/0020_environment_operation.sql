CREATE TABLE "environment_operation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"environment_id" uuid,
	"source_environment_id" uuid,
	"snapshot_id" uuid,
	"pre_operation_snapshot_id" uuid,
	"type" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"progress_percent" integer DEFAULT 0 NOT NULL,
	"result" jsonb,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error_code" text,
	"error_message" text,
	"scheduled_for" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"requested_by_type" text NOT NULL,
	"requested_by_id" uuid,
	"idempotency_key" text,
	"is_mutating" boolean NOT NULL,
	"lease_owner" text,
	"lease_expires_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "environment_operation_environment_set" CHECK ("environment_operation"."environment_id" is not null),
	CONSTRAINT "environment_operation_progress_range" CHECK ("environment_operation"."progress_percent" between 0 and 100),
	CONSTRAINT "environment_operation_type_enum" CHECK ("environment_operation"."type" IN ('provision', 'clone', 'reset', 'snapshot', 'restore', 'delete', 'purge', 'upgrade', 'promote_config', 'maintenance', 'change_type')),
	CONSTRAINT "environment_operation_status_enum" CHECK ("environment_operation"."status" IN ('pending', 'scheduled', 'running', 'awaiting_input', 'succeeded', 'failed', 'canceled', 'rolled_back'))
);
--> statement-breakpoint
ALTER TABLE "environment_operation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "environment_operation" ADD CONSTRAINT "environment_operation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment_operation" ADD CONSTRAINT "environment_operation_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment_operation" ADD CONSTRAINT "environment_operation_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment_operation" ADD CONSTRAINT "environment_operation_source_environment_id_environment_id_fk" FOREIGN KEY ("source_environment_id") REFERENCES "public"."environment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_environment_operation_env" ON "environment_operation" USING btree ("environment_id","created_at" desc);--> statement-breakpoint
CREATE INDEX "ix_environment_operation_org" ON "environment_operation" USING btree ("organization_id","created_at" desc);--> statement-breakpoint
CREATE INDEX "ix_environment_operation_due" ON "environment_operation" USING btree ("status","scheduled_for") WHERE "environment_operation"."status" in ('pending','scheduled');--> statement-breakpoint
CREATE UNIQUE INDEX "ux_environment_operation_mutating" ON "environment_operation" USING btree ("environment_id") WHERE "environment_operation"."is_mutating" and "environment_operation"."status" in ('pending','running','awaiting_input');--> statement-breakpoint
CREATE UNIQUE INDEX "ux_environment_operation_idempotency" ON "environment_operation" USING btree ("environment_id","type","idempotency_key") WHERE "environment_operation"."idempotency_key" is not null;--> statement-breakpoint
CREATE INDEX "ix_environment_operation_source" ON "environment_operation" USING btree ("source_environment_id") WHERE "environment_operation"."status" in ('running','awaiting_input');--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "environment_operation" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));--> statement-breakpoint
-- F02.13 / 06 TN-09: finding an environment by id or by API hostname establishes the scope, so it
-- cannot run in one. SECURITY DEFINER functions like the API key lookups in 0003: one value in,
-- ids, type and status out.
CREATE FUNCTION scope_resolution.environment_by_id(p_environment_id uuid)
RETURNS TABLE (
  id uuid, organization_id uuid, store_id uuid, type text, status text, slug text, region_code text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT e.id, e.organization_id, e.store_id, e.type, e.status, e.slug, e.region_code
  FROM public.environment e
  WHERE e.id = p_environment_id
$$;
--> statement-breakpoint
-- `{slug}.{region}.api.<platform-domain>`: the current slug, or the previous one for 30 days after a rename (BR-F02-54).
CREATE FUNCTION scope_resolution.environment_by_host(p_slug text, p_region_code text)
RETURNS TABLE (
  id uuid, organization_id uuid, store_id uuid, type text, status text, slug text, region_code text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT e.id, e.organization_id, e.store_id, e.type, e.status, e.slug, e.region_code
  FROM public.environment e
  WHERE e.region_code = p_region_code
    AND e.status <> 'deleted'
    AND (e.slug = p_slug
         OR (e.previous_slug = p_slug AND e.previous_slug_expires_at > now()))
  ORDER BY (e.slug = p_slug) DESC
  LIMIT 1
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.environment_by_id(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.environment_by_host(text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.environment_by_id(uuid) TO commerce_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.environment_by_host(text, text) TO commerce_app;
--> statement-breakpoint
-- Environment slugs are unique across organizations (the API hostname label), but RLS hides other
-- organizations' rows; creating an environment asks this function whether a slug is free.
CREATE FUNCTION scope_resolution.environment_slug_taken(p_slug text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.environment e WHERE e.slug = p_slug AND e.status <> 'deleted')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.environment_slug_taken(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.environment_slug_taken(text) TO commerce_app;
--> statement-breakpoint
-- F02.13: the organizations, stores and environments a user can open from the header switchers
-- (`dashboard.switch_targets`). It spans organizations, so it runs before any scope exists
-- (06 TN-09). A store or environment appears when an active member holds a role assignment that
-- covers it (F02 §8.1 `covers`: organization, store or environment scope, and `environment_types`);
-- environments that are not usable (provisioning, failed, being deleted) are left out.
CREATE FUNCTION scope_resolution.switch_targets_of_user(p_user_id uuid)
RETURNS TABLE (
  organization_id uuid, organization_name text, organization_slug text,
  store_id uuid, store_name text, store_slug text,
  environment_id uuid, environment_name text, environment_slug text,
  environment_type text, environment_region text, environment_status text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT o.id, o.name, o.slug,
         s.id, s.name, s.slug,
         e.id, e.name, e.slug, e.type, e.region_code, e.status
  FROM public.organization_member m
  JOIN public.organization o ON o.id = m.organization_id AND o.status <> 'deleted'
  LEFT JOIN public.store s ON s.organization_id = o.id AND s.status <> 'deleted'
  LEFT JOIN public.environment e ON e.store_id = s.id AND e.status IN ('active', 'maintenance', 'suspended')
  WHERE m.user_account_id = p_user_id AND m.status = 'active'
    AND EXISTS (
      SELECT 1 FROM public.role_assignment a
       WHERE a.member_id = m.id
         AND (a.expires_at IS NULL OR a.expires_at > now())
         AND (a.environment_types IS NULL OR e.id IS NULL OR e.type = ANY (a.environment_types))
         AND (a.scope_type = 'organization'
              OR (a.scope_type = 'store' AND a.store_id = s.id)
              OR (a.scope_type = 'environment' AND a.environment_id = e.id))
    )
  ORDER BY o.name, s.sort, s.name, e.created_at
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.switch_targets_of_user(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.switch_targets_of_user(uuid) TO commerce_app;
