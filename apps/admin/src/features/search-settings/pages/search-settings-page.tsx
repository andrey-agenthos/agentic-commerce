import { getRouteApi } from '@tanstack/react-router';
import { useT } from '../../../shared/i18n';
import { PageHeader, Select, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { useSearchContext } from '../hooks/use-search-api';
import { searchMessages as m } from '../lib/messages';
import { SEARCH_TABS, type SearchSettingsSearch, type SearchTab } from '../lib/search-schema';
import { FacetsTab } from './facets-tab';
import { FieldsTab } from './fields-tab';
import { GeneralTab } from './general-tab';
import { IndexTab } from './index-tab';
import { RedirectsTab } from './redirects-tab';
import { RulesTab } from './rules-tab';
import { SynonymsTab } from './synonyms-tab';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/search/');
const SCOPED: readonly SearchTab[] = ['general', 'fields', 'facets', 'synonyms'];

/** `/settings/search` (F22 §12.8–§12.14): one tab per screen, the channel scope in the URL. */
export function SearchSettingsPage() {
  const t = useT();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { dashboard } = useSearchContext();
  const channel = search.channel ?? null;
  const setSearch = (patch: Partial<SearchSettingsSearch>) => {
    void navigate({ search: (current) => ({ ...current, ...patch }), replace: true });
  };
  const list = { search, setSearch };
  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          SCOPED.includes(search.tab) ? (
            <Select
              aria-label={t(m.scope.label)}
              className="w-56"
              value={channel ?? ''}
              onValueChange={(value) => {
                setSearch({ channel: value === '' ? undefined : value });
              }}
              options={[
                { value: '', label: t(m.scope.default) },
                ...dashboard.channels.map((item) => ({
                  value: item.id,
                  label: t(m.scope.channel, { name: item.name, currency: item.currency }),
                })),
              ]}
            />
          ) : null
        }
      >
        <Tabs
          value={search.tab}
          onValueChange={(next) => {
            void navigate({ search: { tab: next as SearchTab, channel: search.channel } });
          }}
        >
          <TabsList>
            {SEARCH_TABS.map((key) => (
              <TabsTrigger key={key} value={key}>
                {t(m.tabs[key])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </PageHeader>
      {search.tab === 'general' ? <GeneralTab key={channel} channel={channel} /> : null}
      {search.tab === 'fields' ? <FieldsTab key={channel} channel={channel} /> : null}
      {search.tab === 'facets' ? <FacetsTab key={channel} channel={channel} /> : null}
      {search.tab === 'synonyms' ? <SynonymsTab key={channel} channel={channel} {...list} /> : null}
      {search.tab === 'redirects' ? <RedirectsTab {...list} /> : null}
      {search.tab === 'rules' ? <RulesTab {...list} /> : null}
      {search.tab === 'index' ? <IndexTab /> : null}
    </>
  );
}
