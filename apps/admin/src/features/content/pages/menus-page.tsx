import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { dashboardContextQuery } from '../../dashboard';
import { ListPage, type ListSearch } from '../../../shared/list';
import { menusList } from '../lib/pages-list';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/menus/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** `/menus`: the menus list (F21 §12.5). */
export function MenusPage() {
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { orgSlug, storeSlug, envSlug } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: context } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  return (
    <ListPage
      definition={menusList}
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
  );
}
