import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  inet,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { environmentId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { newId } from '../id.js';
import { channel } from './channels.js';
import { customer } from './customers.js';
import { citext } from './identity.js';
import { asset } from './media.js';
import { orderLine } from './orders.js';
import { product, productVariant } from './products.js';
import { environment } from './tenancy.js';

// F14 §5.14–5.18, §5.20–5.21 product reviews (slice F14.12): reviews with media, the merchant
// reply, votes, reports, the per-product rating summary and the environment's review settings.

export const REVIEW_STATUSES = ['pending', 'published', 'rejected'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];
export const REVIEW_MODERATION_REASONS = [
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
export type ReviewModerationReason = (typeof REVIEW_MODERATION_REASONS)[number];
export const REVIEW_SOURCES = ['storefront', 'review_request', 'admin', 'import', 'app'] as const;
export type ReviewSource = (typeof REVIEW_SOURCES)[number];
export const REVIEW_REPORT_REASONS = [
  'spam',
  'offensive',
  'off_topic',
  'fake',
  'personal_info',
  'other',
] as const;
export type ReviewReportReason = (typeof REVIEW_REPORT_REASONS)[number];
export const REVIEW_REPORT_STATUSES = ['open', 'dismissed', 'upheld'] as const;
export const REVIEW_AUTO_PUBLISH_MODES = ['never', 'always', 'rules'] as const;
export const REVIEW_PROFANITY_ACTIONS = ['hold', 'reject', 'mask'] as const;
export const REVIEW_DISPLAY_NAME_FORMATS = [
  'first_name_last_initial',
  'first_name',
  'full_name',
  'anonymous',
] as const;

/** §8.13 default `auto_publish_rules`. */
export const DEFAULT_AUTO_PUBLISH_RULES = {
  publish_if: {
    match: 'all',
    conditions: [
      { field: 'is_verified_purchase', op: 'eq', value: true },
      { field: 'rating', op: 'gte', value: 4 },
      { field: 'profanity_matched', op: 'eq', value: false },
      { field: 'spam_score', op: 'lt', value: 0.5 },
      { field: 'has_media', op: 'eq', value: false },
    ],
  },
  always_hold_if_author_flagged: true,
};

const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(','));

export const productReview = pgTable(
  'product_review',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id').notNull(),
    variant_id: uuid('variant_id'),
    customer_id: uuid('customer_id'),
    author_email: citext('author_email'),
    author_name: text('author_name').notNull(),
    author_location: text('author_location'),
    order_line_id: uuid('order_line_id'),
    is_verified_purchase: boolean('is_verified_purchase').notNull().default(false),
    rating: smallint('rating').notNull(),
    title: text('title'),
    body: text('body'),
    locale: text('locale').notNull(),
    channel_id: uuid('channel_id'),
    status: text('status').$type<ReviewStatus>().notNull().default('pending'),
    moderation_reason: text('moderation_reason').$type<ReviewModerationReason>(),
    moderation_note: text('moderation_note'),
    auto_moderation: jsonb('auto_moderation')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    moderated_by_type: text('moderated_by_type'),
    moderated_by_id: uuid('moderated_by_id'),
    moderated_at: timestamptz('moderated_at'),
    published_at: timestamptz('published_at'),
    is_featured: boolean('is_featured').notNull().default(false),
    is_incentivized: boolean('is_incentivized').notNull().default(false),
    helpful_count: integer('helpful_count').notNull().default(0),
    not_helpful_count: integer('not_helpful_count').notNull().default(0),
    report_count: integer('report_count').notNull().default(0),
    media_count: smallint('media_count').notNull().default(0),
    content_hash: text('content_hash').notNull(),
    source: text('source').$type<ReviewSource>().notNull().default('storefront'),
    submitted_ip: inet('submitted_ip'),
    submitted_user_agent: text('submitted_user_agent'),
    edited_at: timestamptz('edited_at'),
    author_erased: boolean('author_erased').notNull().default(false),
    deleted_at: timestamptz('deleted_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    foreignKey({
      name: 'product_review_product_fk',
      columns: [t.product_id],
      foreignColumns: [product.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'product_review_variant_fk',
      columns: [t.variant_id],
      foreignColumns: [productVariant.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'product_review_customer_fk',
      columns: [t.customer_id],
      foreignColumns: [customer.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'product_review_order_line_fk',
      columns: [t.order_line_id],
      foreignColumns: [orderLine.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'product_review_channel_fk',
      columns: [t.channel_id],
      foreignColumns: [channel.id],
    }).onDelete('set null'),
    uniqueIndex('ux_review_customer_product')
      .on(t.environment_id, t.product_id, t.customer_id)
      .where(sql`${t.deleted_at} IS NULL AND ${t.customer_id} IS NOT NULL`),
    uniqueIndex('ux_review_email_product')
      .on(t.environment_id, t.product_id, t.author_email)
      .where(
        sql`${t.deleted_at} IS NULL AND ${t.customer_id} IS NULL AND ${t.author_email} IS NOT NULL`,
      ),
    index('ix_review_product_status').on(
      t.environment_id,
      t.product_id,
      t.status,
      t.published_at.desc(),
    ),
    index('ix_review_queue')
      .on(t.environment_id, t.status, t.created_at)
      .where(sql`${t.status} = 'pending'`),
    index('ix_review_customer').on(t.environment_id, t.customer_id),
    index('ix_review_content_hash').on(t.environment_id, t.content_hash),
    check('product_review_rating_range', sql`${t.rating} BETWEEN 1 AND 5`),
    check(
      'product_review_author_name_length',
      sql`char_length(${t.author_name}) BETWEEN 1 AND 100`,
    ),
    check(
      'product_review_author_location_length',
      sql`${t.author_location} IS NULL OR char_length(${t.author_location}) <= 100`,
    ),
    check('product_review_title_length', sql`${t.title} IS NULL OR char_length(${t.title}) <= 150`),
    check('product_review_body_length', sql`${t.body} IS NULL OR char_length(${t.body}) <= 5000`),
    check('product_review_status_valid', sql`${t.status} IN (${list(REVIEW_STATUSES)})`),
    check(
      'product_review_reason_valid',
      sql`${t.moderation_reason} IS NULL OR ${t.moderation_reason} IN (${list(REVIEW_MODERATION_REASONS)})`,
    ),
    check('product_review_source_valid', sql`${t.source} IN (${list(REVIEW_SOURCES)})`),
    check(
      'product_review_counts_valid',
      sql`${t.helpful_count} >= 0 AND ${t.not_helpful_count} >= 0 AND ${t.report_count} >= 0 AND ${t.media_count} BETWEEN 0 AND 7`,
    ),
    check(
      'product_review_user_agent_length',
      sql`${t.submitted_user_agent} IS NULL OR char_length(${t.submitted_user_agent}) <= 512`,
    ),
    check(
      'product_review_note_length',
      sql`${t.moderation_note} IS NULL OR char_length(${t.moderation_note}) <= 1000`,
    ),
  ],
);
export type ProductReviewRow = typeof productReview.$inferSelect;

export const reviewMedia = pgTable(
  'review_media',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    review_id: uuid('review_id').notNull(),
    asset_id: uuid('asset_id').notNull(),
    kind: text('kind').$type<'image' | 'video'>().notNull(),
    status: text('status')
      .$type<'pending' | 'approved' | 'rejected'>()
      .notNull()
      .default('pending'),
    alt_text: text('alt_text'),
    sort: smallint('sort').notNull().default(0),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    foreignKey({
      name: 'review_media_review_fk',
      columns: [t.review_id],
      foreignColumns: [productReview.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'review_media_asset_fk',
      columns: [t.asset_id],
      foreignColumns: [asset.id],
    }).onDelete('restrict'),
    index('ix_review_media').on(t.environment_id, t.review_id, t.sort),
    check('review_media_kind_valid', sql`${t.kind} IN ('image','video')`),
    check('review_media_status_valid', sql`${t.status} IN ('pending','approved','rejected')`),
    check(
      'review_media_alt_length',
      sql`${t.alt_text} IS NULL OR char_length(${t.alt_text}) <= 250`,
    ),
  ],
);

export const reviewReply = pgTable(
  'review_reply',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    review_id: uuid('review_id').notNull(),
    body: text('body').notNull(),
    author_display_name: text('author_display_name').notNull(),
    is_public: boolean('is_public').notNull().default(true),
    published_at: timestamptz('published_at'),
    customer_notified_at: timestamptz('customer_notified_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    foreignKey({
      name: 'review_reply_review_fk',
      columns: [t.review_id],
      foreignColumns: [productReview.id],
    }).onDelete('cascade'),
    uniqueIndex('ux_review_reply').on(t.review_id),
    check('review_reply_body_length', sql`char_length(${t.body}) BETWEEN 1 AND 3000`),
    check(
      'review_reply_author_length',
      sql`char_length(${t.author_display_name}) BETWEEN 1 AND 100`,
    ),
  ],
);
export type ReviewReplyRow = typeof reviewReply.$inferSelect;

export const reviewVote = pgTable(
  'review_vote',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    review_id: uuid('review_id').notNull(),
    voter_key: text('voter_key').notNull(),
    customer_id: uuid('customer_id'),
    value: text('value').$type<'helpful' | 'not_helpful'>().notNull(),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    foreignKey({
      name: 'review_vote_review_fk',
      columns: [t.review_id],
      foreignColumns: [productReview.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'review_vote_customer_fk',
      columns: [t.customer_id],
      foreignColumns: [customer.id],
    }).onDelete('set null'),
    uniqueIndex('ux_review_vote').on(t.environment_id, t.review_id, t.voter_key),
    check('review_vote_value_valid', sql`${t.value} IN ('helpful','not_helpful')`),
  ],
);

export const reviewReport = pgTable(
  'review_report',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    review_id: uuid('review_id').notNull(),
    reporter_key: text('reporter_key').notNull(),
    customer_id: uuid('customer_id'),
    reason: text('reason').$type<ReviewReportReason>().notNull(),
    comment: text('comment'),
    status: text('status')
      .$type<(typeof REVIEW_REPORT_STATUSES)[number]>()
      .notNull()
      .default('open'),
    resolved_by_type: text('resolved_by_type'),
    resolved_by_id: uuid('resolved_by_id'),
    resolved_at: timestamptz('resolved_at'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    foreignKey({
      name: 'review_report_review_fk',
      columns: [t.review_id],
      foreignColumns: [productReview.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'review_report_customer_fk',
      columns: [t.customer_id],
      foreignColumns: [customer.id],
    }).onDelete('set null'),
    uniqueIndex('ux_review_report').on(t.environment_id, t.review_id, t.reporter_key),
    index('ix_review_report_open').on(t.environment_id, t.status, t.created_at),
    check('review_report_reason_valid', sql`${t.reason} IN (${list(REVIEW_REPORT_REASONS)})`),
    check('review_report_status_valid', sql`${t.status} IN (${list(REVIEW_REPORT_STATUSES)})`),
    check(
      'review_report_comment_length',
      sql`${t.comment} IS NULL OR char_length(${t.comment}) <= 500`,
    ),
  ],
);
export type ReviewReportRow = typeof reviewReport.$inferSelect;

export const productRatingSummary = pgTable(
  'product_rating_summary',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id').notNull(),
    review_count: integer('review_count').notNull().default(0),
    rating_sum: integer('rating_sum').notNull().default(0),
    rating_average: numeric('rating_average', { precision: 3, scale: 2 }).notNull().default('0'),
    bayesian_average: numeric('bayesian_average', { precision: 4, scale: 3 })
      .notNull()
      .default('0'),
    count_1: integer('count_1').notNull().default(0),
    count_2: integer('count_2').notNull().default(0),
    count_3: integer('count_3').notNull().default(0),
    count_4: integer('count_4').notNull().default(0),
    count_5: integer('count_5').notNull().default(0),
    verified_count: integer('verified_count').notNull().default(0),
    with_media_count: integer('with_media_count').notNull().default(0),
    with_text_count: integer('with_text_count').notNull().default(0),
    last_published_at: timestamptz('last_published_at'),
    recomputed_at: timestamptz('recomputed_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ name: 'product_rating_summary_pk', columns: [t.environment_id, t.product_id] }),
    foreignKey({
      name: 'product_rating_summary_product_fk',
      columns: [t.product_id],
      foreignColumns: [product.id],
    }).onDelete('cascade'),
    index('ix_rating_summary_bayesian').on(t.environment_id, t.bayesian_average.desc()),
    check(
      'product_rating_summary_counts_valid',
      sql`${t.review_count} >= 0 AND ${t.rating_sum} >= 0 AND ${t.count_1} >= 0 AND ${t.count_2} >= 0 AND ${t.count_3} >= 0 AND ${t.count_4} >= 0 AND ${t.count_5} >= 0`,
    ),
  ],
);
export type ProductRatingSummaryRow = typeof productRatingSummary.$inferSelect;

export const reviewSettings = pgTable(
  'review_settings',
  {
    environment_id: environmentId()
      .primaryKey()
      .references(() => environment.id, { onDelete: 'cascade' }),
    reviews_enabled: boolean('reviews_enabled').notNull().default(true),
    allow_guest_reviews: boolean('allow_guest_reviews').notNull().default(false),
    require_verified_purchase: boolean('require_verified_purchase').notNull().default(false),
    verified_requires_fulfillment: boolean('verified_requires_fulfillment').notNull().default(true),
    verified_excludes_refunded: boolean('verified_excludes_refunded').notNull().default(true),
    min_body_length: smallint('min_body_length').notNull().default(0),
    max_body_length: smallint('max_body_length').notNull().default(5000),
    require_title: boolean('require_title').notNull().default(false),
    allow_media: boolean('allow_media').notNull().default(true),
    max_images: smallint('max_images').notNull().default(6),
    allow_video: boolean('allow_video').notNull().default(false),
    max_video_seconds: smallint('max_video_seconds').notNull().default(60),
    auto_publish_mode: text('auto_publish_mode')
      .$type<(typeof REVIEW_AUTO_PUBLISH_MODES)[number]>()
      .notNull()
      .default('rules'),
    auto_publish_rules: jsonb('auto_publish_rules')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(DEFAULT_AUTO_PUBLISH_RULES),
    profanity_filter_enabled: boolean('profanity_filter_enabled').notNull().default(true),
    profanity_custom_words: text('profanity_custom_words')
      .array()
      .notNull()
      .default(sql`'{}'`),
    profanity_allow_words: text('profanity_allow_words')
      .array()
      .notNull()
      .default(sql`'{}'`),
    profanity_action: text('profanity_action')
      .$type<(typeof REVIEW_PROFANITY_ACTIONS)[number]>()
      .notNull()
      .default('hold'),
    spam_filter_enabled: boolean('spam_filter_enabled').notNull().default(true),
    spam_hold_threshold: numeric('spam_hold_threshold', { precision: 3, scale: 2 })
      .notNull()
      .default('0.50'),
    spam_reject_threshold: numeric('spam_reject_threshold', { precision: 3, scale: 2 })
      .notNull()
      .default('0.90'),
    external_moderation_enabled: boolean('external_moderation_enabled').notNull().default(false),
    report_auto_hide_threshold: smallint('report_auto_hide_threshold').notNull().default(3),
    allow_author_edit: boolean('allow_author_edit').notNull().default(true),
    edit_window_days: smallint('edit_window_days').notNull().default(30),
    request_enabled: boolean('request_enabled').notNull().default(true),
    request_delay_days: smallint('request_delay_days').notNull().default(7),
    request_fallback_days_after_fulfilled: smallint('request_fallback_days_after_fulfilled')
      .notNull()
      .default(14),
    request_token_ttl_days: smallint('request_token_ttl_days').notNull().default(60),
    request_max_products: smallint('request_max_products').notNull().default(5),
    structured_data_enabled: boolean('structured_data_enabled').notNull().default(true),
    structured_data_min_reviews: smallint('structured_data_min_reviews').notNull().default(1),
    structured_data_max_reviews: smallint('structured_data_max_reviews').notNull().default(5),
    display_name_format: text('display_name_format')
      .$type<(typeof REVIEW_DISPLAY_NAME_FORMATS)[number]>()
      .notNull()
      .default('first_name_last_initial'),
    bayesian_prior_weight: smallint('bayesian_prior_weight').notNull().default(10),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    tenantIsolation('environment'),
    check(
      'review_settings_body_lengths',
      sql`${t.min_body_length} BETWEEN 0 AND 1000 AND ${t.max_body_length} BETWEEN 100 AND 5000 AND ${t.min_body_length} <= ${t.max_body_length}`,
    ),
    check(
      'review_settings_media_limits',
      sql`${t.max_images} BETWEEN 0 AND 10 AND ${t.max_video_seconds} BETWEEN 5 AND 300`,
    ),
    check(
      'review_settings_mode_valid',
      sql`${t.auto_publish_mode} IN (${list(REVIEW_AUTO_PUBLISH_MODES)})`,
    ),
    check(
      'review_settings_profanity_action_valid',
      sql`${t.profanity_action} IN (${list(REVIEW_PROFANITY_ACTIONS)})`,
    ),
    check(
      'review_settings_spam_thresholds',
      sql`${t.spam_hold_threshold} BETWEEN 0 AND 1 AND ${t.spam_reject_threshold} BETWEEN ${t.spam_hold_threshold} AND 1`,
    ),
    check(
      'review_settings_display_name_valid',
      sql`${t.display_name_format} IN (${list(REVIEW_DISPLAY_NAME_FORMATS)})`,
    ),
    check(
      'review_settings_request_limits',
      sql`${t.request_delay_days} BETWEEN 0 AND 90 AND ${t.request_fallback_days_after_fulfilled} BETWEEN 0 AND 120 AND ${t.request_token_ttl_days} BETWEEN 7 AND 365 AND ${t.request_max_products} BETWEEN 1 AND 20`,
    ),
    check(
      'review_settings_structured_limits',
      sql`${t.structured_data_min_reviews} BETWEEN 1 AND 100 AND ${t.structured_data_max_reviews} BETWEEN 0 AND 20`,
    ),
    check(
      'review_settings_misc_limits',
      sql`${t.report_auto_hide_threshold} BETWEEN 0 AND 100 AND ${t.edit_window_days} BETWEEN 0 AND 365 AND ${t.bayesian_prior_weight} BETWEEN 0 AND 1000`,
    ),
  ],
);
export type ReviewSettingsRow = typeof reviewSettings.$inferSelect;

// F14 §8.15 review requests (slice F14.14): one row per fulfillment, scheduled by the F18 events,
// sent by the `customers.review_requests` job. Order ids are F18's and carry no foreign key.

export const REVIEW_REQUEST_STATUSES = ['scheduled', 'sent', 'skipped'] as const;
export type ReviewRequestStatus = (typeof REVIEW_REQUEST_STATUSES)[number];
export const REVIEW_REQUEST_BASES = ['delivered', 'fulfilled'] as const;
export type ReviewRequestBasis = (typeof REVIEW_REQUEST_BASES)[number];

export const reviewRequest = pgTable(
  'review_request',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    order_id: uuid('order_id').notNull(),
    fulfillment_id: uuid('fulfillment_id').notNull(),
    customer_id: uuid('customer_id').references(() => customer.id, { onDelete: 'set null' }),
    email: citext('email'),
    basis: text('basis').$type<ReviewRequestBasis>().notNull(),
    base_at: timestamptz('base_at').notNull(),
    status: text('status').$type<ReviewRequestStatus>().notNull().default('scheduled'),
    skip_reason: text('skip_reason'),
    sent_at: timestamptz('sent_at'),
    product_ids: uuid('product_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** order line id per product, `{ "<product uuid>": "<order line uuid>" }`. */
    order_lines: jsonb('order_lines').$type<Record<string, string>>().notNull().default({}),
    token_hash: text('token_hash'),
    token_expires_at: timestamptz('token_expires_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('review_request_fulfillment_unique').on(t.environment_id, t.fulfillment_id),
    uniqueIndex('review_request_token_unique')
      .on(t.token_hash)
      .where(sql`${t.token_hash} is not null`),
    index('review_request_due').on(t.environment_id, t.status, t.base_at),
  ],
);
export type ReviewRequestRow = typeof reviewRequest.$inferSelect;
