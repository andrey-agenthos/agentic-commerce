-- F02.2 / 06 TN-09: which organizations a user belongs to is needed before any organization scope
-- exists (the switcher, `organization.get`, the ORGS_OWNED_PER_USER_MAX check of BR-F02-01), so it
-- cannot run in one. SECURITY DEFINER functions owned by commerce_owner, like the API key lookups
-- in 0003: they take the user (and optionally the organization) and return ids and statuses only.
CREATE FUNCTION scope_resolution.memberships_of_user(p_user_id uuid)
RETURNS TABLE (organization_id uuid, member_id uuid, status text, source text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT m.organization_id, m.id, m.status, m.source
  FROM public.organization_member m
  WHERE m.user_account_id = p_user_id
$$;--> statement-breakpoint
CREATE FUNCTION scope_resolution.membership_of_user(p_user_id uuid, p_organization_id uuid)
RETURNS TABLE (member_id uuid, status text, source text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT m.id, m.status, m.source
  FROM public.organization_member m
  WHERE m.user_account_id = p_user_id AND m.organization_id = p_organization_id
$$;--> statement-breakpoint
-- Organizations the user bootstrapped and still owns the creation of; F02.4 replaces this with the
-- count of Owner role assignments once roles exist.
CREATE FUNCTION scope_resolution.owned_organization_count(p_user_id uuid)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT count(*)::integer
  FROM public.organization_member m
  JOIN public.organization o ON o.id = m.organization_id
  WHERE m.user_account_id = p_user_id AND m.source = 'owner_bootstrap' AND o.status <> 'deleted'
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.memberships_of_user(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.membership_of_user(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.owned_organization_count(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.memberships_of_user(uuid) TO commerce_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.membership_of_user(uuid, uuid) TO commerce_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.owned_organization_count(uuid) TO commerce_app;
