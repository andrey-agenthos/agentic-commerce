import {
  DEFAULT_PLACEMENTS,
  PLACEMENT_STATUS_VALUES,
  PLACEMENT_SURFACE_VALUES,
  type Placement,
} from '@commerce/contracts';
import { useInfiniteQuery, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { MoreHorizontal } from 'lucide-react';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyPanel,
  ErrorPanel,
  PageHeader,
  Select,
  StatusBadge,
} from '../../../shared/ui';
import { placementsQuery, usePlacementActions } from '../api/placement-queries';
import { EXPERIMENT_TONE } from '../components/experiment-panel';
import { placementMessages as m } from '../lib/placement-messages';
import type { PlacementsSearch } from '../lib/placement-search';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/merchandising/placements/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const BUILT_IN = Object.entries(DEFAULT_PLACEMENTS);

/**
 * F11 §12.6 placements: the store's placements with strategy chips, limits and experiment, row
 * actions (edit, duplicate, pause / activate, delete), and the built-in keys not customized yet.
 * CTR, attach rate and revenue columns arrive with F11.9 tracking.
 */
export function PlacementsPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'merchandising:write');
  const canDelete = can(dashboard.permissions, 'merchandising:delete');
  const actions = usePlacementActions({ ...api, environmentId });
  const placements = useInfiniteQuery(placementsQuery(api, environmentId, search));
  const rows = placements.data?.pages.flatMap((page) => page.items) ?? [];
  const filtered = search.surface !== undefined || search.status !== undefined;
  const [deleting, setDeleting] = useState<Placement | null>(null);
  const onSearch = (patch: Partial<PlacementsSearch>) => {
    void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true });
  };
  const customized = new Set(rows.map((row) => row.key));
  const builtIn = filtered ? [] : BUILT_IN.filter(([key]) => !customized.has(key));
  const editLink = (placement: Placement) =>
    ({
      to: '/$orgSlug/$storeSlug/$envSlug/merchandising/placements/$placementId',
      params: { ...params, placementId: placement.id },
    }) as const;

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          canWrite ? (
            <Button variant="primary" asChild>
              <Link to="/$orgSlug/$storeSlug/$envSlug/merchandising/placements/new" params={params}>
                {t(m.create)}
              </Link>
            </Button>
          ) : undefined
        }
      />
      <div className="flex flex-col gap-4 p-6">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex w-48 flex-col gap-1 text-xs">
            {t(m.filter.surface)}
            <Select
              value={search.surface ?? ''}
              onValueChange={(value) => {
                onSearch({
                  surface: value === '' ? undefined : (value as PlacementsSearch['surface']),
                });
              }}
              options={[
                { value: '', label: t(m.any) },
                ...PLACEMENT_SURFACE_VALUES.map((value) => ({
                  value,
                  label: t(m.surface[value]),
                })),
              ]}
            />
          </label>
          <label className="flex w-40 flex-col gap-1 text-xs">
            {t(m.filter.status)}
            <Select
              value={search.status ?? ''}
              onValueChange={(value) => {
                onSearch({
                  status: value === '' ? undefined : (value as PlacementsSearch['status']),
                });
              }}
              options={[
                { value: '', label: t(m.any) },
                ...PLACEMENT_STATUS_VALUES.map((value) => ({
                  value,
                  label: t(m.status[value]),
                })),
              ]}
            />
          </label>
        </div>
        {placements.isError ? (
          <ErrorPanel
            error={placements.error}
            onRetry={() => {
              void placements.refetch();
            }}
          />
        ) : placements.isPending ? null : rows.length === 0 ? (
          filtered ? (
            <p className="text-muted-fg text-sm">{t(m.list.noMatch)}</p>
          ) : (
            <EmptyPanel title={t(m.list.emptyTitle)} body={t(m.list.emptyBody)} />
          )
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" aria-label={t(m.title)}>
              <thead>
                <tr className="text-muted-fg text-left">
                  <th className="py-1 font-normal">{t(m.list.column.key)}</th>
                  <th className="py-1 font-normal">{t(m.list.column.name)}</th>
                  <th className="py-1 font-normal">{t(m.list.column.surface)}</th>
                  <th className="py-1 font-normal">{t(m.list.column.status)}</th>
                  <th className="py-1 font-normal">{t(m.list.column.strategy)}</th>
                  <th className="py-1 text-right font-normal">{t(m.list.column.maxItems)}</th>
                  <th className="py-1 pl-4 font-normal">{t(m.list.column.experiment)}</th>
                  <th className="py-1 font-normal">
                    <span className="sr-only">{t(m.list.column.actions)}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((placement) => (
                  <tr key={placement.id} className="border-border hover:bg-subtle border-t">
                    <td className="num py-1.5">
                      <Link className="hover:underline" {...editLink(placement)}>
                        {placement.key}
                      </Link>
                    </td>
                    <td className="py-1.5">{placement.name}</td>
                    <td className="py-1.5">{t(m.surface[placement.surface])}</td>
                    <td className="py-1.5">
                      <StatusBadge tone={placement.status === 'active' ? 'ok' : 'warn'}>
                        {t(m.status[placement.status])}
                      </StatusBadge>
                    </td>
                    <td className="py-1.5">
                      <span className="flex flex-wrap gap-1">
                        {placement.strategy.steps.map((step, index) => (
                          <span
                            // eslint-disable-next-line react/no-array-index-key -- FE-20: steps are positional
                            key={index}
                            className="bg-subtle rounded px-1.5 py-0.5 text-xs"
                          >
                            {t(m.source[step.source])}
                          </span>
                        ))}
                      </span>
                    </td>
                    <td className="num py-1.5 text-right">{format.number(placement.max_items)}</td>
                    <td className="py-1.5 pl-4">
                      {placement.experiment === null ? (
                        <span className="text-muted-fg">{t(m.list.noExperiment)}</span>
                      ) : (
                        <span className="flex items-center gap-2">
                          <StatusBadge tone={EXPERIMENT_TONE[placement.experiment.status]}>
                            {t(m.experiment.status[placement.experiment.status])}
                          </StatusBadge>
                          <span className="num text-muted-fg text-xs">
                            {format.list(
                              placement.experiment.variants.map(
                                (variant) => `${variant.key} ${String(variant.weight)}%`,
                              ),
                            )}
                          </span>
                        </span>
                      )}
                    </td>
                    <td className="py-1.5 text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={t(m.list.actionsFor, { name: placement.name })}
                          >
                            <MoreHorizontal className="size-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            onSelect={() => {
                              void router.navigate(editLink(placement));
                            }}
                          >
                            {t(m.action.edit)}
                          </DropdownMenuItem>
                          {canWrite ? (
                            <>
                              <DropdownMenuItem
                                onSelect={() => {
                                  void router.navigate({
                                    to: '/$orgSlug/$storeSlug/$envSlug/merchandising/placements/new',
                                    params,
                                    search: { copy: placement.id },
                                  });
                                }}
                              >
                                {t(m.action.duplicate)}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onSelect={() => {
                                  void actions.setStatus(
                                    placement,
                                    placement.status === 'active' ? 'paused' : 'active',
                                  );
                                }}
                              >
                                {t(
                                  placement.status === 'active'
                                    ? m.action.pause
                                    : m.action.activate,
                                )}
                              </DropdownMenuItem>
                            </>
                          ) : null}
                          {canDelete ? (
                            <DropdownMenuItem
                              destructive
                              onSelect={() => {
                                setDeleting(placement);
                              }}
                            >
                              {t(m.action.delete)}
                            </DropdownMenuItem>
                          ) : null}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {placements.hasNextPage ? (
          <div>
            <Button
              onClick={() => {
                void placements.fetchNextPage();
              }}
            >
              {t(m.loadMore)}
            </Button>
          </div>
        ) : null}
        {builtIn.length > 0 && !placements.isPending ? (
          <section
            aria-label={t(m.list.builtInTitle)}
            className="border-border flex flex-col gap-2 rounded-lg border p-4"
          >
            <h2 className="text-sm font-semibold">{t(m.list.builtInTitle)}</h2>
            <p className="text-muted-fg text-xs">{t(m.list.builtInBody)}</p>
            <ul className="flex flex-col">
              {builtIn.map(([key, defaults]) => (
                <li
                  key={key}
                  className="border-border flex items-center gap-4 border-t py-1.5 text-sm"
                >
                  <span className="num w-56">{key}</span>
                  <span className="w-32">{t(m.surface[defaults.surface])}</span>
                  <StatusBadge tone="neutral">{t(m.list.builtIn)}</StatusBadge>
                  {canWrite ? (
                    <Button size="sm" className="ml-auto" asChild>
                      <Link
                        to="/$orgSlug/$storeSlug/$envSlug/merchandising/placements/new"
                        params={params}
                        search={{ builtin: key }}
                      >
                        {t(m.action.customize)}
                      </Link>
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        destructive
        title={t(m.action.deleteTitle, { name: deleting?.name ?? '' })}
        body={t(m.action.deleteBody, { key: deleting?.key ?? '' })}
        confirmLabel={t(m.action.delete)}
        onConfirm={() => {
          const target = deleting;
          setDeleting(null);
          if (target !== null) void actions.remove(target);
        }}
      />
    </>
  );
}
