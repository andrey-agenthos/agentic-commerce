import {
  REVIEW_ADMIN_SORT_VALUES,
  REVIEW_MODERATION_REASON_VALUES,
  REVIEW_STATUS_VALUES,
} from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useT } from '../../../shared/i18n';
import { Select } from '../../../shared/ui';
import { reviewCategoriesQuery, type ReviewFilters } from '../api/queries';
import { reviewsMessages as m } from '../lib/messages';
import type { ReviewsSearch } from '../lib/search';

const ANY = 'any';
type FilterKey =
  'status' | 'rating' | 'verified' | 'media' | 'reported' | 'reason' | 'category' | 'sort';
const NEWEST = 'newest';

/** The list filters of the URL as `review.list` input. */
export function filtersOf(search: ReviewsSearch): ReviewFilters {
  const flag = (value: 'true' | 'false' | undefined) =>
    value === undefined ? undefined : value === 'true';
  return {
    status: search.status,
    rating: search.rating,
    verified: flag(search.verified),
    has_media: flag(search.media),
    reported: flag(search.reported),
    moderation_reason: search.reason,
    sort: search.sort,
    category_id: search.category,
  };
}

/** Row 2 of the list (§12.6 / §12.7): the filters `review.list` supports, kept in the URL. */
export function ReviewFilterRow({
  search,
  keys,
  onChange,
  environmentId,
}: {
  search: ReviewsSearch;
  keys: readonly FilterKey[];
  onChange: (patch: Partial<ReviewsSearch>) => void;
  /** Needed with the `category` key. */
  environmentId?: string;
}) {
  const t = useT();
  const router = useRouter();
  const { api } = router.options.context;
  const categories = useQuery({
    ...reviewCategoriesQuery(api, environmentId ?? ''),
    enabled: keys.includes('category') && environmentId !== undefined,
  });
  const yesNo = [
    { value: ANY, label: t(m.any) },
    { value: 'true', label: t(m.yes) },
    { value: 'false', label: t(m.no) },
  ];
  const flag = (value: string) => (value === ANY ? undefined : (value as 'true' | 'false'));
  return (
    <div className="flex flex-wrap items-center gap-2">
      {keys.includes('status') ? (
        <div className="w-36">
          <Select
            aria-label={t(m.filter.status)}
            value={search.status ?? ANY}
            onValueChange={(value) => {
              onChange({
                status: value === ANY ? undefined : (value as ReviewsSearch['status']),
              });
            }}
            options={[
              { value: ANY, label: t(m.filter.status) },
              ...REVIEW_STATUS_VALUES.map((value) => ({ value, label: t(m.status[value]) })),
            ]}
          />
        </div>
      ) : null}
      {keys.includes('rating') ? (
        <div className="w-32">
          <Select
            aria-label={t(m.filter.rating)}
            value={search.rating === undefined ? ANY : String(search.rating)}
            onValueChange={(value) => {
              onChange({ rating: value === ANY ? undefined : Number(value) });
            }}
            options={[
              { value: ANY, label: t(m.filter.rating) },
              ...[5, 4, 3, 2, 1].map((rating) => ({
                value: String(rating),
                label: t(m.filter.ratingValue, { rating }),
              })),
            ]}
          />
        </div>
      ) : null}
      {keys.includes('verified') ? (
        <label className="flex items-center gap-1.5 text-sm">
          {t(m.filter.verified)}
          <div className="w-24">
            <Select
              aria-label={t(m.filter.verified)}
              value={search.verified ?? ANY}
              onValueChange={(value) => {
                onChange({ verified: flag(value) });
              }}
              options={yesNo}
            />
          </div>
        </label>
      ) : null}
      {keys.includes('media') ? (
        <label className="flex items-center gap-1.5 text-sm">
          {t(m.filter.media)}
          <div className="w-24">
            <Select
              aria-label={t(m.filter.media)}
              value={search.media ?? ANY}
              onValueChange={(value) => {
                onChange({ media: flag(value) });
              }}
              options={yesNo}
            />
          </div>
        </label>
      ) : null}
      {keys.includes('reported') ? (
        <label className="flex items-center gap-1.5 text-sm">
          {t(m.filter.reported)}
          <div className="w-24">
            <Select
              aria-label={t(m.filter.reported)}
              value={search.reported ?? ANY}
              onValueChange={(value) => {
                onChange({ reported: flag(value) });
              }}
              options={yesNo}
            />
          </div>
        </label>
      ) : null}
      {keys.includes('reason') ? (
        <div className="w-48">
          <Select
            aria-label={t(m.filter.reason)}
            value={search.reason ?? ANY}
            onValueChange={(value) => {
              onChange({
                reason: value === ANY ? undefined : (value as ReviewsSearch['reason']),
              });
            }}
            options={[
              { value: ANY, label: t(m.filter.reason) },
              ...REVIEW_MODERATION_REASON_VALUES.map((value) => ({
                value,
                label: t(m.reason[value]),
              })),
            ]}
          />
        </div>
      ) : null}
      {keys.includes('category') && categories.data !== undefined ? (
        <div className="w-48">
          <Select
            aria-label={t(m.filter.category)}
            value={search.category ?? ANY}
            onValueChange={(value) => {
              onChange({ category: value === ANY ? undefined : value });
            }}
            options={[
              { value: ANY, label: t(m.filter.category) },
              ...categories.data.items.map((category) => ({
                value: category.id,
                label: category.parent
                  ? t(m.filter.categoryChild, { parent: category.parent.name, name: category.name })
                  : category.name,
              })),
            ]}
          />
        </div>
      ) : null}
      {keys.includes('sort') ? (
        <div className="w-44">
          <Select
            aria-label={t(m.filter.sort)}
            value={search.sort ?? NEWEST}
            onValueChange={(value) => {
              onChange({
                sort: value === NEWEST ? undefined : (value as ReviewsSearch['sort']),
              });
            }}
            options={[
              { value: NEWEST, label: t(m.sort.newest) },
              ...REVIEW_ADMIN_SORT_VALUES.map((value) => ({ value, label: t(m.sort[value]) })),
            ]}
          />
        </div>
      ) : null}
    </div>
  );
}
