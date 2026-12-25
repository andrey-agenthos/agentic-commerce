import { callOperation } from '@commerce/api-client';
import { reviewBulkModerate } from '@commerce/contracts';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Checkbox, EmptyPanel, ErrorPanel, cn, useToast } from '../../../shared/ui';
import { reviewsQuery } from '../api/queries';
import { reviewsMessages as m } from '../lib/messages';
import { problemMessage } from '../lib/problem';
import type { ReviewsSearch } from '../lib/search';
import { ReviewFilterRow, filtersOf } from './filters';
import { RejectDialog, type Rejection } from './reject-dialog';
import { ReviewPanel, type ReviewPermissions } from './review-panel';

const SHORTCUTS: Record<string, string | undefined> = {
  a: 'approve',
  r: 'reject',
  s: 'skip',
  p: 'reply',
  f: 'feature',
};

/**
 * §12.6 moderation queue: pending reviews, oldest first, in a split view (list left, the
 * selected review right) with bulk approve / reject.
 */
export function QueueTab({
  environmentId,
  search,
  onSearch,
  permissions,
}: {
  environmentId: string;
  search: ReviewsSearch;
  onSearch: (patch: Partial<ReviewsSearch>) => void;
  permissions: ReviewPermissions;
}) {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const reviews = useInfiniteQuery(
    reviewsQuery(api, environmentId, { ...filtersOf(search), status: 'pending', order: 'oldest' }),
  );
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulkRejecting, setBulkRejecting] = useState(false);
  // The queue works oldest first (§12.6): `review.list` with `order: 'oldest'`.
  const items = reviews.data?.pages.flatMap((page) => page.items) ?? [];
  const current = items.find((item) => item.id === search.review) ?? items[0];
  const nextOf = (id: string) => {
    const index = items.findIndex((item) => item.id === id);
    return items[index + 1]?.id ?? items[index - 1]?.id;
  };
  const picked = items.filter((item) => selected.has(item.id)).map((item) => item.id);
  const currentId = current?.id;
  const order = items.map((item) => item.id).join(' ');

  // §12.6 shortcuts: A approve, R reject, S skip, P reply, F feature, J/K next and previous. The
  // panel's buttons carry `data-shortcut`; a key does nothing while typing or with a dialog open.
  useEffect(() => {
    const ids = order === '' ? [] : order.split(' ');
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) {
        return;
      }
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const key = event.key.toLowerCase();
      if (key === 'j' || key === 'k') {
        const index = currentId === undefined ? -1 : ids.indexOf(currentId);
        const next = ids[key === 'j' ? index + 1 : index - 1];
        if (next !== undefined) {
          event.preventDefault();
          onSearch({ review: next });
        }
        return;
      }
      const action = SHORTCUTS[key];
      if (action === undefined) return;
      const element = document.querySelector<HTMLElement>(`[data-shortcut="${action}"]`);
      if (element === null) return;
      event.preventDefault();
      if (action === 'reply') element.focus();
      else element.click();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [order, currentId, onSearch]);

  const bulk = async (action: 'approve' | 'reject', rejection?: Rejection) => {
    try {
      const result = await callOperation({ ...api, environmentId }, reviewBulkModerate, {
        ids: picked,
        action,
        ...(rejection === undefined
          ? {}
          : {
              reason: rejection.reason,
              note: rejection.note,
              notify_author: rejection.notify,
            }),
      });
      show({
        message:
          result.errors.length > 0
            ? t(m.queue.bulkErrors, { count: result.errors.length })
            : t(m.queue.bulkDone, { count: result.updated }),
      });
      setSelected(new Set());
      await queryClient.invalidateQueries();
    } catch (error) {
      show({ message: problemMessage(error) ?? t(m.failed) });
    }
  };

  const filters = (
    <ReviewFilterRow
      search={search}
      keys={['rating', 'verified', 'media', 'reported', 'reason']}
      onChange={(patch) => {
        setSelected(new Set());
        onSearch({ ...patch, review: undefined });
      }}
    />
  );
  if (reviews.isError) {
    return (
      <div className="flex flex-col gap-3">
        {filters}
        <ErrorPanel
          error={reviews.error}
          onRetry={() => {
            void reviews.refetch();
          }}
        />
      </div>
    );
  }
  if (reviews.isPending) return filters;
  if (items.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        {filters}
        <EmptyPanel
          title={t(m.queue.emptyTitle)}
          body={t(m.queue.emptyBody)}
          actions={
            <>
              <Button
                onClick={() => {
                  onSearch({ tab: 'all', review: undefined });
                }}
              >
                {t(m.queue.openAll)}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  onSearch({ tab: 'settings', review: undefined });
                }}
              >
                {t(m.queue.adjustRules)}
              </Button>
            </>
          }
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {filters}
      {permissions.moderate ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-2">
            <Checkbox
              checked={
                picked.length === 0
                  ? false
                  : picked.length === items.length
                    ? true
                    : 'indeterminate'
              }
              onCheckedChange={(checked) => {
                setSelected(new Set(checked ? items.map((item) => item.id) : []));
              }}
            />
            {t(m.queue.selectAll)}
          </label>
          {picked.length > 0 ? (
            <>
              <span className="text-muted-fg num">
                {t(m.queue.selected, { count: picked.length })}
              </span>
              <Button
                variant="primary"
                onClick={() => {
                  void bulk('approve');
                }}
              >
                {t(m.queue.approveSelected)}
              </Button>
              <Button
                variant="danger-outline"
                onClick={() => {
                  setBulkRejecting(true);
                }}
              >
                {t(m.queue.rejectSelected)}
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
      <p className="text-muted-fg text-xs" data-testid="review-shortcuts">
        {t(m.queue.shortcuts)}
      </p>
      <div className="grid gap-4 md:grid-cols-[minmax(16rem,22rem)_1fr]">
        <ul className="border-border flex flex-col rounded border" data-testid="review-queue">
          {items.map((item) => (
            <li
              key={item.id}
              className={cn(
                'border-border flex items-start gap-2 border-b p-2 last:border-b-0',
                item.id === current?.id ? 'bg-subtle' : null,
              )}
            >
              {permissions.moderate ? (
                <Checkbox
                  className="mt-1"
                  aria-label={t(m.queue.select, { id: item.id })}
                  checked={selected.has(item.id)}
                  onCheckedChange={(checked) => {
                    const next = new Set(selected);
                    if (checked) next.add(item.id);
                    else next.delete(item.id);
                    setSelected(next);
                  }}
                />
              ) : null}
              <Button
                variant="ghost"
                className="h-auto min-w-0 flex-1 flex-col items-start gap-0.5 px-1.5 py-1 text-left whitespace-normal"
                aria-current={item.id === current?.id ? 'true' : undefined}
                onClick={() => {
                  onSearch({ review: item.id });
                }}
              >
                <span className="num text-xs">
                  {item.product === null
                    ? t(m.panel.rating, { rating: item.rating })
                    : t(m.queue.ratingProduct, { rating: item.rating, product: item.product.name })}
                </span>
                <span className="line-clamp-1 font-medium">
                  {item.title ?? item.body ?? item.id}
                </span>
                <span className="text-muted-fg text-xs font-normal">
                  {item.moderation_reason === null
                    ? t(m.queue.meta, {
                        author: item.author_name,
                        when: format.relative(item.created_at),
                      })
                    : t(m.queue.metaReason, {
                        author: item.author_name,
                        when: format.relative(item.created_at),
                        reason: t(m.reason[item.moderation_reason]),
                      })}
                </span>
              </Button>
            </li>
          ))}
          {reviews.hasNextPage ? (
            <li className="p-2">
              <Button
                onClick={() => {
                  void reviews.fetchNextPage();
                }}
              >
                {t(m.loadMore)}
              </Button>
            </li>
          ) : null}
        </ul>
        <div className="min-w-0">
          {current === undefined ? (
            <p className="text-muted-fg text-sm">{t(m.queue.pickOne)}</p>
          ) : (
            <ReviewPanel
              key={current.id}
              environmentId={environmentId}
              reviewId={current.id}
              permissions={permissions}
              onModerated={() => {
                onSearch({ review: nextOf(current.id) });
              }}
              onSkip={() => {
                onSearch({ review: nextOf(current.id) });
              }}
            />
          )}
        </div>
      </div>
      {bulkRejecting ? (
        <RejectDialog
          count={picked.length}
          onClose={() => {
            setBulkRejecting(false);
          }}
          onSubmit={(rejection) => {
            setBulkRejecting(false);
            void bulk('reject', rejection);
          }}
        />
      ) : null}
    </div>
  );
}
