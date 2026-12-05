import type { ApiClientOptions } from '@commerce/api-client';
import { ChannelFilterPreferenceSchema } from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ALL_CHANNELS, type ChannelFilterStorage } from '../shared/channel-filter';
import { preferencesQuery, savePreference } from '../shared/preferences';

const KEY = 'context.channel_filter';

/**
 * The channel filter kept in `user_preference` (F25 12.3): per user and environment. Reading waits
 * for the first answer; until then, and when the preference cannot be read, the filter is "all".
 */
export function useServerChannelFilterStorage(
  api: ApiClientOptions,
  environmentId: string,
): ChannelFilterStorage {
  const queryClient = useQueryClient();
  const query = useQuery({ ...preferencesQuery(api, environmentId, [KEY]), retry: false });
  return {
    read: () => {
      const parsed = ChannelFilterPreferenceSchema.safeParse(query.data?.values[KEY]);
      return parsed.success ? parsed.data : ALL_CHANNELS;
    },
    write: (targetId, value) => {
      void savePreference(api, targetId, queryClient, KEY, value).catch(() => undefined);
    },
  };
}
