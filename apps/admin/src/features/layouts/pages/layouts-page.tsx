import { callOperation } from '@commerce/api-client';
import {
  storefrontLayoutCreate,
  type LayoutTargets,
  type StorefrontLayoutSummary,
} from '@commerce/contracts';
import { useInfiniteQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, getRouteApi, useRouter } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { Card } from '../../../shared/form';
import { useFormat, useI18n, useT } from '../../../shared/i18n';
import {
  Button,
  EmptyPanel,
  ErrorPanel,
  PageHeader,
  Select,
  SurfaceCanvas,
  useFailureToast,
} from '../../../shared/ui';
import { layoutTargetsQuery, layoutsQuery, refreshLayouts } from '../api/queries';
import { CreateLayoutDialog } from '../components/create-layout-dialog';
import { LayoutState } from '../components/layout-state';
import { useEntityNames } from '../lib/entities';
import { layoutsMessages as m } from '../lib/messages';
import { targetName, targetRef, type LayoutTarget } from '../lib/target';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/layouts/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Storefront = LayoutTargets['clients'][number];

const shared = (type: 'home' | 'custom', key: string | null): LayoutTarget => ({
  type,
  id: null,
  key,
});

/** The home page and the placements of the storefront's templates that have no layout yet. */
function untouched(storefront: Storefront, layouts: readonly StorefrontLayoutSummary[]) {
  const taken = (type: string, key: string | null) =>
    layouts.some(({ target }) => target.type === type && target.key === key);
  const entries = storefront.templates.flatMap((template) => [
    ...(template.targets.includes('home') && !taken('home', null)
      ? [{ template: template.key, target: shared('home', null) }]
      : []),
    ...template.custom_keys
      .filter((key) => !taken('custom', key))
      .map((key) => ({ template: template.key, target: shared('custom', key) })),
  ]);
  // Two templates can fit one target; Edit starts from the first.
  return [
    ...new Map(
      entries
        .toReversed()
        .map((entry) => [`${entry.target.type}:${entry.target.key ?? ''}`, entry]),
    ).values(),
  ].toReversed();
}

