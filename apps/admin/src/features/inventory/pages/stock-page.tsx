import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { StockGrid } from '../components/stock-grid';
import { inventoryMessages as m } from '../lib/messages';
import { ListPage, type ListSearch } from '../../../shared/list';
import { stockListDefinition } from '../lib/stock-list';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/inventory/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

export function StockPage() {
  const t = useT();
  const [view, setView] = useState<'list' | 'grid'>('list');
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { orgSlug, storeSlug, envSlug } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: context } = useSuspenseQuery(dashboardContextQuery(api, environmentId));

  const toggle = (
    <Tabs
      value={view}
      onValueChange={(value) => {
        setView(value === 'grid' ? 'grid' : 'list');
      }}
    >
      <TabsList aria-label={t(m.grid.viewLabel)}>
        <TabsTrigger value="list">{t(m.grid.viewList)}</TabsTrigger>
        <TabsTrigger value="grid">{t(m.grid.viewGrid)}</TabsTrigger>
      </TabsList>
    </Tabs>
  );
  if (view === 'grid')
    return (
      <>
        <div className="px-6 pt-4">{toggle}</div>
        <StockGrid canAdjust={can(context.permissions, 'inventory:adjust')} />
      </>
    );

  return (
    <>
      <div className="px-6 pt-4">{toggle}</div>
      <ListPage
        definition={stockListDefinition}
        search={search}
        onSearchChange={(patch: Partial<ListSearch>) => {
          void navigate({ search: (previous) => ({ ...previous, ...patch }) });
        }}
        environmentId={environmentId}
        environmentType={context.environment.type}
        base={`/${orgSlug}/${storeSlug}/${envSlug}`}
        formatting={{
          locale: context.i18n.formatting_locale,
          timeZone: context.store_settings.timezone,
        }}
        channels={context.channels}
        channelLocked={context.channel_scope.restricted}
        onOpen={(href) => {
          void router.navigate({ href });
        }}
      />
    </>
  );
}
