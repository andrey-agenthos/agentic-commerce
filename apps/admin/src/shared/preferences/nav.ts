import { ENVIRONMENT_PREFERENCES } from '@commerce/contracts';
import type { ApiClientOptions } from '@commerce/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { z } from 'zod';
import { preferencesQuery, savePreference } from './queries';

export type PinnedItem = z.infer<(typeof ENVIRONMENT_PREFERENCES)['nav.pinned']['schema']>[number];
export type RecentItem = z.infer<(typeof ENVIRONMENT_PREFERENCES)['nav.recent']['schema']>[number];

const KEYS = ['nav.pinned', 'nav.recent'] as const;
const MAX_RECENT = 20;

/** Adds a visit at the front, one entry per entity, newest first, at most 20. */
export function withRecentVisit(
  current: readonly RecentItem[],
  visit: RecentItem,
): readonly RecentItem[] {
  return [
    visit,
    ...current.filter(
      (item) => !(item.entity_type === visit.entity_type && item.entity_id === visit.entity_id),
    ),
  ].slice(0, MAX_RECENT);
}

/**
 * The caller's pinned navigation items and recently visited entities (F25 12.2, 12.4). A failed
 * read leaves both empty: they are conveniences, never a reason to block the shell.
 */
export function useNavPreferences(api: ApiClientOptions, environmentId: string) {
  const queryClient = useQueryClient();
  const query = useQuery({ ...preferencesQuery(api, environmentId, KEYS), retry: false });
  const pinned = ENVIRONMENT_PREFERENCES['nav.pinned'].schema.safeParse(
    query.data?.values['nav.pinned'],
  );
  const recent = ENVIRONMENT_PREFERENCES['nav.recent'].schema.safeParse(
    query.data?.values['nav.recent'],
  );
  const recentItems: readonly RecentItem[] = recent.success ? recent.data : [];
  return {
    pinned: pinned.success ? pinned.data : [],
    recent: recentItems,
    /** Records that the user opened an entity; a failed save is not worth an error. */
    recordVisit: (visit: RecentItem) => {
      void savePreference(
        api,
        environmentId,
        queryClient,
        'nav.recent',
        withRecentVisit(recentItems, visit),
      ).catch(() => undefined);
    },
  };
}
