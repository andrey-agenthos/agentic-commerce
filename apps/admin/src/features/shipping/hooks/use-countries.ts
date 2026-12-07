import type { Country } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { countriesQuery } from '../api/queries';
import { useEnvironment } from './use-environment';

/** The countries of the reference data (F05) in the dashboard language; empty while loading. */
export function useCountries(): { countries: readonly Country[]; name: (code: string) => string } {
  const { api, environmentId, dashboard } = useEnvironment();
  const { data } = useQuery(countriesQuery(api, environmentId, dashboard.i18n.language));
  const countries = data?.items ?? [];
  return {
    countries,
    name: (code) => countries.find((country) => country.code === code)?.name ?? code,
  };
}
