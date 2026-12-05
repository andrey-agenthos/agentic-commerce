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
