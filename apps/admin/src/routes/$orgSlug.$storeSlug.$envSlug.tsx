import { createFileRoute, notFound } from '@tanstack/react-router';
import { StoreShell } from '../app/store-shell';
import {
  RESERVED_ORG_SLUGS,
  dashboardContextQuery,
  resolveStoreLocation,
  switchTargetsQuery,
} from '../features/dashboard';

/** The store dashboard: the slugs in the URL pick exactly one environment (BR-F25-01, T-5). */
export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug')({
  beforeLoad: async ({ context, params }) => {
    if (RESERVED_ORG_SLUGS.has(params.orgSlug)) throw notFound();
    const targets = await context.queryClient.query(switchTargetsQuery(context.api));
    const resolved = resolveStoreLocation(targets, params);
    if (!resolved) throw notFound();
    // Permissions and settings are needed by everything below, so they load before the page.
    await context.queryClient.query(dashboardContextQuery(context.api, resolved.environment.id));
    return {
      environmentId: resolved.environment.id,
      organizationId: resolved.organization.id,
      storeId: resolved.store.id,
    };
  },
  component: StoreShell,
});