/** `/layouts`: the layouts of every storefront (F27 §12.2). */
export function LayoutsPage() {
  const t = useT();
  const format = useFormat();
  const { language } = useI18n();
  const router = useRouter();
  const queryClient = useQueryClient();
  const failureToast = useFailureToast();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: context } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data: targets } = useSuspenseQuery(layoutTargetsQuery(client));
  const layouts = useInfiniteQuery(
    layoutsQuery(client, {
      ...(search.storefront === undefined ? {} : { client_key: search.storefront }),
      ...(search.show === 'changed' ? { has_unpublished_changes: true } : {}),
      ...(search.show === 'attention' ? { attention_state: 'needs_attention' } : {}),
    }),
  );
  const rows = layouts.data?.pages.flatMap((page) => page.items) ?? [];
  const names = useEntityNames(
    client,
    rows.flatMap((row) => targetRef(row.target)),
  );
  const canCreate =
    can(context.permissions, 'layouts:write') && can(context.permissions, 'layouts:structure');
  const [creating, setCreating] = useState(false);
  const [opening, setOpening] = useState(false);

  const open = (layoutId: string) =>
    router.navigate({
      to: '/$orgSlug/$storeSlug/$envSlug/layouts/$layoutId',
      params: { ...params, layoutId },
    });
  const start = async (storefront: Storefront, entry: ReturnType<typeof untouched>[number]) => {
    setOpening(true);
    try {
      const layout = await callOperation(client, storefrontLayoutCreate, {
        client_key: storefront.key,
        target: entry.target,
        template_key: entry.template,
      });
      await refreshLayouts(queryClient);
      await open(layout.id);
    } catch (error) {
      failureToast(error);
      setOpening(false);
    }
  };
  const channelName = (id: string | null) =>
    id === null
      ? t(m.list.allChannels)
      : (context.channels.find((channel) => channel.id === id)?.name ?? id);
  const shown = targets.clients.filter(
    (storefront) => search.storefront === undefined || storefront.key === search.storefront,
  );

  return (
    <SurfaceCanvas>
      <PageHeader
        title={t(m.title)}
        actions={
          canCreate && targets.clients.some((entry) => entry.templates.length > 0) ? (
            <Button
              variant="primary"
              onClick={() => {
                setCreating(true);
              }}
            >
              <Plus aria-hidden="true" className="size-4" />
              {t(m.list.create)}
            </Button>
          ) : undefined
        }
      />
      <div className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
        {targets.clients.length === 0 ? (
          <EmptyPanel title={t(m.list.emptyTitle)} body={t(m.list.emptyBody)} />
        ) : (
          <div className="flex flex-wrap gap-3">
            {targets.clients.length > 1 ? (
              <Select
                className="w-48!"
                aria-label={t(m.list.storefront)}
                value={search.storefront ?? ''}
                onValueChange={(next) => {
                  void navigate({
                    search: (previous) => ({
                      ...previous,
                      storefront: next === '' ? undefined : next,
                    }),
                  });
                }}
                options={[
                  { value: '', label: t(m.any) },
                  ...targets.clients.map((entry) => ({ value: entry.key, label: entry.name })),
                ]}
              />
            ) : null}
            <Select
              className="w-60!"
              aria-label={t(m.list.show)}
              value={search.show ?? ''}
              onValueChange={(next) => {
                void navigate({
                  search: (previous) => ({
                    ...previous,
                    show: next === '' ? undefined : (next as 'changed' | 'attention'),
                  }),
                });
              }}
              options={[
                { value: '', label: t(m.list.showAll) },
                { value: 'changed', label: t(m.list.showChanged) },
                { value: 'attention', label: t(m.list.showAttention) },
              ]}
            />
          </div>
        )}
        {layouts.isError ? (
          <ErrorPanel error={layouts.error} onRetry={() => void layouts.refetch()} />
        ) : null}
        {layouts.isSuccess
          ? shown.map((storefront) => {
              const own = rows.filter((row) => row.client_key === storefront.key);
              // Only a complete, unfiltered list says what is missing.
              const missing =
                search.show === undefined && !layouts.hasNextPage ? untouched(storefront, own) : [];
              const nameOf = (target: LayoutTarget) =>
                targetName(target, { t, language, client: storefront, names });
              return (
                <Card key={storefront.key} title={storefront.name}>
                  {own.length + missing.length === 0 ? (
                    <p className="text-muted-fg text-sm">
                      {t(storefront.templates.length === 0 ? m.list.noTemplates : m.list.noMatch)}
                    </p>
                  ) : (
                    <ul className="flex flex-col" aria-label={storefront.name}>
                      {own.map((row) => (
                        <li
                          key={row.id}
                          className="border-border flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 border-t py-2 text-sm first:border-t-0"
                        >
                          <div className="flex min-w-0 flex-1 basis-48 flex-col">
                            <Link
                              to="/$orgSlug/$storeSlug/$envSlug/layouts/$layoutId"
                              params={{ ...params, layoutId: row.id }}
                              className="truncate font-medium hover:underline"
                            >
                              {nameOf(row.target)}
                            </Link>
                            <span className="text-muted-fg text-xs">
                              {[
                                ...(context.channels.length > 1 || row.channel_id !== null
                                  ? [channelName(row.channel_id)]
                                  : []),
                                t(m.list.updated, { time: format.relative(row.updated_at) }),
                              ].join(' · ')}
                            </span>
                          </div>
                          <LayoutState layout={row} />
                        </li>
                      ))}
                      {missing.map((entry) => {
                        const name = nameOf(entry.target);
                        return (
                          <li
                            key={`${entry.target.type}:${entry.target.key ?? ''}`}
                            className="border-border flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 border-t py-2 text-sm first:border-t-0"
                          >
                            <div className="flex min-w-0 flex-1 basis-48 flex-col">
                              <span className="truncate font-medium">{name}</span>
                              <span className="text-muted-fg text-xs">{t(m.list.shopVersion)}</span>
                            </div>
                            {canCreate ? (
                              <Button
                                size="sm"
                                disabled={opening}
                                aria-label={t(m.list.editName, { name })}
                                onClick={() => void start(storefront, entry)}
                              >
                                {t(m.list.edit)}
                              </Button>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </Card>
              );
            })
          : null}
        {layouts.hasNextPage ? (
          <Button
            className="self-center"
            disabled={layouts.isFetchingNextPage}
            onClick={() => void layouts.fetchNextPage()}
          >
            {t(m.loadMore)}
          </Button>
        ) : null}
      </div>
      {creating ? (
        <CreateLayoutDialog
          storefronts={targets.clients.filter((entry) => entry.templates.length > 0)}
          channels={context.channels}
          client={client}
          open
          onOpenChange={setCreating}
          onCreated={(layout) => void open(layout.id)}
        />
      ) : null}
    </SurfaceCanvas>
  );
}
