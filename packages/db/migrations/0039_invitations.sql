CREATE TABLE "invitation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_type" text,
	"created_by_id" uuid,
	"updated_by_type" text,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"organization_id" uuid DEFAULT current_setting('app.organization_id')::uuid NOT NULL,
	"email" "citext" NOT NULL,
	"token_hash" "bytea" NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"assignments" jsonb NOT NULL,
	"message" text,
	"requires_sso_connection_id" uuid,
	"invited_by_user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone DEFAULT now() + interval '7 days' NOT NULL,
	"send_count" integer DEFAULT 1 NOT NULL,
	"last_sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_delivery_status" text,
	"accepted_at" timestamp with time zone,
	"accepted_user_id" uuid,
	"member_id" uuid,
	"revoked_at" timestamp with time zone,
	"revoked_by_user_id" uuid,
	CONSTRAINT "invitation_status_enum" CHECK ("invitation"."status" IN ('pending', 'accepted', 'declined', 'revoked', 'expired')),
	CONSTRAINT "invitation_send_count_range" CHECK ("invitation"."send_count" between 1 and 5),
	CONSTRAINT "invitation_message_length" CHECK (char_length("invitation"."message") <= 500),
	CONSTRAINT "invitation_email_length" CHECK (char_length("invitation"."email") <= 254),
	CONSTRAINT "invitation_assignments_array" CHECK (jsonb_typeof("invitation"."assignments") = 'array')
);
--> statement-breakpoint
ALTER TABLE "invitation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_invited_by_user_id_user_account_id_fk" FOREIGN KEY ("invited_by_user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_accepted_user_id_user_account_id_fk" FOREIGN KEY ("accepted_user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_revoked_by_user_id_user_account_id_fk" FOREIGN KEY ("revoked_by_user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_invitation_token" ON "invitation" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_invitation_pending_email" ON "invitation" USING btree ("organization_id","email") WHERE "invitation"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "ix_invitation_status" ON "invitation" USING btree ("organization_id","status","created_at" desc);--> statement-breakpoint
CREATE INDEX "ix_invitation_expiry" ON "invitation" USING btree ("expires_at") WHERE "invitation"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "ix_invitation_email" ON "invitation" USING btree ("email") WHERE "invitation"."status" = 'pending';--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "invitation" AS PERMISSIVE FOR ALL TO public USING (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));
--> statement-breakpoint
-- F02.6: the member's invitation id and the invitation's member id point at each other.
ALTER TABLE "organization_member" ADD CONSTRAINT "organization_member_invitation_id_fk"
  FOREIGN KEY ("invitation_id") REFERENCES "invitation"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_member_id_fk"
  FOREIGN KEY ("member_id") REFERENCES "organization_member"("id") ON DELETE SET NULL;--> statement-breakpoint
-- The accept page and the invitation operations find an invitation by the hash of its token before
-- any organization scope exists (06 TN-09): SECURITY DEFINER, returns what routing needs only.
CREATE FUNCTION scope_resolution.invitation_by_token(p_token_hash bytea)
RETURNS TABLE (id uuid, organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT i.id, i.organization_id FROM public.invitation i WHERE i.token_hash = p_token_hash
$$;--> statement-breakpoint
-- Pending invitations addressed to an email (shown to a user after sign-up, BR-F02-12).
CREATE FUNCTION scope_resolution.pending_invitations_for_email(p_email text)
RETURNS TABLE (id uuid, organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT i.id, i.organization_id FROM public.invitation i
   WHERE i.email = p_email::citext AND i.status = 'pending' AND i.expires_at > now()
$$;--> statement-breakpoint
-- The sweepers (BR-F02-37, §7.3) find organizations with work to do without a scope.
CREATE FUNCTION scope_resolution.organizations_with_expired_assignments(p_limit integer)
RETURNS TABLE (organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT DISTINCT a.organization_id FROM public.role_assignment a
   WHERE a.expires_at IS NOT NULL AND a.expires_at <= now() LIMIT p_limit
$$;--> statement-breakpoint
CREATE FUNCTION scope_resolution.organizations_with_expired_invitations(p_limit integer)
RETURNS TABLE (organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT DISTINCT i.organization_id FROM public.invitation i
   WHERE i.status = 'pending' AND i.expires_at <= now() LIMIT p_limit
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.invitation_by_token(bytea) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.pending_invitations_for_email(text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.organizations_with_expired_assignments(integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.organizations_with_expired_invitations(integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.invitation_by_token(bytea) TO commerce_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.pending_invitations_for_email(text) TO commerce_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.organizations_with_expired_assignments(integer) TO commerce_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.organizations_with_expired_invitations(integer) TO commerce_app;
--> statement-breakpoint
-- Channel ids named by a role assignment must belong to its environment (F02 5.7, BR-F02-36). The
-- channel table is class E, so the organization scope cannot read it: this returns the ids that
-- exist in the environment and nothing else.
CREATE FUNCTION scope_resolution.channels_of_environment(p_environment_id uuid, p_ids uuid[])
RETURNS TABLE (id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT c.id FROM public.channel c WHERE c.environment_id = p_environment_id AND c.id = ANY (p_ids)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.channels_of_environment(uuid, uuid[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.channels_of_environment(uuid, uuid[]) TO commerce_app;
--> statement-breakpoint
-- organization.accept_ownership arrives with a token and no organization scope (F02 8.8, BR-F02-08).
CREATE FUNCTION scope_resolution.organization_by_ownership_token(p_token_hash bytea)
RETURNS TABLE (organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT o.id FROM public.organization o
   WHERE o.ownership_transfer_token_hash = p_token_hash AND o.status <> 'deleted'
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION scope_resolution.organization_by_ownership_token(bytea) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION scope_resolution.organization_by_ownership_token(bytea) TO commerce_app;
