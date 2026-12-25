import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  copurchaseRun,
  REJECTION_REASON_CODE_VALUES,
  relationApprove,
  relationList,
  relationReject,
  relationReviewStats,
  relationUpdate,
  type ProductRelation,
} from '@commerce/contracts';
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT, type MessageDescriptor } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  EmptyPanel,
  ErrorPanel,
  PageHeader,
  Select,
  Tabs,
  TabsList,
  TabsTrigger,
  useToast,
} from '../../../shared/ui';
import { allOf } from '../../../shared/list';
import { reviewStatsQuery, suggestionsQuery } from '../api/suggestion-queries';
import { SuggestionEvidence } from '../components/suggestion-evidence';
import { SuggestionFilters } from '../components/suggestion-filters';
import { SuggestionRow } from '../components/suggestion-row';
import { merchandisingMessages } from '../lib/messages';
import { suggestionMessages as m } from '../lib/suggestion-messages';
import {
  suggestionFilter,
  SUGGESTION_SOURCES,
  type SuggestionSource,
  type SuggestionsSearch,
} from '../lib/suggestion-search';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/merchandising/suggestions');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const relations = merchandisingMessages.relations;
type RejectionReason = (typeof REJECTION_REASON_CODE_VALUES)[number];

function messageOf(error: unknown): string | undefined {
  return error instanceof ApiRequestError ? error.body?.errors[0]?.message : undefined;
}

/**
 * F11 §12.3 suggestions inbox (F11.12): suggested relations of every product by source, and the
 * links that contradict each other, to approve, reject or retype one by one or in bulk.
 */
