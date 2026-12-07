import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { can, dashboardContextQuery } from '../../dashboard';
import { ListPage, itemHandlers, type ListSearch } from '../../../shared/list';
import { collectionsList } from '../lib/collections-list';
import { CollectionDrawer } from './collection-drawer';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/collections/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

export function CollectionsPage() {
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
        definition={collectionsList}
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
      <CollectionDrawer
        item={search.item}
        edit={search.edit}
        canWrite={can(context.permissions, 'collections:write')}
        canDelete={can(context.permissions, 'collections:delete')}
        canPublish={can(context.permissions, 'collections:publish')}
        channels={context.channels}
        {...handlers}
      />
    </>
  );
}
