import { callOperation } from '@commerce/api-client';
import {
  REVIEW_REPORT_REASON_VALUES,
  reviewReportResolve,
  type ReviewReport,
} from '@commerce/contracts';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  ErrorPanel,
  Select,
  StatusBadge,
  useToast,
} from '../../../shared/ui';
import { reportsQuery, type ReportReason, type ReportStatus } from '../api/queries';
import { reviewsMessages as m } from '../lib/messages';
import { problemMessage } from '../lib/problem';
import type { ReviewsSearch } from '../lib/search';
import { STATUS_TONE } from './review-panel';

const ANY = 'any';

type Group = {
  reviewId: string;
  review: ReviewReport['review'];
  reportIds: string[];
  reasons: Map<ReportReason, number>;
  first: string;
  last: string;
};

/** §12.8: reports grouped by review (the list is flat), newest group first. */
function groupByReview(reports: readonly ReviewReport[]): Group[] {
  const groups = new Map<string, Group>();
  for (const report of reports) {
    const group: Group = groups.get(report.review_id) ?? {
      reviewId: report.review_id,
      review: report.review,
      reportIds: [],
      reasons: new Map(),
      first: report.created_at,
      last: report.created_at,
    };
    group.reportIds.push(report.id);
    group.reasons.set(report.reason, (group.reasons.get(report.reason) ?? 0) + 1);
    if (report.created_at < group.first) group.first = report.created_at;
    if (report.created_at > group.last) group.last = report.created_at;
    groups.set(report.review_id, group);
  }
  return [...groups.values()];
}

/** §12.8 reports: grouped by review; Dismiss all or Uphold (rejects the review). */
export function ReportsTab({
  environmentId,
  search,
  onSearch,
  canModerate,
}: {
  environmentId: string;
  search: ReviewsSearch;
  onSearch: (patch: Partial<ReviewsSearch>) => void;
  canModerate: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const status: ReportStatus = search.report_status ?? 'open';
  const reports = useInfiniteQuery(reportsQuery(api, environmentId, status, search.report_reason));
  const groups = groupByReview(reports.data?.pages.flatMap((page) => page.items) ?? []);
  const [upholding, setUpholding] = useState<Group | null>(null);

  const resolve = async (group: Group, action: 'dismiss' | 'uphold') => {
    try {
      await callOperation({ ...api, environmentId }, reviewReportResolve, {
        report_ids: group.reportIds,
        action,
      });
      show({ message: t(action === 'dismiss' ? m.reports.dismissed : m.reports.upheld) });
      await queryClient.invalidateQueries();
    } catch (error) {
      show({ message: problemMessage(error) ?? t(m.failed) });
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-40">
          <Select
            aria-label={t(m.filter.reportStatus)}
            value={status}
            onValueChange={(value) => {
              onSearch({ report_status: value === 'open' ? undefined : (value as ReportStatus) });
            }}
            options={(['open', 'dismissed', 'upheld'] as const).map((value) => ({
              value,
              label: t(m.reportStatus[value]),
            }))}
          />
        </div>
        <div className="w-44">
          <Select
            aria-label={t(m.filter.reportReason)}
            value={search.report_reason ?? ANY}
            onValueChange={(value) => {
              onSearch({ report_reason: value === ANY ? undefined : (value as ReportReason) });
            }}
            options={[
              { value: ANY, label: t(m.filter.reportReason) },
              ...REVIEW_REPORT_REASON_VALUES.map((value) => ({
                value,
                label: t(m.reportReason[value]),
              })),
            ]}
          />
        </div>
      </div>
      {reports.isError ? (
        <ErrorPanel
          error={reports.error}
          onRetry={() => {
            void reports.refetch();
          }}
        />
      ) : reports.isPending ? null : groups.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.reports.empty)}</p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="review-reports">
          {groups.map((group) => (
            <li
              key={group.reviewId}
              className="border-border flex flex-wrap items-start justify-between gap-3 rounded border p-3 text-sm"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <ReviewExcerpt group={group} />
                <p className="flex flex-wrap gap-2">
                  <span className="num font-medium">
                    {t(m.reports.count, { count: group.reportIds.length })}
                  </span>
                  {[...group.reasons].map(([reason, count]) => (
                    <span key={reason} className="text-muted-fg">
                      {t(m.reports.breakdown, { reason: t(m.reportReason[reason]), count })}
                    </span>
                  ))}
                </p>
                <p className="text-muted-fg text-xs">
                  {t(m.reports.firstLast, {
                    first: format.dateTime(group.first),
                    last: format.dateTime(group.last),
                  })}
                </p>
              </div>
              <div className="flex gap-2">
                <Button
                  variant="ghost"
                  onClick={() => {
                    onSearch({ tab: 'all', review: group.reviewId });
                  }}
                >
                  {t(m.reports.openReview)}
                </Button>
                {canModerate && status === 'open' ? (
                  <>
                    <Button
                      onClick={() => {
                        void resolve(group, 'dismiss');
                      }}
                    >
                      {t(m.reports.dismiss)}
                    </Button>
                    <Button
                      variant="danger-outline"
                      onClick={() => {
                        setUpholding(group);
                      }}
                    >
                      {t(m.reports.uphold)}
                    </Button>
                  </>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {reports.hasNextPage ? (
        <div>
          <Button
            onClick={() => {
              void reports.fetchNextPage();
            }}
          >
            {t(m.loadMore)}
          </Button>
        </div>
      ) : null}
      <ConfirmDialog
        open={upholding !== null}
        onOpenChange={(open) => {
          if (!open) setUpholding(null);
        }}
        title={t(m.reports.upholdTitle)}
        body={t(m.reports.upholdBody)}
        confirmLabel={t(m.reports.uphold)}
        destructive
        onConfirm={() => {
          const group = upholding;
          setUpholding(null);
          if (group !== null) void resolve(group, 'uphold');
        }}
      />
    </div>
  );
}

/** The reported review in short, as `review.reports_list` gives it (§12.8). */
function ReviewExcerpt({ group }: { group: Group }) {
  const t = useT();
  const review = group.review;
  if (review === null) {
    return <p className="num text-xs">{t(m.reports.review, { id: group.reviewId })}</p>;
  }
  return (
    <div className="flex flex-col gap-0.5">
      <p className="flex flex-wrap items-center gap-2">
        <StatusBadge tone={STATUS_TONE[review.status]}>{t(m.status[review.status])}</StatusBadge>
        <span className="num text-xs">{t(m.panel.rating, { rating: review.rating })}</span>
        {review.title === null ? null : <span className="font-medium">{review.title}</span>}
        {review.product_name === null ? null : (
          <span className="text-muted-fg text-xs">{review.product_name}</span>
        )}
      </p>
      {review.excerpt === null ? null : <p className="text-muted-fg">{review.excerpt}</p>}
    </div>
  );
}