export function SuggestionsPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const scoped = { ...api, environmentId };
  const queryClient = useQueryClient();
  const { show } = useToast();
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'merchandising:write');
  const list = useInfiniteQuery(suggestionsQuery(api, environmentId, search));
  const rows = list.data?.pages.flatMap((page) => page.items) ?? [];
  const total = list.data?.pages[0]?.total_count ?? null;
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [rejecting, setRejecting] = useState<readonly string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const source: SuggestionSource = search.source ?? 'all';
  const filtered =
    Object.keys(suggestionFilter(search)).length > Object.keys(suggestionFilter({ source })).length;
  const stats = useQuery(reviewStatsQuery(api, environmentId));
  const [approvingAll, setApprovingAll] = useState(false);
  const [evidenceOf, setEvidenceOf] = useState<ProductRelation | null>(null);
  const shown = rows.filter((row) => selected.has(row.id)).map((row) => row.id);

  const onSearch = (patch: Partial<SuggestionsSearch>) => {
    setSelected(new Set());
    void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true });
  };
  const done = async () => {
    setSelected(new Set());
    await queryClient.invalidateQueries({ queryKey: [relationList.name] });
    await queryClient.invalidateQueries({ queryKey: [relationReviewStats.name] });
    await queryClient.invalidateQueries({ queryKey: ['merchandising.overview'] });
  };
  /** How many went through; the first refusal when some did not (a link changed meanwhile). */
  const report = (
    results: readonly { error: { message: string } | null }[],
    success: MessageDescriptor,
  ) => {
    const failed = results.find((result) => result.error !== null)?.error;
    const count = results.filter((result) => result.error === null).length;
    show({
      message: failed ? `${t(success, { count })} ${failed.message}` : t(success, { count }),
    });
  };
  const change = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      show({ message: messageOf(error) ?? t(m.failed) });
    } finally {
      await done();
      setBusy(false);
    }
  };
  const approve = (ids: readonly string[]) =>
    change(async () => {
      const { results } = await callOperation(scoped, relationApprove, { ids: [...ids] });
      report(results, m.approved);
    });
  /** Every suggestion of the tab and filters; the operation takes 500 at a time. */
  const approveAll = () =>
    change(async () => {
      const filter = allOf(suggestionFilter(search));
      const all: { error: { message: string } | null }[] = [];
      for (;;) {
        const { results, remaining } = await callOperation(scoped, relationApprove, { filter });
        all.push(...results);
        // Refused ones stay suggested: stop when a call moves nothing.
        if (remaining === 0 || results.every((result) => result.error !== null)) break;
      }
      report(all, m.approved);
    });
  const reject = (ids: readonly string[], reason: RejectionReason, alternative: boolean) =>
    change(async () => {
      const { results } = await callOperation(scoped, relationReject, {
        ids: [...ids],
        rejection_reason_code: reason,
        ...(alternative ? { create_alternative: true } : {}),
      });
      report(results, m.rejected);
    });
  const changeType = (row: ProductRelation, relation_type: ProductRelation['relation_type']) =>
    change(async () => {
      await callOperation(scoped, relationUpdate, {
        id: row.id,
        expected_version: row.version,
        relation_type,
      });
      show({ message: t(m.typeChanged) });
    });
  const recompute = async () => {
    try {
      await callOperation(scoped, copurchaseRun, {});
      show({ message: t(m.recomputeQueued) });
    } catch {
      show({ message: t(m.recomputeFailed) });
    }
  };
  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    setSelected(next);
  };

  const groups = search.group === 'product' ? bySource(rows) : [{ key: 'all', title: null, rows }];
  const reviewed = (stats.data?.sources ?? []).filter(
    ({ approved, rejected }) => approved + rejected > 0,
  );
  const held = stats.data?.held_buckets ?? 0;

  return (
    <>
      <PageHeader title={t(m.title)} />
      <div className="flex flex-col gap-4 p-6">
        {reviewed.length === 0 && held === 0 ? null : (
          <ul className="text-muted-fg flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {reviewed.map(({ origin_detail, approved, rejected }) => (
              <li key={origin_detail}>
                {t(m.stats.source, {
                  source: t(relations.originLabel[origin_detail]),
                  share: format.percent(approved / (approved + rejected)),
                  count: format.number(approved + rejected),
                })}
              </li>
            ))}
            {held === 0 ? null : <li>{t(m.stats.held, { count: held })}</li>}
          </ul>
        )}
        <Tabs
          value={source}
          onValueChange={(value) => {
            onSearch({ source: value === 'all' ? undefined : (value as SuggestionSource) });
          }}
        >
          <TabsList aria-label={t(m.title)}>
            {SUGGESTION_SOURCES.map((value) => (
              <TabsTrigger key={value} value={value}>
                {t(m.sources[value])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="flex flex-wrap items-end gap-3">
          <SuggestionFilters client={scoped} search={search} onSearch={onSearch} />
          {canWrite && shown.length > 0 ? (
            <div className="ml-auto flex items-center gap-2">
              <span className="text-muted-fg text-xs">
                {t(m.selected, { count: format.number(shown.length) })}
              </span>
              {source === 'conflicts' ? null : (
                <Button disabled={busy} onClick={() => void approve(shown)}>
                  {t(m.approveSelected)}
                </Button>
              )}
              <Button
                variant="danger-outline"
                disabled={busy}
                onClick={() => {
                  setRejecting(shown);
                }}
              >
                {t(m.rejectSelected)}
              </Button>
            </div>
          ) : canWrite && source !== 'conflicts' && total !== null && total > 0 ? (
            <Button
              className="ml-auto"
              disabled={busy}
              onClick={() => {
                setApprovingAll(true);
              }}
            >
              {t(m.approveAll, { count: format.number(total) })}
            </Button>
          ) : null}
        </div>
        {list.isError ? (
          <ErrorPanel
            error={list.error}
            onRetry={() => {
              void list.refetch();
            }}
          />
        ) : list.isPending ? null : rows.length === 0 ? (
          filtered || source !== 'all' ? (
            <p className="text-muted-fg text-sm">
              {t(source === 'conflicts' && !filtered ? m.noConflicts : m.noMatch)}
            </p>
          ) : (
            <EmptyPanel
              title={t(m.emptyTitle)}
              body={t(m.emptyBody)}
              actions={
                canWrite ? (
                  <Button onClick={() => void recompute()}>{t(m.recompute)}</Button>
                ) : undefined
              }
            />
          )
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm" aria-label={t(m.title)}>
                <thead>
                  <tr className="text-muted-fg text-left">
                    {canWrite ? (
                      <th className="w-8 py-1 font-normal">
                        <Checkbox
                          aria-label={t(m.selectAll)}
                          checked={shown.length > 0 && shown.length === rows.length}
                          onCheckedChange={(checked) => {
                            setSelected(new Set(checked ? rows.map((row) => row.id) : []));
                          }}
                        />
                      </th>
                    ) : null}
                    <th className="py-1 font-normal">{t(m.column.source)}</th>
                    <th className="py-1 font-normal">{t(m.column.target)}</th>
                    <th className="py-1 font-normal">{t(m.column.type)}</th>
                    <th className="py-1 font-normal">{t(m.column.origin)}</th>
                    <th className="py-1 font-normal">{t(m.column.created)}</th>
                    <th className="py-1 font-normal">
                      <span className="sr-only">{t(m.column.actions)}</span>
                    </th>
                  </tr>
                </thead>
                {groups.map((group) => (
                  <tbody key={group.key}>
                    {group.title === null ? null : (
                      <tr className="border-border border-t">
                        <th
                          colSpan={canWrite ? 7 : 6}
                          scope="rowgroup"
                          className="bg-subtle py-1.5 pl-2 text-left font-medium"
                        >
                          {group.title}
                        </th>
                      </tr>
                    )}
                    {group.rows.map((row) => (
                      <SuggestionRow
                        key={row.id}
                        row={row}
                        canWrite={canWrite}
                        busy={busy}
                        checked={selected.has(row.id)}
                        onCheck={(on) => {
                          toggle(row.id, on);
                        }}
                        onApprove={() => void approve([row.id])}
                        onReject={() => {
                          setRejecting([row.id]);
                        }}
                        onType={(type) => void changeType(row, type)}
                        onEvidence={() => {
                          setEvidenceOf(row);
                        }}
                      />
                    ))}
                  </tbody>
                ))}
              </table>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-fg text-xs">
                {total === null ? null : `${format.number(total)} · ${t(m.keys)}`}
              </span>
              {list.hasNextPage ? (
                <Button
                  disabled={list.isFetchingNextPage}
                  onClick={() => {
                    void list.fetchNextPage();
                  }}
                >
                  {t(m.loadMore)}
                </Button>
              ) : null}
            </div>
          </>
        )}
      </div>
      {rejecting === null ? null : (
        <RejectDialog
          count={rejecting.length}
          onClose={() => {
            setRejecting(null);
          }}
          onReject={(reason, alternative) => {
            const ids = rejecting;
            setRejecting(null);
            void reject(ids, reason, alternative);
          }}
        />
      )}
      <ConfirmDialog
        open={approvingAll}
        onOpenChange={setApprovingAll}
        title={t(m.approveAllTitle, { count: total ?? 0 })}
        body={t(m.approveAllBody)}
        confirmLabel={t(relations.approve)}
        onConfirm={() => void approveAll()}
      />
      {evidenceOf === null ? null : (
        <SuggestionEvidence
          client={scoped}
          row={evidenceOf}
          onClose={() => {
            setEvidenceOf(null);
          }}
        />
      )}
    </>
  );
}

/** The loaded rows under their source product, in the order of each product's best suggestion. */
function bySource(rows: readonly ProductRelation[]) {
  const groups = new Map<string, { key: string; title: string; rows: ProductRelation[] }>();
  for (const row of rows) {
    const { id, name } = row.source_product;
    const group = groups.get(id) ?? { key: id, title: name, rows: [] };
    group.rows.push(row);
    groups.set(id, group);
  }
  return [...groups.values()];
}

function RejectDialog({
  count,
  onClose,
  onReject,
}: {
  count: number;
  onClose: () => void;
  onReject: (reason: RejectionReason, alternative: boolean) => void;
}) {
  const t = useT();
  const [reason, setReason] = useState<RejectionReason>('not_complementary');
  const [alternative, setAlternative] = useState(true);
  const substitute = reason === 'substitute_not_complement';
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.rejectTitle, { count })}
      footer={
        <Button
          variant="danger"
          onClick={() => {
            onReject(reason, substitute && alternative);
          }}
        >
          {t(relations.reject)}
        </Button>
      }
    >
      <p className="text-muted-fg text-sm">{t(m.rejectBody)}</p>
      <label className="flex flex-col gap-1 text-sm">
        {t(relations.rejectReason)}
        <Select
          value={reason}
          onValueChange={(value) => {
            setReason(value as RejectionReason);
          }}
          options={REJECTION_REASON_CODE_VALUES.map((code) => ({
            value: code,
            label: t(relations.rejectionLabel[code]),
          }))}
        />
      </label>
      {substitute ? (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={alternative} onCheckedChange={setAlternative} />
          {t(m.makeAlternative)}
        </label>
      ) : null}
    </Dialog>
  );
}
