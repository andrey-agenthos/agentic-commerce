// F14 §9.4 / §9.8 product reviews (slice F14.12): submission by signed-in shoppers (and guests
// when allowed), votes and reports on the Storefront; moderation, replies, reports, the rating
// summary and the review settings in Admin; the review events (§10).
// Handlers: apps/api/src/reviews/. Media uploads (`review.media_upload_create`) and review
// request tokens (`review.token_info`) come with F14.13 / F14.14.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

const Id = z.string().min(1).max(100);
const ChannelRef = z.string().min(1).max(100);
const Locale = z.string().min(2).max(35);

export const REVIEW_STATUS_VALUES = ['pending', 'published', 'rejected'] as const;
export const REVIEW_MODERATION_REASON_VALUES = [
  'profanity',
  'spam',
  'off_topic',
  'personal_info',
  'duplicate',
  'fake',
  'reported',
  'low_rating_review',
  'unverified',
  'external_moderation',
  'other',
] as const;
export const REVIEW_SOURCE_VALUES = [
  'storefront',
  'review_request',
  'admin',
  'import',
  'app',
] as const;
export const REVIEW_REPORT_REASON_VALUES = [
  'spam',
  'offensive',
  'off_topic',
  'fake',
  'personal_info',
  'other',
] as const;
export const REVIEW_SORT_VALUES = [
  'most_helpful',
  'newest',
  'highest',
  'lowest',
  'featured',
] as const;

/** Admin `review.list` sorts besides creation time (§9.4). */
export const REVIEW_ADMIN_SORT_VALUES = [
  'rating_desc',
  'rating_asc',
  'helpful',
  'reports',
] as const;

const Rating = z.number().int().min(1).max(5);

// GET queries arrive as text (registry: "GET queries are flat strings"): booleans as true/false,
// numbers as digits, lists as JSON array text, a comma list or one value.
const QueryBoolean = z.preprocess(
  (value) => (value === 'true' ? true : value === 'false' ? false : value),
  z.boolean(),
);
const QueryInt = (min: number, max: number) =>
  z.preprocess(
    (value) => (typeof value === 'string' && /^-?\d+$/.test(value) ? Number(value) : value),
    z.number().int().min(min).max(max),
  );
function QueryList<T extends z.ZodType>(item: T, max: number) {
  return z.preprocess((value) => {
    if (typeof value !== 'string') return value;
    const text = value.trim();
    if (text.startsWith('[')) {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return value;
      }
    }
    return text === '' ? [] : text.split(',').map((part) => part.trim());
  }, z.array(item).max(max));
}
const QueryRating = QueryInt(1, 5);

export const ReviewReplySchema = z.object({
  body: z.string(),
  author_display_name: z.string(),
  is_public: z.boolean(),
  published_at: z.iso.datetime().nullable(),
});

export const RatingHistogramSchema = z.object({
  '1': z.number().int(),
  '2': z.number().int(),
  '3': z.number().int(),
  '4': z.number().int(),
  '5': z.number().int(),
});

export const RatingSummarySchema = z.object({
  product_id: z.string(),
  review_count: z.number().int(),
  rating_average: z.string(),
  bayesian_average: z.string(),
  histogram: RatingHistogramSchema,
  verified_count: z.number().int(),
  with_media_count: z.number().int(),
  with_text_count: z.number().int(),
  last_published_at: z.iso.datetime().nullable(),
});
export type RatingSummary = z.infer<typeof RatingSummarySchema>;

/** The public review of §9.8. */
export const PublicReviewSchema = z.object({
  id: z.string(),
  product_id: z.string(),
  variant: z.object({ id: z.string() }).nullable(),
  rating: z.number().int(),
  title: z.string().nullable(),
  body: z.string().nullable(),
  locale: z.string(),
  author_name: z.string(),
  author_location: z.string().nullable(),
  is_verified_purchase: z.boolean(),
  is_incentivized: z.boolean(),
  is_featured: z.boolean(),
  media: z.array(
    z.object({ id: z.string(), kind: z.enum(['image', 'video']), alt_text: z.string().nullable() }),
  ),
  helpful_count: z.number().int(),
  not_helpful_count: z.number().int(),
  my_vote: z.enum(['helpful', 'not_helpful']).nullable(),
  reply: ReviewReplySchema.omit({ is_public: true }).nullable(),
  published_at: z.iso.datetime().nullable(),
  edited_at: z.iso.datetime().nullable(),
});
export type PublicReview = z.infer<typeof PublicReviewSchema>;

