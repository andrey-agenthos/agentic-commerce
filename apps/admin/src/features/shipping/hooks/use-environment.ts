import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { dashboardContextQuery } from '../../dashboard';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** The API client of the environment and its dashboard context (channels, permissions, language). */
export function useEnvironment() {
  const router = useRouter();
  const { orgSlug, storeSlug, envSlug } = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  return {
    api,
    client: { ...api, environmentId },
    environmentId,
    dashboard,
    base: `/${orgSlug}/${storeSlug}/${envSlug}`,
  };
}
