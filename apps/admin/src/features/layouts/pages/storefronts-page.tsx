import type { StorefrontClient } from '@commerce/contracts';
import { useInfiniteQuery, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import { itemHandlers } from '../../../shared/list';
import { Button, EmptyPanel, ErrorPanel, PageHeader, StatusBadge } from '../../../shared/ui';
import { layoutsQuery, storefrontsQuery } from '../api/queries';
import { StorefrontSurfaces } from '../components/storefront-surfaces';
import { storefrontsMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/storefronts/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** `/settings/storefronts`: the websites and apps that show the store (F27 §12.1). */
export function StorefrontsPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: context } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const storefronts = useSuspenseQuery(storefrontsQuery(client)).data.items;
  const canSeeLayouts = can(context.permissions, 'layouts:read');
  const attention = useInfiniteQuery({
    ...layoutsQuery(client, { attention_state: 'needs_attention' }),
    enabled: canSeeLayouts,
  });
  const needing = attention.data?.pages.flatMap((page) => page.items) ?? [];
  const canWrite = can(context.permissions, 'layout_definitions:write');
  const handlers = itemHandlers(search.item, (patch) => {
    void navigate({ search: (previous) => ({ ...previous, ...patch }) });
  });
  const channelsOf = (row: StorefrontClient) =>
    row.channel_ids.length === 0
      ? t(m.allChannels)
      : format.list(
          row.channel_ids.map(
            (id) => context.channels.find((channel) => channel.id === id)?.name ?? id,
          ),
        );

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          canWrite ? (
            <Button
              variant="primary"
              onClick={() => {
                handlers.onOpenItem('new');
              }}
            >
              {t(m.create)}
            </Button>
          ) : undefined
        }
      />
      {attention.isError ? (
        <div className="p-4">
          <ErrorPanel error={attention.error} onRetry={() => void attention.refetch()} />
        </div>
      ) : null}
      {storefronts.length === 0 ? (
        <EmptyPanel title={t(m.emptyTitle)} body={t(m.emptyBody)} />
      ) : (
        <ul aria-label={t(m.title)}>
          {storefronts.map((row) => {
            const count = needing.filter((layout) => layout.client_key === row.key).length;
            return (
              <li key={row.id} className="border-border border-b">
                <Button
                  variant="ghost"
                  className="h-auto min-h-14 w-full flex-wrap justify-start gap-x-4 gap-y-1 rounded-none px-4 py-2 text-left font-normal"
                  onClick={() => {
                    handlers.onOpenItem(row.id);
                  }}
                >
                  <span className="flex min-w-0 flex-1 basis-48 flex-col">
                    <span className="truncate font-medium">{row.name}</span>
                    <span className="text-muted-fg truncate text-xs">{channelsOf(row)}</span>
                  </span>
                  {count > 0 ? (
                    <StatusBadge tone="warn">{t(m.attentionCount, { count })}</StatusBadge>
                  ) : null}
                  <span className="text-muted-fg text-xs">
                    {row.active_definition_version === null
                      ? t(m.notPushed)
                      : [
                          t(m.version, { number: row.active_definition_version.number }),
                          format.relative(row.active_definition_version.pushed_at),
                        ].join(' · ')}
                  </span>
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <StorefrontSurfaces
        item={search.item}
        edit={search.edit}
        storefronts={storefronts}
        needing={needing}
        context={context}
        client={client}
        canWrite={canWrite}
        channelsOf={channelsOf}
        {...handlers}
      />
    </>
  );
}
