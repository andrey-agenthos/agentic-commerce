import type { ApiClientOptions } from '@commerce/api-client';
import { useQuery } from '@tanstack/react-query';
import { dashboardContextQuery } from '../../dashboard';

/** What product screens read from the dashboard context: channels, units, locale, time zone. */
export function useStoreContext(api: ApiClientOptions) {
  const environmentId = api.environmentId ?? '';
  const { data } = useQuery({
    ...dashboardContextQuery(api, environmentId),
    enabled: !!environmentId,
  });
  return {
    channels: data?.channels ?? [],
    timeZone: data?.store_settings.timezone ?? 'UTC',
    locale: data?.i18n.formatting_locale ?? 'en',
    weightUnit: data?.store_settings.weight_unit ?? 'kg',
    dimensionUnit: data?.store_settings.dimension_unit ?? 'cm',
  };
}

export function useChannels(api: ApiClientOptions) {
  return useStoreContext(api).channels;
}