/** The author's own view after submitting or editing. */
export const OwnReviewSchema = PublicReviewSchema.extend({
  status: z.enum(REVIEW_STATUS_VALUES),
});
export type OwnReview = z.infer<typeof OwnReviewSchema>;

export const ReviewSchema = OwnReviewSchema.extend({
  /** What the dashboard shows of the product (F07); null when the product is gone. */
  product: z
    .object({
      id: z.string(),
      name: z.string(),
      slug: z.string(),
      /** Asset id of the product's thumbnail (F07 BR-F07-43). */
      thumbnail: z.string().nullable(),
    })
    .nullable(),
  variant: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  customer_id: z.string().nullable(),
  author_email: z.string().nullable(),
  order_line_id: z.string().nullable(),
  channel_id: z.string().nullable(),
  moderation_reason: z.enum(REVIEW_MODERATION_REASON_VALUES).nullable(),
  moderation_note: z.string().nullable(),
  auto_moderation: z.record(z.string(), z.unknown()),
  moderated_at: z.iso.datetime().nullable(),
  report_count: z.number().int(),
  source: z.enum(REVIEW_SOURCE_VALUES),
  reply: ReviewReplySchema.nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  version: z.number().int(),
});
export type Review = z.infer<typeof ReviewSchema>;

export const ReviewReportSchema = z.object({
  id: z.string(),
  review_id: z.string(),
  /** The reported review in short, for the reports list (§12.8); null when it was deleted. */
  review: z
    .object({
      rating: z.number().int(),
      title: z.string().nullable(),
      /** The first 160 characters of the body. */
      excerpt: z.string().nullable(),
      status: z.enum(REVIEW_STATUS_VALUES),
      product_name: z.string().nullable(),
    })
    .nullable(),
  reason: z.enum(REVIEW_REPORT_REASON_VALUES),
  comment: z.string().nullable(),
  status: z.enum(['open', 'dismissed', 'upheld']),
  customer_id: z.string().nullable(),
  resolved_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
});
export type ReviewReport = z.infer<typeof ReviewReportSchema>;

const PublishCondition = z.object({
  field: z.enum([
    'is_verified_purchase',
    'rating',
    'profanity_matched',
    'spam_score',
    'has_media',
    'body_length',
    'author_review_count_published',
    'is_guest',
    'locale',
    'source',
    'contains_url',
  ]),
  op: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in']),
  value: z.unknown(),
});
export const AutoPublishRulesSchema = z.object({
  publish_if: z.object({
    match: z.enum(['all', 'any']),
    conditions: z.array(PublishCondition).max(20),
  }),
  always_hold_if_author_flagged: z.boolean().optional(),
});

export const ReviewSettingsSchema = z.object({
  reviews_enabled: z.boolean(),
  allow_guest_reviews: z.boolean(),
  require_verified_purchase: z.boolean(),
  verified_requires_fulfillment: z.boolean(),
  verified_excludes_refunded: z.boolean(),
  min_body_length: z.number().int().min(0).max(1000),
  max_body_length: z.number().int().min(100).max(5000),
  require_title: z.boolean(),
  allow_media: z.boolean(),
  max_images: z.number().int().min(0).max(10),
  allow_video: z.boolean(),
  max_video_seconds: z.number().int().min(5).max(300),
  auto_publish_mode: z.enum(['never', 'always', 'rules']),
  auto_publish_rules: AutoPublishRulesSchema,
  profanity_filter_enabled: z.boolean(),
  profanity_custom_words: z.array(z.string().min(1).max(64)).max(1000),
  profanity_allow_words: z.array(z.string().min(1).max(64)).max(500),
  profanity_action: z.enum(['hold', 'reject', 'mask']),
  spam_filter_enabled: z.boolean(),
  spam_hold_threshold: z.number().min(0).max(1),
  spam_reject_threshold: z.number().min(0).max(1),
  external_moderation_enabled: z.boolean(),
  report_auto_hide_threshold: z.number().int().min(0).max(100),
  allow_author_edit: z.boolean(),
  edit_window_days: z.number().int().min(0).max(365),
  request_enabled: z.boolean(),
  request_delay_days: z.number().int().min(0).max(90),
  request_fallback_days_after_fulfilled: z.number().int().min(0).max(120),
  request_token_ttl_days: z.number().int().min(7).max(365),
  request_max_products: z.number().int().min(1).max(20),
  structured_data_enabled: z.boolean(),
  structured_data_min_reviews: z.number().int().min(1).max(100),
  structured_data_max_reviews: z.number().int().min(0).max(20),
  display_name_format: z.enum(['first_name_last_initial', 'first_name', 'full_name', 'anonymous']),
  bayesian_prior_weight: z.number().int().min(0).max(1000),
  updated_at: z.iso.datetime().nullable(),
  version: z.number().int(),
});
export type ReviewSettings = z.infer<typeof ReviewSettingsSchema>;

