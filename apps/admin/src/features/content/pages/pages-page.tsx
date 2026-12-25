import { useQueries, useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { hasValues, valuesPageQuery } from '../../attributes';
import { can, dashboardContextQuery } from '../../dashboard';
import { decodeFilter, ListPage, type ListSearch } from '../../../shared/list';
import { Button } from '../../../shared/ui';
import { useT } from '../../../shared/i18n';
import { pageAttributesQuery, pageTypesQuery } from '../api/queries';
import { OrderPagesDialog } from '../components/order-pages-dialog';
import { contentMessages } from '../lib/messages';
import { pagesList, selectedType, type PageListAttribute } from '../lib/page-list';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/pages/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** `/pages`: the pages list (F21 §12.3). */
export function PagesPage() {
  const t = useT();
  const router = useRouter();
  const [ordering, setOrdering] = useState(false);
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { orgSlug, storeSlug, envSlug } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: context } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data: found } = useQuery({
    ...pageTypesQuery(api, environmentId),
    enabled: can(context.permissions, 'page_types:read'),
  });
  const types = found?.items ?? [];
  const type =
    selectedType(decodeFilter(search.filter), types) ?? (types.length === 1 ? types[0] : undefined);
  const shown = (type?.attributes ?? []).filter(
    (entry) => entry.is_list_column || entry.is_filterable,
  );
  const canAttributes = can(context.permissions, 'attributes:read');
  const { data: definitions } = useQuery({
    ...pageAttributesQuery(api, environmentId),
    enabled: canAttributes && shown.length > 0,
  });
  const assigned = shown.flatMap((entry) => {
    const attribute = definitions?.find((item) => item.id === entry.attribute_id);
    return attribute === undefined ? [] : [{ entry, attribute }];
  });
  const filterable = assigned.filter(
    ({ entry, attribute }) => entry.is_filterable && hasValues(attribute.input_type),
  );
  const values = useQueries({
    queries: filterable.map(({ attribute }) =>
      valuesPageQuery(api, environmentId, attribute.id, {
        after: undefined,
        search: '',
        archived: false,
      }),
    ),
  });
  const attributes = assigned.map(({ entry, attribute }): PageListAttribute => {
    const at = filterable.findIndex((item) => item.attribute.id === attribute.id);
    return {
      id: attribute.id,
      slug: attribute.slug,
      name: attribute.name,
      isColumn: entry.is_list_column,
      values: values[at]?.data?.items ?? null,
    };
  });
  return (
    <>
      <ListPage
        headerActions={
          type !== undefined && can(context.permissions, 'pages:write') ? (
            <Button
              onClick={() => {
                setOrdering(true);
              }}
            >
              {t(contentMessages.pages.order.open)}
            </Button>
          ) : null
        }
        definition={pagesList({
          types,
          attributes,
          channels: context.channels,
          locales: context.content_locales.filter((code) => code !== context.default_locale),
          language: context.i18n.language,
        })}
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
      {ordering && type !== undefined ? (
        <OrderPagesDialog
          type={type}
          client={{ ...api, environmentId }}
          onClose={() => {
            setOrdering(false);
          }}
        />
      ) : null}
    </>
  );
}
