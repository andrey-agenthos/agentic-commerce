import { userPreferenceGet, userPreferenceSet } from '@commerce/contracts';
import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions, type QueryClient } from '@tanstack/react-query';

/** The caller's preferences for these keys; one cache entry per set of keys. */
export function preferencesQuery(
  api: ApiClientOptions,
  environmentId: string,
  keys: readonly string[],
) {
  return queryOptions({
    ...operationQueryOptions({ ...api, environmentId }, userPreferenceGet, { keys: [...keys] }),
    staleTime: 60_000,
  });
}

/** Stores one preference and puts the value into every cached read that holds the key. */
export async function savePreference(
  api: ApiClientOptions,
  environmentId: string,
  queryClient: QueryClient,
  key: string,
  value: unknown,
): Promise<void> {
  queryClient.setQueriesData<{ values: Record<string, unknown>; defaults: string[] }>(
    { queryKey: [userPreferenceGet.name] },
    (current) =>
      current && key in current.values
        ? {
            values: { ...current.values, [key]: value },
            defaults: current.defaults.filter((item) => item !== key),
          }
        : current,
  );
  await callOperation({ ...api, environmentId }, userPreferenceSet, { items: [{ key, value }] });
}