// ---------------------------------------------------------------------------------------------
// Storefront (§9.8)

export const reviewListForProduct = registry.define({
  name: 'review.list_for_product',
  surface: 'storefront',
  kind: 'read_action',
  title: 'List the reviews of a product',
  summary:
    'Published reviews of a product with its rating summary (count, average, histogram). Filter by rating, verified purchases, media or the request locale; sort by most helpful (default), newest, highest, lowest or featured.',
  input: z.object({
    product_id: Id.optional(),
    slug: z.string().min(1).max(255).optional(),
    channel: ChannelRef.optional(),
    locale: Locale.optional(),
    only_locale: QueryBoolean.optional(),
    rating: QueryList(QueryRating, 5).optional(),
    verified_only: QueryBoolean.optional(),
    with_media_only: QueryBoolean.optional(),
    sort: z.enum(REVIEW_SORT_VALUES).optional(),
    first: QueryInt(1, 50).optional(),
    after: z.string().max(500).optional(),
  }),
  output: z.object({
    items: z.array(PublicReviewSchema),
    summary: RatingSummarySchema,
    page_info: z.object({ has_next_page: z.boolean(), end_cursor: z.string().nullable() }),
  }),
  permissions: [],
  http: { method: 'GET', path: '/reviews' },
});

export const reviewGetSummary = registry.define({
  name: 'review.get_summary',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get rating summaries',
  summary: 'The rating summary of up to 100 products (published reviews only).',
  input: z.object({ product_ids: QueryList(Id, 100) }),
  output: z.object({ items: z.array(RatingSummarySchema) }),
  permissions: [],
  http: { method: 'GET', path: '/reviews/summary' },
});

export const reviewSubmit = registry.define({
  name: 'review.submit',
  surface: 'storefront',
  kind: 'action',
  title: 'Submit a review',
  summary:
    'Reviews a product as the signed-in shopper (X-Customer-Token), or as a guest with `author_email` when guest reviews are on. One review per product per author. Verified purchase is computed by the platform from orders. Answers the review and `message_key` `published` or `pending_moderation`.',
  input: z.object({
    product_id: Id,
    variant_id: Id.nullable().optional(),
    rating: Rating,
    title: z.string().max(150).nullable().optional(),
    body: z.string().max(5000).nullable().optional(),
    locale: Locale.optional(),
    author_name: z.string().min(1).max(100).optional(),
    author_email: z.email().max(320).optional(),
    author_location: z.string().max(100).nullable().optional(),
    order_line_id: Id.optional(),
    channel: ChannelRef.optional(),
    /** F14.14: the token of a review request; the review is a verified purchase of its order line. */
    review_token: z.string().min(20).max(200).optional(),
  }),
  output: z.object({
    review: OwnReviewSchema,
    status: z.enum(REVIEW_STATUS_VALUES),
    message_key: z.enum(['published', 'pending_moderation']),
  }),
  permissions: [],
  http: { method: 'POST', path: '/reviews' },
});

