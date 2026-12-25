import { useT } from '../../../shared/i18n';
import { searchAnalyticsMessages as m } from '../lib/analytics-messages';

/** The name of a logged filter: the known facets and built-in filters, else its key. */
export function useFilterName(): (key: string) => string {
  const t = useT();
  return (key) => (key in m.filter ? t(m.filter[key as keyof typeof m.filter]) : key);
}
