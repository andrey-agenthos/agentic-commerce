-- F01.7: `scope_resolution.member_security_of_user` was added to 0041 after some databases had already
-- applied it, so those databases lack it. Idempotent: databases that ran the final 0041 keep their copy.
CREATE OR REPLACE FUNCTION scope_resolution.member_security_of_user(p_user_id uuid)
RETURNS TABLE (organization_id uuid, member_id uuid, status text, joined_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT m.organization_id, m.id, m.status, m.joined_at
  FROM public.organization_member m
  WHERE m.user_account_id = p_user_id
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.member_security_of_user(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.member_security_of_user(uuid) TO commerce_app;