export const reviewTokenInfo = registry.define({
  name: 'review.token_info',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Read a review request token',
  summary:
    'The products a review request invites the shopper to review (§8.15), whether each is already reviewed, and when the token expires. An unknown or expired token is INVALID_TOKEN.',
  input: z.object({ review_token: z.string().min(20).max(200) }),
  output: z.object({
    valid: z.literal(true),
    products: z.array(
      z.object({
        product: z.object({ id: z.string(), name: z.string(), slug: z.string() }),
        order_line_id: z.string(),
        already_reviewed: z.boolean(),
      }),
    ),
    author_name_default: z.string().nullable(),
    expires_at: z.iso.datetime(),
  }),
  permissions: [],
  http: { method: 'POST', path: '/review/token-info' },
});

export const storefrontReviewUpdate = registry.define({
  name: 'storefront_review.update',
  surface: 'storefront',
  kind: 'action',
  title: 'Edit my review',
  summary:
    "Changes the rating, title or body of the shopper's own review within `edit_window_days`; the review is moderated again.",
  input: z.object({
    id: Id,
    rating: Rating.optional(),
    title: z.string().max(150).nullable().optional(),
    body: z.string().max(5000).nullable().optional(),
  }),
  output: z.object({
    review: OwnReviewSchema,
    status: z.enum(REVIEW_STATUS_VALUES),
    message_key: z.enum(['published', 'pending_moderation']),
  }),
  permissions: [],
  http: { method: 'PATCH', path: '/reviews/{id}' },
});

export const storefrontReviewDelete = registry.define({
  name: 'storefront_review.delete',
  surface: 'storefront',
  kind: 'action',
  title: 'Delete my review',
  summary: "Deletes the shopper's own review.",
  input: z.object({ id: Id }),
  output: z.object({ deleted: z.boolean() }),
  permissions: [],
  http: { method: 'DELETE', path: '/reviews/{id}' },
});

export const reviewVote = registry.define({
  name: 'review.vote',
  surface: 'storefront',
  kind: 'action',
  title: 'Vote on a review',
  summary:
    'Marks a published review helpful or not helpful, or clears the vote (`none`). One vote per shopper (signed in, or the visitor) per review; authors cannot vote on their own review.',
  input: z.object({ review_id: Id, value: z.enum(['helpful', 'not_helpful', 'none']) }),
  output: z.object({
    helpful_count: z.number().int(),
    not_helpful_count: z.number().int(),
    my_vote: z.enum(['helpful', 'not_helpful']).nullable(),
  }),
  permissions: [],
  http: { method: 'POST', path: '/reviews/{review_id}/vote' },
});

export const reviewReport = registry.define({
  name: 'review.report',
  surface: 'storefront',
  kind: 'action',
  title: 'Report a review',
  summary:
    'Reports a published review (spam, offensive, off topic, fake, personal information, other). Once per shopper per review; enough open reports send the review back to moderation.',
  input: z.object({
    review_id: Id,
    reason: z.enum(REVIEW_REPORT_REASON_VALUES),
    comment: z.string().max(500).nullable().optional(),
  }),
  output: z.object({ accepted: z.literal(true) }),
  permissions: [],
  http: { method: 'POST', path: '/reviews/{review_id}/report' },
});

// ---------------------------------------------------------------------------------------------
// Admin (§9.4)

export const reviewList = registry.define({
  name: 'review.list',
  surface: 'admin',
  kind: 'list',
  title: 'List reviews',
  summary:
    'Reviews in any status, filtered by status, product, category (with its subcategories), customer, rating, verification, reply, open reports, locale, channel, moderation reason, source and creation date. `order` is `newest` (default) or `oldest` (the moderation queue); `sort` `rating_desc`, `rating_asc`, `helpful` or `reports` sorts by that instead, newest first among equals.',
  input: listInput({
    status: QueryList(z.enum(REVIEW_STATUS_VALUES), 3).optional(),
    product_ids: QueryList(Id, 100).optional(),
    category_ids: QueryList(Id, 20).optional(),
    customer_id: Id.optional(),
    rating: QueryList(QueryRating, 5).optional(),
    verified: QueryBoolean.optional(),
    has_media: QueryBoolean.optional(),
    has_reply: QueryBoolean.optional(),
    reported: QueryBoolean.optional(),
    locale: QueryList(Locale, 20).optional(),
    channel_ids: QueryList(Id, 20).optional(),
    moderation_reason: QueryList(z.enum(REVIEW_MODERATION_REASON_VALUES), 11).optional(),
    source: QueryList(z.enum(REVIEW_SOURCE_VALUES), 5).optional(),
    created_from: z.iso.datetime().optional(),
    created_to: z.iso.datetime().optional(),
    order: z.enum(['newest', 'oldest']).optional(),
    sort: z.enum(REVIEW_ADMIN_SORT_VALUES).optional(),
  }),
  output: listOutput(ReviewSchema),
  permissions: ['reviews:read'],
});

