import { meQueryOptions } from '@commerce/api-client';
import { useSuspenseQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';

/** The API options of the router; account screens are outside any organization. */
export function useAccountApi() {
  return useRouter().options.context.api;
}

/** The signed-in user (`me.get`); the route loader has already filled the cache. */
export function useMe() {
  const api = useAccountApi();
  const { data } = useSuspenseQuery(meQueryOptions(api));
  return data;
}
