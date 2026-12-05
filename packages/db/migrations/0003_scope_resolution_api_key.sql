-- F04.2 / 06 TN-09: finding an API key by its hash establishes the scope, so it cannot run in one.
-- SECURITY DEFINER functions owned by commerce_owner (no FORCE ROW LEVEL SECURITY, so the owner
-- reads across tenants). They take one value and return ids and status only, never the hash.
CREATE SCHEMA IF NOT EXISTS scope_resolution;--> statement-breakpoint
REVOKE ALL ON SCHEMA scope_resolution FROM PUBLIC;--> statement-breakpoint
GRANT USAGE ON SCHEMA scope_resolution TO commerce_app, commerce_platform;--> statement-breakpoint
CREATE FUNCTION scope_resolution.api_key_by_hash(p_secret_hash bytea)
RETURNS TABLE (
  id uuid,
  organization_id uuid,
  store_id uuid,
  environment_id uuid,
  kind text,
  status text,
  expires_at timestamptz,
  overlap_ends_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT k.id, k.organization_id, k.store_id, k.environment_id, k.kind, k.status, k.expires_at, k.overlap_ends_at
  FROM public.api_key k
  WHERE k.secret_hash = p_secret_hash
$$;--> statement-breakpoint
CREATE FUNCTION scope_resolution.api_key_by_publishable_token(p_token text)
RETURNS TABLE (
  id uuid,
  organization_id uuid,
  store_id uuid,
  environment_id uuid,
  kind text,
  status text,
  expires_at timestamptz,
  overlap_ends_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT k.id, k.organization_id, k.store_id, k.environment_id, k.kind, k.status, k.expires_at, k.overlap_ends_at
  FROM public.api_key k
  WHERE k.publishable_token = p_token
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.api_key_by_hash(bytea) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.api_key_by_publishable_token(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.api_key_by_hash(bytea) TO commerce_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.api_key_by_publishable_token(text) TO commerce_app;
