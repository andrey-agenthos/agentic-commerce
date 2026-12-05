-- F02.4: rules of role assignments that a CHECK cannot express (F02 5.7, BR-F02-30) and the count
-- of owned organizations by Owner role.

-- An org-level role is assigned at organization scope, and a member holds exactly one of them.
CREATE FUNCTION check_role_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_level text;
BEGIN
  SELECT level INTO v_level FROM role WHERE id = NEW.role_id;
  IF v_level = 'org' THEN
    IF NEW.scope_type <> 'organization' THEN
      RAISE EXCEPTION 'an organization-level role is assigned at organization scope'
        USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (
      SELECT 1 FROM role_assignment a JOIN role r ON r.id = a.role_id
       WHERE a.member_id = NEW.member_id AND r.level = 'org' AND a.id <> NEW.id
    ) THEN
      RAISE EXCEPTION 'a member holds exactly one organization-level role'
        USING ERRCODE = 'unique_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER role_assignment_check BEFORE INSERT OR UPDATE OF role_id, scope_type, member_id
  ON "role_assignment" FOR EACH ROW EXECUTE FUNCTION check_role_assignment();--> statement-breakpoint

-- role.assignment_count is a cache of the members holding the role.
CREATE FUNCTION maintain_role_assignment_count() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    UPDATE role SET assignment_count = (
      SELECT count(DISTINCT member_id) FROM role_assignment WHERE role_id = NEW.role_id
    ) WHERE id = NEW.role_id;
  END IF;
  IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND OLD.role_id <> NEW.role_id) THEN
    UPDATE role SET assignment_count = (
      SELECT count(DISTINCT member_id) FROM role_assignment WHERE role_id = OLD.role_id
    ) WHERE id = OLD.role_id;
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER role_assignment_count AFTER INSERT OR UPDATE OR DELETE ON "role_assignment"
  FOR EACH ROW EXECUTE FUNCTION maintain_role_assignment_count();--> statement-breakpoint

-- BR-F02-01: organizations the user owns. An Owner role assignment decides; a member bootstrapped
-- by organization.create who has no assignment at all still counts (organizations whose roles
-- were not seeded).
CREATE OR REPLACE FUNCTION scope_resolution.owned_organization_count(p_user_id uuid)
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
$$;
