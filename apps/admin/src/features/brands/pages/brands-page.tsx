import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { can, dashboardContextQuery } from '../../dashboard';
import { ListPage, itemHandlers, type ListSearch } from '../../../shared/list';
import { brandsList } from '../lib/brands-list';
import { BrandDrawer } from './brand-drawer';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/brands/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

export function BrandsPage() {
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { orgSlug, storeSlug, envSlug } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: context } = useSuspenseQuery(dashboardContextQuery(api, environmentId));

  const handlers = itemHandlers(search.item, (patch) => {
    void navigate({ search: (previous) => ({ ...previous, ...patch }) });
  });

  return (
    <>
      <ListPage
        definition={brandsList}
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
      <BrandDrawer
        item={search.item}
        edit={search.edit}
        canWrite={can(context.permissions, 'brands:write')}
        canDelete={can(context.permissions, 'brands:delete')}
        {...handlers}
      />
    </>
  );
}
