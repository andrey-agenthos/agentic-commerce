import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { can, dashboardContextQuery } from '../../dashboard';
import { storeSettingsQuery } from '../api/queries';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** What every settings screen needs: the loaded settings, the environment and whether the user may write. */
export function useSettingsPage() {
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = useRouter().options.context;
  const { data: settings } = useSuspenseQuery(storeSettingsQuery(api, environmentId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  return { settings, environmentId, canWrite: can(dashboard.permissions, 'settings:write') };
}