export const reviewGet = registry.define({
  name: 'review.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a review',
  summary: 'A review with its moderation signals, reply and reports.',
  input: z.object({ id: Id }),
  output: ReviewSchema.extend({
    reports: z.array(ReviewReportSchema),
    /** The order of a verified purchase (F18), for the dashboard's link. */
    order: z.object({ id: z.string(), number: z.string() }).nullable(),
    /** The author's reviews in the environment (customer, or e-mail for a guest). */
    author_stats: z.object({ reviews: z.number().int(), published: z.number().int() }),
  }),
  permissions: ['reviews:read'],
});

export const reviewCreate = registry.define({
  name: 'review.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a review',
  summary:
    'Adds a review as staff or from an import: for a customer, or with an author name and email. Published unless another status is given. Verified only with a valid `order_line_id` of the author, or `import_mode` `historical`.',
  input: z.object({
    product_id: Id,
    variant_id: Id.nullable().optional(),
    customer_id: Id.optional(),
    author_name: z.string().min(1).max(100).optional(),
    author_email: z.email().max(320).optional(),
    author_location: z.string().max(100).nullable().optional(),
    rating: Rating,
    title: z.string().max(150).nullable().optional(),
    body: z.string().max(5000).nullable().optional(),
    locale: Locale,
    order_line_id: Id.optional(),
    status: z.enum(REVIEW_STATUS_VALUES).optional(),
    source: z.enum(['admin', 'import']).optional(),
    import_mode: z.enum(['historical']).optional(),
    is_verified_purchase: z.boolean().optional(),
    published_at: z.iso.datetime().optional(),
  }),
  output: ReviewSchema,
  permissions: ['reviews:write'],
});

export const reviewUpdate = registry.define({
  name: 'review.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a review',
  summary:
    'Changes the text, rating, locale or author name of a review, or features it or marks it as incentivized.',
  input: z.object({
    id: Id,
    title: z.string().max(150).nullable().optional(),
    body: z.string().max(5000).nullable().optional(),
    rating: Rating.optional(),
    locale: Locale.optional(),
    author_name: z.string().min(1).max(100).optional(),
    is_featured: z.boolean().optional(),
    is_incentivized: z.boolean().optional(),
    expected_version: z.number().int().optional(),
  }),
  output: ReviewSchema,
  permissions: ['reviews:write'],
  supportsExpectedVersion: true,
});

const ModerateAction = z.enum(['approve', 'reject', 'unpublish', 'reopen']);

export const reviewModerate = registry.define({
  name: 'review.moderate',
  surface: 'admin',
  kind: 'action',
  title: 'Moderate a review',
  summary:
    'Approves (publishes), rejects, unpublishes (back to pending) or reopens (rejected to pending) a review, with a reason and a staff note.',
  input: z.object({
    id: Id,
    action: ModerateAction,
    reason: z.enum(REVIEW_MODERATION_REASON_VALUES).optional(),
    note: z.string().max(1000).nullable().optional(),
    notify_author: z.boolean().optional(),
  }),
  output: ReviewSchema,
  permissions: ['reviews:moderate'],
});

export const reviewBulkModerate = registry.define({
  name: 'review.bulk_moderate',
  surface: 'admin',
  kind: 'action',
  title: 'Moderate reviews in bulk',
  summary:
    'Applies one moderation action to up to 100 reviews, with the same reason, staff note and author notification for each; answers how many changed and the errors.',
  input: z.object({
    ids: z.array(Id).min(1).max(100),
    action: ModerateAction,
    reason: z.enum(REVIEW_MODERATION_REASON_VALUES).optional(),
    note: z.string().max(1000).nullable().optional(),
    notify_author: z.boolean().optional(),
  }),
  output: z.object({
    updated: z.number().int(),
    errors: z.array(z.object({ id: z.string(), code: z.string() })),
  }),
  permissions: ['reviews:moderate'],
});

