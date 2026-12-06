import type { ApiClientOptions } from '@commerce/api-client';
import { evaluatePermissionExpression, type Organization } from '@commerce/contracts';
import { useSuspenseQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { organizationQuery } from './queries';

export type OrgContext = {
  /** The api client scoped to the organization (`X-Organization`). */
  api: ApiClientOptions;
  organization: Organization;
  /** True when the caller holds the organization permission code. */
  can: (code: string) => boolean;
};

/** The organization of the route, its api client and what the caller may do in it (F25 BR-F25-10). */
export function useOrg(orgSlug: string): OrgContext {
  const router = useRouter();
  const api = { ...router.options.context.api, organization: orgSlug };
  const organization = useSuspenseQuery(organizationQuery(api, orgSlug)).data;
  const permissions = new Set(organization.my_permissions ?? []);
  return {
    api,
    organization,
    can: (code) => evaluatePermissionExpression(code, permissions),
  };
}
