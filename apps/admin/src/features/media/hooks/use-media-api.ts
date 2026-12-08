import type { ApiClientOptions } from '@commerce/api-client';
import { getRouteApi, useRouter } from '@tanstack/react-router';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** The API client of the current environment. */
export function useMediaApi(): ApiClientOptions {
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  return { ...router.options.context.api, environmentId };
}

/** `/{org}/{store}/{env}` of the current store. */
export function useStoreBase(): string {
  const { orgSlug, storeSlug, envSlug } = storeRoute.useParams();
  return `/${orgSlug}/${storeSlug}/${envSlug}`;
}