export const reviewReplyUpsert = registry.define({
  name: 'review.reply_upsert',
  surface: 'admin',
  kind: 'action',
  title: 'Reply to a review',
  summary:
    'Writes or changes the merchant reply of a review (one per review). A public reply is shown on the storefront; editing keeps its first publication time.',
  input: z.object({
    review_id: Id,
    body: z.string().min(1).max(3000),
    author_display_name: z.string().min(1).max(100).optional(),
    is_public: z.boolean().optional(),
    notify_customer: z.boolean().optional(),
  }),
  output: ReviewReplySchema.extend({ review_id: z.string() }),
  permissions: ['reviews:write'],
});

export const reviewReplyDelete = registry.define({
  name: 'review.reply_delete',
  surface: 'admin',
  kind: 'action',
  title: 'Delete a review reply',
  summary: 'Removes the merchant reply of a review.',
  input: z.object({ review_id: Id }),
  output: z.object({ deleted: z.boolean() }),
  permissions: ['reviews:write'],
});

export const reviewDelete = registry.define({
  name: 'review.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a review',
  summary: 'Deletes a review (soft); a published one leaves the rating summary.',
  input: z.object({ id: Id }),
  output: z.object({ deleted: z.boolean() }),
  permissions: ['reviews:delete'],
  destructive: true,
});

export const reviewReportsList = registry.define({
  name: 'review.reports_list',
  surface: 'admin',
  kind: 'list',
  title: 'List review reports',
  summary:
    'Reports on reviews, filtered by status, reason or review, each with the review in short.',
  input: listInput({
    status: z.enum(['open', 'dismissed', 'upheld']).optional(),
    reason: QueryList(z.enum(REVIEW_REPORT_REASON_VALUES), 6).optional(),
    review_id: Id.optional(),
  }),
  output: listOutput(ReviewReportSchema),
  permissions: ['reviews:read'],
  http: { method: 'GET', path: '/review-report' },
});

export const reviewReportResolve = registry.define({
  name: 'review.report_resolve',
  surface: 'admin',
  kind: 'action',
  title: 'Resolve review reports',
  summary:
    'Dismisses reports (a review hidden by reports returns to published when none stay open) or upholds them (the review is rejected).',
  input: z.object({
    report_ids: z.array(Id).min(1).max(100),
    action: z.enum(['dismiss', 'uphold']),
  }),
  output: z.object({ items: z.array(ReviewReportSchema) }),
  permissions: ['reviews:moderate'],
});

export const productRatingSummaryGet = registry.define({
  name: 'product_rating_summary.get',
  surface: 'admin',
  kind: 'read_action',
  title: 'Get rating summaries',
  summary: 'The rating summary of up to 100 products.',
  input: z.object({ product_ids: QueryList(Id, 100) }),
  output: z.object({ items: z.array(RatingSummarySchema) }),
  permissions: ['products:read'],
  http: { method: 'GET', path: '/product-rating-summary' },
});

export const productRatingSummaryRecompute = registry.define({
  name: 'product_rating_summary.recompute',
  surface: 'admin',
  kind: 'action',
  title: 'Recompute rating summaries',
  summary:
    'Recounts the rating summary of one product, or of every product (`all`), from the published reviews.',
  input: z.object({ product_id: Id.optional(), all: z.boolean().optional() }),
  output: z.object({ recomputed: z.number().int() }),
  permissions: ['reviews:write'],
});

export const reviewSettingsGet = registry.define({
  name: 'review_settings.get',
  surface: 'admin',
  kind: 'read_action',
  title: 'Get review settings',
  summary: 'The review settings of the environment (defaults until first changed).',
  input: z.object({}),
  output: ReviewSettingsSchema,
  permissions: ['reviews:read'],
  http: { method: 'GET', path: '/review-settings' },
});

