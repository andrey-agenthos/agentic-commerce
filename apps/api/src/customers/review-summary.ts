import { encodePublicId, type RatingSummary } from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import { emit, type EventContext } from '../attributes/support.js';
import type { ReviewCatalog } from './review-ports.js';

// F14 §8.14 rating summary (slice F14.12): kept in step with every review transition in the same
// transaction (BR-F14-44), then copied to F07's rating cache. Not yet: the nightly drift
// recompute (the `product_rating_summary.recompute` operation does it on demand), the cached
// environment mean (computed here from the summaries) and the 60 s event throttle.

type SummaryRow = typeof schema.productRatingSummary.$inferSelect;

/** What a published review adds to its product's summary; null while not published. */
export type SummaryState = {
  rating: number;
  verified: boolean;
  hasMedia: boolean;
  hasText: boolean;
} | null;

export function stateOf(row: schema.ProductReviewRow): SummaryState {
  if (row.status !== 'published' || row.deleted_at !== null) return null;
  return {
    rating: row.rating,
    verified: row.is_verified_purchase,
    hasMedia: row.media_count > 0,
    hasText: (row.body ?? '').trim() !== '',
  };
}

const sameState = (a: SummaryState, b: SummaryState) => JSON.stringify(a) === JSON.stringify(b);

/** round half up to `places` decimals of `numerator / denominator`, as text. */
function ratio(numerator: number, denominator: number, places: number): string {
  if (denominator === 0) return (0).toFixed(places);
  const scale = 10 ** places;
  return (Math.floor((numerator * scale) / denominator + 0.5) / scale).toFixed(places);
}

/** The environment's mean rating (4.0 until it has 50 published reviews). */
async function environmentMean(environmentId: string): Promise<number> {
  const rows = await db.execute<{ total: string | null; count: string | null }>(sql`
    select sum(rating_sum)::text as total, sum(review_count)::text as count
      from product_rating_summary where environment_id = ${environmentId}::uuid`);
  const count = Number(rows.rows[0]?.count ?? 0);
  if (count < 50) return 4;
  return Number(rows.rows[0]?.total ?? 0) / count;
}

export function presentSummary(productId: string, row: SummaryRow | undefined): RatingSummary {
  return {
    product_id: encodePublicId('prd', productId),
    review_count: row?.review_count ?? 0,
    rating_average: row ? Number(row.rating_average).toFixed(2) : '0.00',
    bayesian_average: row ? Number(row.bayesian_average).toFixed(3) : '0.000',
    histogram: {
      '1': row?.count_1 ?? 0,
      '2': row?.count_2 ?? 0,
      '3': row?.count_3 ?? 0,
      '4': row?.count_4 ?? 0,
      '5': row?.count_5 ?? 0,
    },
    verified_count: row?.verified_count ?? 0,
    with_media_count: row?.with_media_count ?? 0,
    with_text_count: row?.with_text_count ?? 0,
    last_published_at: row?.last_published_at ? row.last_published_at.toISOString() : null,
  };
}

