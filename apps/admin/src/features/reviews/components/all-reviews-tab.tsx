import { useInfiniteQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, ErrorPanel, Sheet, StatusBadge } from '../../../shared/ui';
import { reviewsQuery } from '../api/queries';
import { reviewsMessages as m } from '../lib/messages';
import type { ReviewsSearch } from '../lib/search';
import { ReviewFilterRow, filtersOf } from './filters';
import { ReviewPanel, STATUS_TONE, type ReviewPermissions } from './review-panel';
import { ReviewProduct, useThumbnails } from './review-product';

const excerpt = (text: string | null) =>
  text === null ? '' : text.length > 80 ? `${text.slice(0, 80)}…` : text;

/** §12.7 all reviews: every status with the filters `review.list` supports; a row opens the panel. */
export function AllReviewsTab({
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
  const router = useRouter();
  const { api } = router.options.context;
  const reviews = useInfiniteQuery(reviewsQuery(api, environmentId, filtersOf(search)));
  const rows = reviews.data?.pages.flatMap((page) => page.items) ?? [];
  const thumbnails = useThumbnails(environmentId, rows);

  return (
    <div className="flex flex-col gap-3">
      <ReviewFilterRow
        search={search}
        keys={['status', 'rating', 'verified', 'media', 'reported', 'reason', 'category', 'sort']}
        onChange={onSearch}
        environmentId={environmentId}
      />
      {reviews.isError ? (
        <ErrorPanel
          error={reviews.error}
          onRetry={() => {
            void reviews.refetch();
          }}
        />
      ) : reviews.isPending ? null : rows.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.all.empty)}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="reviews-table">
            <thead>
              <tr className="text-muted-fg text-left">
                <th className="py-1 font-normal">{t(m.all.column.product)}</th>
                <th className="py-1 font-normal">{t(m.all.column.rating)}</th>
                <th className="py-1 font-normal">{t(m.all.column.title)}</th>
                <th className="py-1 font-normal">{t(m.all.column.author)}</th>
                <th className="py-1 font-normal">{t(m.all.column.verified)}</th>
                <th className="py-1 font-normal">{t(m.all.column.status)}</th>
                <th className="py-1 text-right font-normal">{t(m.all.column.helpful)}</th>
                <th className="py-1 text-right font-normal">{t(m.all.column.reports)}</th>
                <th className="py-1 font-normal">{t(m.all.column.reply)}</th>
                <th className="py-1 font-normal">{t(m.all.column.locale)}</th>
                <th className="py-1 font-normal">{t(m.all.column.submitted)}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-border hover:bg-subtle border-t">
                  <td className="max-w-56 py-1.5">
                    <ReviewProduct review={row} thumbnails={thumbnails} compact />
                  </td>
                  <td className="num py-1.5">{row.rating}</td>
                  <td className="py-1.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-auto max-w-80 justify-start px-1 py-0.5 text-left whitespace-normal"
                      aria-label={t(m.all.open, { id: row.id })}
                      onClick={() => {
                        onSearch({ review: row.id });
                      }}
                    >
                      {row.title ?? excerpt(row.body)}
                    </Button>
                  </td>
                  <td className="py-1.5">{row.author_name}</td>
                  <td className="py-1.5">
                    {row.is_verified_purchase ? (
                      <StatusBadge tone="info">{t(m.panel.verified)}</StatusBadge>
                    ) : null}
                  </td>
                  <td className="py-1.5">
                    <StatusBadge tone={STATUS_TONE[row.status]}>
                      {t(m.status[row.status])}
                    </StatusBadge>
                  </td>
                  <td className="num py-1.5 text-right">
                    {t(m.all.helpful, {
                      up: format.number(row.helpful_count),
                      down: format.number(row.not_helpful_count),
                    })}
                  </td>
                  <td className="num py-1.5 text-right">{format.number(row.report_count)}</td>
                  <td className="py-1.5">{row.reply === null ? null : t(m.all.hasReply)}</td>
                  <td className="py-1.5">{row.locale}</td>
                  <td className="py-1.5">{format.dateTime(row.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {reviews.hasNextPage ? (
        <div>
          <Button
            onClick={() => {
              void reviews.fetchNextPage();
            }}
          >
            {t(m.loadMore)}
          </Button>
        </div>
      ) : null}
      <Sheet
        open={search.review !== undefined}
        onOpenChange={(open) => {
          if (!open) onSearch({ review: undefined });
        }}
        title={t(m.title)}
        size="md"
      >
        {search.review === undefined ? null : (
          <ReviewPanel
            key={search.review}
            environmentId={environmentId}
            reviewId={search.review}
            permissions={permissions}
            onModerated={() => {
              onSearch({ review: undefined });
            }}
          />
        )}
      </Sheet>
    </div>
  );
}