export const reviewSettingsUpdate = registry.define({
  name: 'review_settings.update',
  surface: 'admin',
  kind: 'action',
  title: 'Update review settings',
  summary:
    'Changes review settings: submission rules, moderation, reports, requests, structured data.',
  input: ReviewSettingsSchema.omit({ updated_at: true, version: true })
    .partial()
    .extend({ expected_version: z.number().int().optional() }),
  output: ReviewSettingsSchema,
  permissions: ['reviews:configure'],
  http: { method: 'PATCH', path: '/review-settings' },
  supportsExpectedVersion: true,
});

/** The settings the auto-publish decision reads; the dry-run takes them as proposed values. */
const MODERATION_FIELDS = {
  auto_publish_mode: true,
  auto_publish_rules: true,
  profanity_filter_enabled: true,
  profanity_custom_words: true,
  profanity_allow_words: true,
  profanity_action: true,
  spam_filter_enabled: true,
  spam_hold_threshold: true,
  spam_reject_threshold: true,
} as const;

export const reviewSettingsPreviewAutoPublish = registry.define({
  name: 'review_settings.preview_auto_publish',
  surface: 'admin',
  kind: 'read_action',
  title: 'Preview auto-publish settings',
  summary:
    'Dry-run of the moderation settings over the reviews of the last `days` (default 30, newest 5 000): how many would be published, held or rejected. Settings left out are the current ones. The text is matched again against the proposed word lists; the spam score, the flagged-author signal and the published count of the author are the stored or current ones. Nothing changes.',
  input: ReviewSettingsSchema.pick(MODERATION_FIELDS)
    .partial()
    .extend({ days: z.number().int().min(1).max(90).optional() }),
  output: z.object({
    days: z.number().int(),
    total: z.number().int(),
    published: z.number().int(),
    pending: z.number().int(),
    rejected: z.number().int(),
    /** Whether more reviews than the 5 000 counted were written in the window. */
    truncated: z.boolean(),
    /** Reviews whose decision differs from the one they got on submit. */
    changed: z.number().int(),
  }),
  permissions: ['reviews:read'],
  http: { method: 'POST', path: '/review-settings/preview-auto-publish' },
});

// ---------------------------------------------------------------------------------------------
// Events (§10)

const ReviewRef = z.object({ id: z.string(), product_id: z.string() });
const REF = { id: 'rev_0000000000000000000000', product_id: 'prd_0000000000000000000000' };
/** Review events carry the review as the author sees it, plus who wrote it and where from. */
const ReviewEventData = OwnReviewSchema.extend({
  customer_id: z.string().nullable(),
  source: z.enum(REVIEW_SOURCE_VALUES),
});
const REVIEW_SAMPLE: z.input<typeof ReviewEventData> = {
  ...REF,
  variant: null,
  rating: 5,
  title: 'Odlično',
  body: 'Brza dostava, kvalitetan proizvod.',
  locale: 'bs',
  author_name: 'Amra K.',
  author_location: null,
  is_verified_purchase: true,
  is_incentivized: false,
  is_featured: false,
  media: [],
  helpful_count: 0,
  not_helpful_count: 0,
  my_vote: null,
  reply: null,
  published_at: '2026-12-01T10:00:00.000Z',
  edited_at: null,
  status: 'published',
  customer_id: 'cus_0000000000000000000000',
  source: 'storefront',
};

function reviewEvent<T extends z.ZodObject>(
  type: string,
  description: string,
  data: T,
  sample: z.input<T>,
  subjectType = 'product_review',
) {
  return eventRegistry.define({
    type,
    emitterModule: 'F14',
    subjectType,
    description,
    data,
    sample,
    requiredPermission: 'reviews:read',
  });
}

