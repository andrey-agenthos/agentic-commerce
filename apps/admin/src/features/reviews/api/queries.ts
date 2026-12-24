import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  assetPreviewUrls,
  categoryList,
  reviewGet,
  reviewList,
  reviewReportsList,
  reviewSettingsGet,
  type REVIEW_ADMIN_SORT_VALUES,
  type REVIEW_MODERATION_REASON_VALUES,
  type REVIEW_REPORT_REASON_VALUES,
  type REVIEW_STATUS_VALUES,
} from '@commerce/contracts';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';

export type ReviewFilters = {
  status?: (typeof REVIEW_STATUS_VALUES)[number] | undefined;
  rating?: number | undefined;
  verified?: boolean | undefined;
  has_media?: boolean | undefined;
  reported?: boolean | undefined;
  moderation_reason?: (typeof REVIEW_MODERATION_REASON_VALUES)[number] | undefined;
  order?: 'newest' | 'oldest' | undefined;
  sort?: (typeof REVIEW_ADMIN_SORT_VALUES)[number] | undefined;
  category_id?: string | undefined;
};

const defined = (value: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));

/** `review.list` with the filters of §12.6 / §12.7; newest first unless `order` is `oldest`. */
export function reviewsQuery(
  client: ApiClientOptions,
  environmentId: string,
  filters: ReviewFilters,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return infiniteQueryOptions({
    queryKey: [reviewList.name, environmentId, filters] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        { ...client, environmentId },
        reviewList,
        {
          first: 50,
          ...(pageParam === undefined ? {} : { after: pageParam }),
          ...defined({
            status: filters.status === undefined ? undefined : [filters.status],
            rating: filters.rating === undefined ? undefined : [filters.rating],
            verified: filters.verified,
            has_media: filters.has_media,
            reported: filters.reported,
            moderation_reason:
              filters.moderation_reason === undefined ? undefined : [filters.moderation_reason],
            order: filters.order,
            sort: filters.sort,
            category_ids: filters.category_id === undefined ? undefined : [filters.category_id],
          }),
        },
        { signal },
      ),
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}

/** One review with its reports (`review.get`); null when it is gone. */
export function reviewQuery(client: ApiClientOptions, environmentId: string, id: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [reviewGet.name, environmentId, id] as const,
    queryFn: async ({ signal }) => {
      try {
        return await callOperation({ ...client, environmentId }, reviewGet, { id }, { signal });
      } catch (error) {
        if (error instanceof ApiRequestError && error.status === 404) return null;
        throw error;
      }
    },
  });
}

export type ReportStatus = 'open' | 'dismissed' | 'upheld';
export type ReportReason = (typeof REVIEW_REPORT_REASON_VALUES)[number];

/** `review.reports_list` by status and reason (§12.8), newest first. */
export function reportsQuery(
  client: ApiClientOptions,
  environmentId: string,
  status: ReportStatus,
  reason?: ReportReason,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return infiniteQueryOptions({
    queryKey: [reviewReportsList.name, environmentId, status, reason ?? null] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        { ...client, environmentId },
        reviewReportsList,
        {
          first: 100,
          status,
          ...(reason === undefined ? {} : { reason: [reason] }),
          ...(pageParam === undefined ? {} : { after: pageParam }),
        },
        { signal },
      ),
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}

/** The review settings of the environment (§12.10). */
export function reviewSettingsQuery(client: ApiClientOptions, environmentId: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [reviewSettingsGet.name, environmentId] as const,
    queryFn: ({ signal }) =>
      callOperation({ ...client, environmentId }, reviewSettingsGet, {}, { signal }),
  });
}

/** The categories for the category filter (§12.7): the first 100 in tree order. */
export function reviewCategoriesQuery(client: ApiClientOptions, environmentId: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [categoryList.name, environmentId, 'review-filter'] as const,
    queryFn: ({ signal }) =>
      callOperation({ ...client, environmentId }, categoryList, { first: 100 }, { signal }),
    staleTime: 5 * 60_000,
  });
}

/** Preview URLs of product thumbnails (F09 `asset.preview_urls`), by asset id. */
export function thumbnailsQuery(
  client: ApiClientOptions,
  environmentId: string,
  assetIds: readonly string[],
) {
  const ids = [...new Set(assetIds)].sort().slice(0, 100);
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [assetPreviewUrls.name, environmentId, ids] as const,
    queryFn: async ({ signal }) => {
      const answer = await callOperation(
        { ...client, environmentId },
        assetPreviewUrls,
        { ids },
        { signal },
      );
      return new Map(
        answer.items.flatMap((item) => (item.url === null ? [] : [[item.id, item.url] as const])),
      );
    },
    enabled: ids.length > 0,
    staleTime: 5 * 60_000,
  });
}
