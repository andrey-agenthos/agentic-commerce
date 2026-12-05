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
-- Organizations the user owns: an Owner role assignment decides; a member bootstrapped by
-- organization.create with no assignment at all (roles not seeded) still counts.
CREATE FUNCTION scope_resolution.owned_organization_count(p_user_id uuid)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT count(*)::integer
  FROM public.organization_member m
  JOIN public.organization o ON o.id = m.organization_id
  WHERE m.user_account_id = p_user_id AND o.status <> 'deleted'
    AND (
      EXISTS (
        SELECT 1 FROM public.role_assignment a JOIN public.role r ON r.id = a.role_id
         WHERE a.member_id = m.id AND r.key = 'owner'
      )
      OR (
        m.source = 'owner_bootstrap'
        AND NOT EXISTS (SELECT 1 FROM public.role_assignment a WHERE a.member_id = m.id)
      )
    )
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.memberships_of_user(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.membership_of_user(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.owned_organization_count(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.memberships_of_user(uuid) TO commerce_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.membership_of_user(uuid, uuid) TO commerce_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.owned_organization_count(uuid) TO commerce_app;--> statement-breakpoint
-- F02.4: the organization-level role of a user in each of their organizations, for the switcher
-- (`organization.list_mine`), which runs before any organization scope exists (06 TN-09).
CREATE FUNCTION scope_resolution.org_roles_of_user(p_user_id uuid)
RETURNS TABLE (organization_id uuid, role_id uuid, role_key text, role_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT m.organization_id, r.id, r.key, r.name
  FROM public.organization_member m
  JOIN public.role_assignment a ON a.member_id = m.id
  JOIN public.role r ON r.id = a.role_id AND r.level = 'org'
  WHERE m.user_account_id = p_user_id
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.org_roles_of_user(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.org_roles_of_user(uuid) TO commerce_app;