export const reviewSubmitted = reviewEvent(
  'review.submitted',
  'A review was submitted on the storefront or created by staff, with the moderation decision.',
  ReviewEventData.extend({
    auto_moderation: z.record(z.string(), z.unknown()),
  }),
  { ...REVIEW_SAMPLE, auto_moderation: { decision: 'published' } },
);
export const reviewPublished = reviewEvent(
  'review.published',
  'A review became published. `incentive_eligible` is true on the first publication of a customer review submitted on the storefront.',
  ReviewEventData.extend({ is_first_publish: z.boolean(), incentive_eligible: z.boolean() }),
  { ...REVIEW_SAMPLE, is_first_publish: true, incentive_eligible: true },
);
export const reviewUnpublished = reviewEvent(
  'review.unpublished',
  'A published review went back to moderation (author edit, reports, staff).',
  ReviewRef.extend({ reason: z.string() }),
  { ...REF, reason: 'reported' },
);
export const reviewRejected = reviewEvent(
  'review.rejected',
  'A review was rejected.',
  ReviewRef.extend({ reason: z.string().nullable(), notify_author: z.boolean() }),
  { ...REF, reason: 'spam', notify_author: false },
);
export const reviewUpdated = reviewEvent(
  'review.updated',
  'A review was edited, featured or its reply removed; `changes` lists the fields.',
  ReviewEventData,
  REVIEW_SAMPLE,
);
export const reviewDeleted = reviewEvent('review.deleted', 'A review was deleted.', ReviewRef, REF);
export const reviewReplied = reviewEvent(
  'review.replied',
  'The merchant replied to a review (public reply).',
  z.object({
    review_id: z.string(),
    product_id: z.string(),
    customer_id: z.string().nullable(),
    reply: z.string(),
    notify_customer: z.boolean(),
  }),
  {
    review_id: REF.id,
    product_id: REF.product_id,
    customer_id: null,
    reply: 'Hvala!',
    notify_customer: false,
  },
);
export const reviewVoted = reviewEvent(
  'review.voted',
  'A shopper voted on a review.',
  z.object({
    review_id: z.string(),
    helpful_count: z.number().int(),
    not_helpful_count: z.number().int(),
  }),
  { review_id: REF.id, helpful_count: 3, not_helpful_count: 0 },
);
export const reviewReported = reviewEvent(
  'review.reported',
  'A shopper reported a review.',
  z.object({
    review_id: z.string(),
    reason: z.enum(REVIEW_REPORT_REASON_VALUES),
    open_report_count: z.number().int(),
  }),
  { review_id: REF.id, reason: 'spam', open_report_count: 1 },
);
export const productRatingSummaryUpdated = reviewEvent(
  'product.rating_summary_updated',
  'The rating summary of a product changed.',
  z.object({
    product_id: z.string(),
    review_count: z.number().int(),
    rating_average: z.string(),
    bayesian_average: z.string(),
    histogram: RatingHistogramSchema,
  }),
  {
    product_id: REF.product_id,
    review_count: 2,
    rating_average: '4.50',
    bayesian_average: '4.083',
    histogram: { '1': 0, '2': 0, '3': 0, '4': 1, '5': 1 },
  },
  'product',
);
export const reviewSettingsUpdated = reviewEvent(
  'review_settings.updated',
  'The review settings of the environment changed.',
  z.object({ changed_fields: z.array(z.string()) }),
  { changed_fields: ['auto_publish_mode'] },
  'review_settings',
);

export const reviewRequestDue = reviewEvent(
  'review.request_due',
  'A review request is due for a fulfillment (§8.15): F19 journeys turn it into a message with one review link per product.',
  z.object({
    order_id: z.string(),
    order_number: z.string().nullable(),
    fulfillment_id: z.string(),
    customer_id: z.string().nullable(),
    email: z.string().nullable(),
    locale: z.string(),
    channel_id: z.string(),
    products: z.array(
      z.object({
        product_id: z.string(),
        variant_id: z.string().nullable(),
        order_line_id: z.string(),
        name: z.string(),
        review_url: z.string().nullable(),
      }),
    ),
    review_token: z.string(),
    expires_at: z.iso.datetime(),
  }),
  {
    order_id: 'ord_0000000000000000000000',
    order_number: '1042',
    fulfillment_id: 'ful_0000000000000000000000',
    customer_id: 'cus_0000000000000000000000',
    email: 'kupac@example.ba',
    locale: 'bs',
    channel_id: 'chn_0000000000000000000000',
    products: [
      {
        product_id: 'prd_0000000000000000000000',
        variant_id: 'var_0000000000000000000000',
        order_line_id: 'orl_0000000000000000000000',
        name: 'Bench',
        review_url: 'https://shop.example.ba/p/bench?review_token=abc',
      },
    ],
    review_token: 'abc',
    expires_at: '2027-02-01T10:00:00.000Z',
  },
  'order',
);
