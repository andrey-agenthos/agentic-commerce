import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { dashboardContextQuery } from '../../dashboard';
import { ListPage, type ListDefinition, type ListSearch } from '../../../shared/list';
import { useT } from '../../../shared/i18n';
import { productsList, productsTrashList } from '../lib/products-list';
import { productMessages as m } from '../lib/messages';
import type { ProductRow } from '../lib/types';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/products/');
const trashRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug/products/trash');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Mode = 'list' | 'trash';

function useProductsList(mode: Mode) {
  const router = useRouter();
  const active = mode === 'list' ? route : trashRoute;
  const search = active.useSearch();
  const navigate = active.useNavigate();
  const { orgSlug, storeSlug, envSlug } = active.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: context } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const definition: ListDefinition<ProductRow> = mode === 'list' ? productsList : productsTrashList;
  const base = `/${orgSlug}/${storeSlug}/${envSlug}`;
  return { router, search, navigate, base, environmentId, context, definition };
}

function ProductsListView({ mode }: { mode: Mode }) {
  const t = useT();
  const { router, search, navigate, base, environmentId, context, definition } =
    useProductsList(mode);
  return (
    <div className="flex h-full min-h-0 flex-col">
      {mode === 'trash' ? (
        <div className="px-4 pt-2">
          <a
            href={`${base}/products`}
            className="text-muted-fg text-sm underline"
            onClick={(event) => {
              if (event.button !== 0 || event.metaKey || event.ctrlKey) return;
              event.preventDefault();
              void router.navigate({ href: `${base}/products` });
            }}
          >
            {t(m.trashPage.backToList)}
          </a>
        </div>
      ) : null}
      <ListPage
        definition={definition}
        search={search}
        onSearchChange={(patch: Partial<ListSearch>) => {
          void navigate({ search: (previous: ListSearch) => ({ ...previous, ...patch }) });
        }}
        environmentId={environmentId}
        environmentType={context.environment.type}
        base={base}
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
    </div>
  );
}

export function ProductsPage() {
  return <ProductsListView mode="list" />;
}

export function ProductsTrashPage() {
  return <ProductsListView mode="trash" />;
}
