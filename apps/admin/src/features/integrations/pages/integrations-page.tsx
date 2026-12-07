import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { PageHeader, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { CatalogView } from '../components/catalog-view';
import { ConnectionsView } from '../components/connections-view';
import { DefinitionSheet } from '../components/definition-sheet';
import { integrationsMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/extensions/integrations/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** F24 §12.1 and §12.3: the catalog and the connections of the environment, in two tabs. */
export function IntegrationsPage() {
  const t = useT();
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const target = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'integrations:write');
  const canDelete = can(dashboard.permissions, 'integrations:delete');
  const tab = search.tab ?? 'catalog';
  const client = { ...api, environmentId };

  return (
    <>
      <PageHeader title={t(m.title)}>
        <Tabs
          value={tab}
          onValueChange={(next) => {
            void navigate({
              search: (previous) => ({
                ...previous,
                tab: next === 'connections' ? 'connections' : undefined,
              }),
            });
          }}
        >
          <TabsList>
            <TabsTrigger value="catalog">{t(m.tabs.catalog)}</TabsTrigger>
            <TabsTrigger value="connections">{t(m.tabs.connections)}</TabsTrigger>
          </TabsList>
        </Tabs>
      </PageHeader>
      {tab === 'catalog' ? (
        <CatalogView
          client={client}
          environmentId={environmentId}
          filters={{
            category: search.category,
            region: search.region,
            search: search.q,
          }}
          onFiltersChange={(patch) => {
            void navigate({
              search: (previous) => ({
                ...previous,
                ...('category' in patch ? { category: patch.category } : {}),
                ...('region' in patch ? { region: patch.region } : {}),
                ...('search' in patch ? { q: patch.search === '' ? undefined : patch.search } : {}),
              }),
              replace: true,
            });
          }}
          onOpen={(key) => {
            void navigate({ search: (previous) => ({ ...previous, definition: key }) });
          }}
          canWrite={canWrite}
          target={target}
        />
      ) : (
        <ConnectionsView
          client={client}
          environmentId={environmentId}
          canWrite={canWrite}
          canDelete={canDelete}
          target={target}
          onBrowse={() => {
            void navigate({ search: (previous) => ({ ...previous, tab: undefined }) });
          }}
        />
      )}
      <DefinitionSheet
        client={client}
        environmentId={environmentId}
        definitionKey={search.definition}
        onClose={() => {
          void navigate({ search: (previous) => ({ ...previous, definition: undefined }) });
        }}
        canWrite={canWrite}
        target={target}
      />
    </>
  );
}
