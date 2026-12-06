import { ForbiddenError, can } from '../features/dashboard';
import type { MessageDescriptor } from '../shared/i18n';
import { organizationQuery } from '../shared/org-access';
import type { RouterContext } from './router-context';

/**
 * Called from the `beforeLoad` of an organization route: a user without the organization
 * permission gets the 403 page and nothing of the page is fetched (BR-F25-14).
 */
export async function requireOrgPermission(
  context: RouterContext,
  orgSlug: string,
  permission: string,
  section: MessageDescriptor,
): Promise<void> {
  const organization = await context.queryClient.query(organizationQuery(context.api, orgSlug));
  if (!can(organization.my_permissions ?? [], permission)) {
    throw new ForbiddenError(permission, section);
  }
}
