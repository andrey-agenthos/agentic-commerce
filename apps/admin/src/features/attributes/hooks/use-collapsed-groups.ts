import { ENVIRONMENT_PREFERENCES } from '@commerce/contracts';
import type { ApiClientOptions } from '@commerce/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { preferencesQuery, savePreference } from '../../../shared/preferences';

const KEY = 'attributes.collapsed_groups';

/**
 * Which attribute group cards the user collapsed (F06 §12.4.1), kept per user in `user_preference`.
 * A group the user never toggled uses its `is_collapsed_by_default`.
 */
export function useCollapsedGroups(api: ApiClientOptions, environmentId: string) {
  const queryClient = useQueryClient();
  const query = useQuery({ ...preferencesQuery(api, environmentId, [KEY]), retry: false });
  const parsed = ENVIRONMENT_PREFERENCES[KEY].schema.safeParse(query.data?.values[KEY]);
  const stored: Readonly<Record<string, boolean>> = parsed.success ? parsed.data : {};
  return {
    isCollapsed: (groupId: string, byDefault: boolean) => stored[groupId] ?? byDefault,
    setCollapsed: (groupId: string, collapsed: boolean) => {
      // savePreference updates only cached reads that already hold the key; seed it first.
      queryClient.setQueryData(preferencesQuery(api, environmentId, [KEY]).queryKey, (current) =>
        current ? { ...current, values: { ...current.values, [KEY]: stored } } : current,
      );
      void savePreference(api, environmentId, queryClient, KEY, {
        ...stored,
        [groupId]: collapsed,
      }).catch(() => undefined);
    },
  };
}
