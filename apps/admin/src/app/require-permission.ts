import { dashboardContextQuery, ForbiddenError, can } from '../features/dashboard';
import type { MessageDescriptor } from '../shared/i18n';
import type { RouterContext } from './router-context';

/**
 * Called from a route's `beforeLoad`: a user without the permission gets the 403 page and the
 * route's loader and page never run, so no data is fetched (BR-F25-14, AC-F25-28).
 */
export async function requirePermission(
  context: RouterContext & { environmentId: string },
  permission: string,
  section: MessageDescriptor,
): Promise<void> {
  const dashboard = await context.queryClient.query(
    dashboardContextQuery(context.api, context.environmentId),
  );
  if (!can(dashboard.permissions, permission)) throw new ForbiddenError(permission, section);
}

/** As {@link requirePermission}, for an area that any one of several permissions opens. */
export async function requireAnyPermission(
  context: RouterContext & { environmentId: string },
  permissions: readonly [string, ...string[]],
  section: MessageDescriptor,
): Promise<void> {
  const dashboard = await context.queryClient.query(
    dashboardContextQuery(context.api, context.environmentId),
  );
  if (!permissions.some((permission) => can(dashboard.permissions, permission))) {
    throw new ForbiddenError(permissions[0], section);
  }
}
