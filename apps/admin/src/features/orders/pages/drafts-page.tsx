import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { dashboardContextQuery } from '../../dashboard';
import { ListPage, type ListSearch } from '../../../shared/list';
import { draftsList } from '../lib/drafts-list';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/draft-orders/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** The draft orders list (§12.6) over F18 `draft_order.list`. */
export function DraftsPage() {
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { orgSlug, storeSlug, envSlug } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: context } = useSuspenseQuery(dashboardContextQuery(api, environmentId));

  return (
    <ListPage
      definition={draftsList}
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
