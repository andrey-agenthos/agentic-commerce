import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { can, dashboardContextQuery } from '../../dashboard';
import { warehouseChoicesQuery } from '../api/queries';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** The API client of the environment, its dashboard context and its warehouses by name. */
export function useInventory() {
  const router = useRouter();
  const { orgSlug, storeSlug, envSlug } = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data } = useQuery({
    ...warehouseChoicesQuery(api, environmentId),
    enabled: can(dashboard.permissions, 'warehouses:read'),
  });
  const warehouses = data?.items ?? [];
  const names = new Map(warehouses.map((item) => [item.id, item.name]));
  return {
    client: { ...api, environmentId },
    environmentId,
    dashboard,
    base: `/${orgSlug}/${storeSlug}/${envSlug}`,
    warehouses,
    /** The id stands in for a reader who may not see warehouses. */
    warehouseName: (id: string) => names.get(id) ?? id,
    allowed: (permission: string) => can(dashboard.permissions, permission),
  };
}
