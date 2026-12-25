import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  copurchaseRun,
  REJECTION_REASON_CODE_VALUES,
  RELATION_TYPE_VALUES,
  relationApprove,
  relationList,
  relationReject,
  type ProductRelation,
} from '@commerce/contracts';
import { useInfiniteQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT, type MessageDescriptor } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  Dialog,
  EmptyPanel,
  ErrorPanel,
  PageHeader,
  Select,
  StatusBadge,
  Tabs,
  TabsList,
  TabsTrigger,
  useToast,
} from '../../../shared/ui';
import { suggestionsQuery } from '../api/suggestion-queries';
import { merchandisingMessages } from '../lib/messages';
import { suggestionMessages as m } from '../lib/suggestion-messages';
import {
  SUGGESTION_SOURCES,
  type SuggestionSource,
  type SuggestionsSearch,
} from '../lib/suggestion-search';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/merchandising/suggestions');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const relations = merchandisingMessages.relations;
type RejectionReason = (typeof REJECTION_REASON_CODE_VALUES)[number];
const SCORES = ['0.25', '0.5', '0.75'] as const;

function messageOf(error: unknown): string | undefined {
  return error instanceof ApiRequestError ? error.body?.errors[0]?.message : undefined;
}

/**
 * F11 §12.3 suggestions inbox (F11.12 part 1): suggested relations of every product, by source,
 * to approve or reject one by one or in bulk. Evidence, grouping, keyboard and the feedback
 * insights come with part 2 (after the AI slices).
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
  const filtered = search.type !== undefined || search.min_score !== undefined;
  const shown = rows.filter((row) => selected.has(row.id)).map((row) => row.id);

  const onSearch = (patch: Partial<SuggestionsSearch>) => {
    setSelected(new Set());
    void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true });
  };
  const done = async () => {
    setSelected(new Set());
    await queryClient.invalidateQueries({ queryKey: [relationList.name] });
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
  const approve = async (ids: readonly string[]) => {
    setBusy(true);
    try {
      const { results } = await callOperation(scoped, relationApprove, { ids: [...ids] });
      report(results, m.approved);
      await done();
    } catch (error) {
      show({ message: messageOf(error) ?? t(m.failed) });
    } finally {
      setBusy(false);
    }
  };
  const reject = async (ids: readonly string[], reason: RejectionReason) => {
    setBusy(true);
    try {
      const { results } = await callOperation(scoped, relationReject, {
        ids: [...ids],
        rejection_reason_code: reason,
      });
      report(results, m.rejected);
      await done();
    } catch (error) {
      show({ message: messageOf(error) ?? t(m.failed) });
    } finally {
      setBusy(false);
    }
  };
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

  return (
    <>
      <PageHeader title={t(m.title)} />
      <div className="flex flex-col gap-4 p-6">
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
          <label className="flex w-56 flex-col gap-1 text-xs">
            {t(m.type)}
            <Select
              value={search.type ?? ''}
              onValueChange={(value) => {
                onSearch({
                  type: value === '' ? undefined : (value as SuggestionsSearch['type']),
                });
              }}
              options={[
                { value: '', label: t(m.any) },
                ...RELATION_TYPE_VALUES.map((value) => ({
                  value,
                  label: t(relations.typeLabel[value]),
                })),
              ]}
            />
          </label>
          <label className="flex w-40 flex-col gap-1 text-xs">
            {t(m.minScore)}
            <Select
              value={search.min_score === undefined ? '' : String(search.min_score)}
              onValueChange={(value) => {
                onSearch({ min_score: value === '' ? undefined : Number(value) });
              }}
              options={[
                { value: '', label: t(m.any) },
                ...SCORES.map((value) => ({ value, label: format.number(Number(value)) })),
              ]}
            />
          </label>
          {canWrite && shown.length > 0 ? (
            <div className="ml-auto flex items-center gap-2">
              <span className="text-muted-fg text-xs">
                {t(m.selected, { count: format.number(shown.length) })}
              </span>
              <Button disabled={busy} onClick={() => void approve(shown)}>
                {t(m.approveSelected)}
              </Button>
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
            <p className="text-muted-fg text-sm">{t(m.noMatch)}</p>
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
                    {canWrite ? (
                      <th className="py-1 font-normal">
                        <span className="sr-only">{t(m.column.actions)}</span>
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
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
                    />
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-fg text-xs">
                {total === null ? null : format.number(total)}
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
          onReject={(reason) => {
            const ids = rejecting;
            setRejecting(null);
            void reject(ids, reason);
          }}
        />
      )}
    </>
  );
}

function SuggestionRow({
  row,
  canWrite,
  busy,
  checked,
  onCheck,
  onApprove,
  onReject,
}: {
  row: ProductRelation;
  canWrite: boolean;
  busy: boolean;
  checked: boolean;
  onCheck: (on: boolean) => void;
  onApprove: () => void;
  onReject: () => void;
}) {
  const t = useT();
  const format = useFormat();
  return (
    <tr className="border-border hover:bg-subtle border-t">
      {canWrite ? (
        <td className="py-1.5">
          <Checkbox
            aria-label={t(m.select, {
              source: row.source_product.name,
              target: row.target_product.name,
            })}
            checked={checked}
            onCheckedChange={(value) => {
              onCheck(value);
            }}
          />
        </td>
      ) : null}
      <td className="py-1.5">{row.source_product.name}</td>
      <td className="py-1.5">{row.target_product.name}</td>
      <td className="py-1.5">{t(relations.typeLabel[row.relation_type])}</td>
      <td className="py-1.5">
        <span className="flex items-center gap-2">
          <StatusBadge tone="warn">{t(relations.originLabel[row.origin_detail])}</StatusBadge>
          <span className="num text-xs">{format.number(Number(row.score))}</span>
        </span>
      </td>
      <td className="text-muted-fg py-1.5 text-xs">{format.relative(row.created_at)}</td>
      {canWrite ? (
        <td className="py-1.5">
          <span className="flex justify-end gap-2">
            <Button size="sm" disabled={busy} onClick={onApprove}>
              {t(relations.approve)}
            </Button>
            <Button size="sm" variant="danger-outline" disabled={busy} onClick={onReject}>
              {t(relations.reject)}
            </Button>
          </span>
        </td>
      ) : null}
    </tr>
  );
}

function RejectDialog({
  count,
  onClose,
  onReject,
}: {
  count: number;
  onClose: () => void;
  onReject: (reason: RejectionReason) => void;
}) {
  const t = useT();
  const [reason, setReason] = useState<RejectionReason>('not_complementary');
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
            onReject(reason);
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
    </Dialog>
  );
}