export async function summariesOf(
  environmentId: string,
  productIds: readonly string[],
): Promise<Map<string, SummaryRow>> {
  if (productIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(schema.productRatingSummary)
    .where(
      and(
        eq(schema.productRatingSummary.environment_id, environmentId),
        inArray(schema.productRatingSummary.product_id, [...productIds]),
      ),
    );
  return new Map(rows.map((row) => [row.product_id, row]));
}

type Counts = Pick<
  SummaryRow,
  | 'review_count'
  | 'rating_sum'
  | 'count_1'
  | 'count_2'
  | 'count_3'
  | 'count_4'
  | 'count_5'
  | 'verified_count'
  | 'with_media_count'
  | 'with_text_count'
>;

const EMPTY: Counts = {
  review_count: 0,
  rating_sum: 0,
  count_1: 0,
  count_2: 0,
  count_3: 0,
  count_4: 0,
  count_5: 0,
  verified_count: 0,
  with_media_count: 0,
  with_text_count: 0,
};

function pickCounts(row: Counts): Counts {
  const keys = Object.keys(EMPTY) as (keyof Counts)[];
  return Object.fromEntries(keys.map((key) => [key, row[key]])) as Counts;
}

function add(counts: Counts, state: NonNullable<SummaryState>, sign: 1 | -1): Counts {
  const key = `count_${state.rating}` as 'count_1';
  return {
    ...counts,
    review_count: counts.review_count + sign,
    rating_sum: counts.rating_sum + sign * state.rating,
    [key]: counts[key] + sign,
    verified_count: counts.verified_count + (state.verified ? sign : 0),
    with_media_count: counts.with_media_count + (state.hasMedia ? sign : 0),
    with_text_count: counts.with_text_count + (state.hasText ? sign : 0),
  };
}

export type SummaryDeps = { catalog: ReviewCatalog; priorWeight: number; now: Date };

async function store(
  context: EventContext,
  environmentId: string,
  productId: string,
  counts: Counts,
  lastPublishedAt: Date | null,
  deps: SummaryDeps,
): Promise<void> {
  const mean = await environmentMean(environmentId);
  const c = deps.priorWeight;
  const values = {
    ...counts,
    rating_average: ratio(counts.rating_sum, counts.review_count, 2),
    bayesian_average:
      c + counts.review_count === 0
        ? '0.000'
        : (
            Math.round(((c * mean + counts.rating_sum) / (c + counts.review_count)) * 1000) / 1000
          ).toFixed(3),
    last_published_at: lastPublishedAt,
    updated_at: deps.now,
  };
  await db
    .insert(schema.productRatingSummary)
    .values({ environment_id: environmentId, product_id: productId, ...values })
    .onConflictDoUpdate({
      target: [schema.productRatingSummary.environment_id, schema.productRatingSummary.product_id],
      set: values,
    });
  await deps.catalog.setRatingCache(
    environmentId,
    productId,
    counts.review_count > 0 ? values.rating_average : null,
    counts.review_count,
  );
  const presented = presentSummary(productId, {
    ...values,
    environment_id: environmentId,
    product_id: productId,
    recomputed_at: deps.now,
  });
  await emit(context, 'product.rating_summary_updated', productId, {
    product_id: presented.product_id,
    review_count: presented.review_count,
    rating_average: presented.rating_average,
    bayesian_average: presented.bayesian_average,
    histogram: presented.histogram,
  });
}

/** §8.14 apply_delta: one review moved from `before` to `after`. */
export async function applyDelta(
  context: EventContext,
  environmentId: string,
  productId: string,
  before: SummaryState,
  after: SummaryState,
  deps: SummaryDeps,
): Promise<void> {
  if (sameState(before, after)) return;
  const [row] = await db
    .select()
    .from(schema.productRatingSummary)
    .where(
      and(
        eq(schema.productRatingSummary.environment_id, environmentId),
        eq(schema.productRatingSummary.product_id, productId),
      ),
    )
    .for('update');
  let counts: Counts = row ?? EMPTY;
  if (before) counts = add(counts, before, -1);
  if (after) counts = add(counts, after, 1);
  // The stored summary does not hold the review that moves (it was loaded by a seed, or the
  // counts drifted): count the product again from its reviews.
  if (Object.values(pickCounts(counts)).some((value) => value < 0)) {
    await recompute(context, environmentId, productId, deps);
    return;
  }
  const lastPublishedAt = after && !before ? deps.now : (row?.last_published_at ?? null);
  await store(context, environmentId, productId, counts, lastPublishedAt, deps);
}

/** Recounts one product's summary from its published reviews; true when it changed. */
export async function recompute(
  context: EventContext,
  environmentId: string,
  productId: string,
  deps: SummaryDeps,
): Promise<boolean> {
  const reviews = await db
    .select()
    .from(schema.productReview)
    .where(
      and(
        eq(schema.productReview.environment_id, environmentId),
        eq(schema.productReview.product_id, productId),
        eq(schema.productReview.status, 'published'),
        sql`${schema.productReview.deleted_at} is null`,
      ),
    );
  let counts = EMPTY;
  let last: Date | null = null;
  for (const review of reviews) {
    const state = stateOf(review);
    if (state) counts = add(counts, state, 1);
    if (review.published_at && (!last || review.published_at > last)) last = review.published_at;
  }
  const [row] = await db
    .select()
    .from(schema.productRatingSummary)
    .where(
      and(
        eq(schema.productRatingSummary.environment_id, environmentId),
        eq(schema.productRatingSummary.product_id, productId),
      ),
    )
    .for('update');
  const unchanged =
    row !== undefined &&
    (Object.keys(EMPTY) as (keyof Counts)[]).every((key) => row[key] === counts[key]);
  await db
    .update(schema.productRatingSummary)
    .set({ recomputed_at: deps.now })
    .where(
      and(
        eq(schema.productRatingSummary.environment_id, environmentId),
        eq(schema.productRatingSummary.product_id, productId),
      ),
    );
  if (unchanged || (row === undefined && counts.review_count === 0)) return false;
  await store(context, environmentId, productId, counts, last, deps);
  return true;
}
