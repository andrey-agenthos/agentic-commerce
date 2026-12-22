import type { ApiClientOptions } from '@commerce/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { preferencesQuery, savePreference } from './queries';

const KEY = 'campaigns.technical_details';

export function technicalDetailsQuery(api: ApiClientOptions, environmentId: string) {
  return preferencesQuery(api, environmentId, [KEY]);
}

/**
 * F19 §12.0.2 *Show technical details*, a per-user switch that is off by default. It only adds
 * information, so a screen that cannot read it shows the plain view.
 */
export function useTechnicalDetails(
  api: ApiClientOptions,
  environmentId: string,
): [boolean, (on: boolean) => void] {
  const queryClient = useQueryClient();
  const { data } = useQuery(technicalDetailsQuery(api, environmentId));
  return [
    data?.values[KEY] === true,
    (on) => {
      void savePreference(api, environmentId, queryClient, KEY, on);
    },
  ];
}
