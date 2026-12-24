import type { ApiClientOptions } from '@commerce/api-client';
import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { can, dashboardContextQuery } from '../../dashboard';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

export type SearchApi = ApiClientOptions & { environmentId: string };

/** The API client of the current environment. */
export function useSearchApi(): SearchApi {
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  return { ...router.options.context.api, environmentId };
}

/** `/{org}/{store}/{env}` of the current store. */
export function useStoreBase(): string {
  const { orgSlug, storeSlug, envSlug } = storeRoute.useParams();
  return `/${orgSlug}/${storeSlug}/${envSlug}`;
}

/** The `$orgSlug/$storeSlug/$envSlug` params of the current store, for typed links. */
export function useStoreParams() {
  return storeRoute.useParams();
}

/** The dashboard context (channels, locales, time zone) and the search permissions. */
export function useSearchContext() {
  const api = useSearchApi();
  const { data } = useSuspenseQuery(dashboardContextQuery(api, api.environmentId));
  return {
    dashboard: data,
    canWrite: can(data.permissions, 'search_settings:write'),
    canReindex: can(data.permissions, 'search_settings:reindex'),
    canReadCategories: can(data.permissions, 'categories:read'),
    canWriteCategories: can(data.permissions, 'categories:write'),
  };
}
