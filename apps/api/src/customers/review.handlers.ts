import { createHash } from 'node:crypto';
import {
  ApiError,
  customerError,
  decodePublicId,
  encodePublicId,
  type OwnReview,
  type PublicReview,
  type Review,
  type ReviewReport,
  type productRatingSummaryGet,
  type productRatingSummaryRecompute,
  type reviewBulkModerate,
  type reviewCreate,
  type reviewDelete,
  type reviewGet,
  type reviewGetSummary,
  type reviewList,
  type reviewListForProduct,
  type reviewModerate,
  type reviewReplyDelete,
  type reviewReplyUpsert,
  type reviewReport,
  type reviewReportResolve,
  type reviewReportsList,
  type reviewSubmit,
  type reviewTokenInfo,
  type reviewUpdate,
  type reviewVote,
  type storefrontReviewDelete,
  type storefrontReviewUpdate,
} from '@commerce/contracts';
import { and, db, eq, inArray, newId, schema, sql } from '@commerce/db';
import { emit, environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { productIdsInCategories } from '../categories/category-products.js';
import { resolveStorefrontChannel } from '../storefront/channel.js';
import { storeDisplayName } from '../store-settings/internal.js';
import type { CustomerDependencies } from './ports.js';
import {
  contentHash,
  moderate,
  normalizeText,
  type ModerationInput,
  type ModerationResult,
} from './review-moderation.js';
import type { PurchaseOrder, ReviewCatalogDisplays } from './review-ports.js';
import { hashReviewToken } from './review-requests.js';
import { loadReviewSettings, type LoadedReviewSettings } from './review-settings.js';
import {
  applyDelta,
  presentSummary,
  recompute,
  stateOf,
  summariesOf,
  type SummaryState,
} from './review-summary.js';
import { asCustomer } from './shopper-accounts.js';

// F14 §5.14–5.18, §5.21, §7.5, §8.12–8.14, §9.4, §9.8 product reviews (slice F14.12).
// Products and order lines are read through `reviewCatalog` / `reviewPurchases` (F07, F18).

type ReviewRow = schema.ProductReviewRow;
type ReplyRow = schema.ReviewReplyRow;
type ReportRow = schema.ReviewReportRow;
type Status = ReviewRow['status'];

const rev = (id: string) => encodePublicId('rev', id);
const rrp = (id: string) => encodePublicId('rrp', id);
const iso = (date: Date | null) => (date ? date.toISOString() : null);

function decodeId(prefix: string, ref: string, field: string): string {
  const id = decodePublicId(prefix, ref);
  if (id === undefined) throw notFound(field);
  return id;
}

/** The storefront author name of a customer per `display_name_format` (§5.20). */
export function displayName(
  format: LoadedReviewSettings['display_name_format'],
  first: string | null,
  last: string | null,
): string | null {
  const given = first?.trim() ?? '';
  const family = last?.trim() ?? '';
  switch (format) {
    case 'anonymous':
      return null;
    case 'first_name':
      return given || null;
    case 'full_name':
      return [given, family].filter(Boolean).join(' ') || null;
    case 'first_name_last_initial':
      return given ? (family ? `${given} ${family.charAt(0)}.` : given) : null;
  }
}

/** One vote / report per voter: the customer, else a daily hash of IP and user agent. */
function voterKey(context: OperationContext): string {
  if (context.customer) return `cus:${context.customer.customerId}`;
  const day = new Date().toISOString().slice(0, 10);
  const material = `${context.request.ip}|${context.request.userAgent ?? ''}|${day}`;
  return `anon:${createHash('sha256').update(material).digest('hex')}`;
}

/** `review.list` value sorts (§9.4), newest first among equals. */
const ADMIN_SORTS = {
  rating_desc: sql`r.rating desc, r.id desc`,
  rating_asc: sql`r.rating asc, r.id desc`,
  helpful: sql`r.helpful_count desc, r.id desc`,
  reports: sql`r.report_count desc, r.id desc`,
} as const;

type Extras = {
  /** Admin views only: what F07 shows of the products and variants. */
  displays?: ReviewCatalogDisplays;
  replies: Map<string, ReplyRow>;
  media: Map<string, { id: string; kind: 'image' | 'video'; alt_text: string | null }[]>;
  votes: Map<string, 'helpful' | 'not_helpful'>;
};

async function extrasOf(
  rows: readonly ReviewRow[],
  options: { publicOnly: boolean; voter?: string },
): Promise<Extras> {
  const ids = rows.map((row) => row.id);
  const extras: Extras = { replies: new Map(), media: new Map(), votes: new Map() };
  if (ids.length === 0) return extras;
  const replies = await db
    .select()
    .from(schema.reviewReply)
    .where(inArray(schema.reviewReply.review_id, ids));
  for (const reply of replies) {
    if (!options.publicOnly || reply.is_public) extras.replies.set(reply.review_id, reply);
  }
  const media = await db
    .select()
    .from(schema.reviewMedia)
    .where(
      and(
        inArray(schema.reviewMedia.review_id, ids),
        options.publicOnly ? eq(schema.reviewMedia.status, 'approved') : sql`true`,
      ),
    )
    .orderBy(schema.reviewMedia.sort);
  for (const item of media) {
    const list = extras.media.get(item.review_id) ?? [];
    list.push({
      id: encodePublicId('ast', item.asset_id),
      kind: item.kind,
      alt_text: item.alt_text,
    });
    extras.media.set(item.review_id, list);
  }
  if (options.voter) {
    const votes = await db
      .select()
      .from(schema.reviewVote)
      .where(
        and(
          inArray(schema.reviewVote.review_id, ids),
          eq(schema.reviewVote.voter_key, options.voter),
        ),
      );
    for (const vote of votes) extras.votes.set(vote.review_id, vote.value);
  }
  return extras;
}

function presentPublic(row: ReviewRow, extras: Extras): PublicReview {
  const reply = extras.replies.get(row.id);
  return {
    id: rev(row.id),
    product_id: encodePublicId('prd', row.product_id),
    variant: row.variant_id ? { id: encodePublicId('var', row.variant_id) } : null,
    rating: row.rating,
    title: row.title,
    body: row.body,
    locale: row.locale,
    author_name: row.author_name,
    author_location: row.author_location,
    is_verified_purchase: row.is_verified_purchase,
    is_incentivized: row.is_incentivized,
    is_featured: row.is_featured,
    media: extras.media.get(row.id) ?? [],
    helpful_count: row.helpful_count,
    not_helpful_count: row.not_helpful_count,
    my_vote: extras.votes.get(row.id) ?? null,
    reply:
      reply && reply.is_public
        ? {
            body: reply.body,
            author_display_name: reply.author_display_name,
            published_at: iso(reply.published_at),
          }
        : null,
    published_at: iso(row.published_at),
    edited_at: iso(row.edited_at),
  };
}

const presentOwn = (row: ReviewRow, extras: Extras): OwnReview => ({
  ...presentPublic(row, extras),
  status: row.status,
});

function presentAdmin(row: ReviewRow, extras: Extras): Review {
  const reply = extras.replies.get(row.id);
  const product = extras.displays?.products.get(row.product_id);
  return {
    ...presentOwn(row, extras),
    product: product
      ? {
          id: encodePublicId('prd', row.product_id),
          name: product.name,
          slug: product.slug,
          thumbnail: product.thumbnailAssetId
            ? encodePublicId('ast', product.thumbnailAssetId)
            : null,
        }
      : null,
    variant: row.variant_id
      ? {
          id: encodePublicId('var', row.variant_id),
          name: extras.displays?.variants.get(row.variant_id)?.name ?? null,
        }
      : null,
    customer_id: row.customer_id ? encodePublicId('cus', row.customer_id) : null,
    author_email: row.author_email,
    order_line_id: row.order_line_id ? encodePublicId('oln', row.order_line_id) : null,
    channel_id: row.channel_id ? encodePublicId('chn', row.channel_id) : null,
    moderation_reason: row.moderation_reason,
    moderation_note: row.moderation_note,
    auto_moderation: row.auto_moderation,
    moderated_at: iso(row.moderated_at),
    report_count: row.report_count,
    source: row.source,
    reply: reply
      ? {
          body: reply.body,
          author_display_name: reply.author_display_name,
          is_public: reply.is_public,
          published_at: iso(reply.published_at),
        }
      : null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
    version: row.version,
  };
}

/** The reported review in short (§12.8), by review id. */
type ReportedReviews = Map<string, NonNullable<ReviewReport['review']>>;

const EXCERPT_LENGTH = 160;

function presentReport(row: ReportRow, reviews: ReportedReviews): ReviewReport {
  return {
    id: rrp(row.id),
    review_id: rev(row.review_id),
    review: reviews.get(row.review_id) ?? null,
    reason: row.reason,
    comment: row.comment,
    status: row.status,
    customer_id: row.customer_id ? encodePublicId('cus', row.customer_id) : null,
    resolved_at: iso(row.resolved_at),
    created_at: row.created_at.toISOString(),
  };
}

/** The data of a review event (§10): the review as its author sees it. */
async function eventData(row: ReviewRow) {
  const extras = await extrasOf([row], { publicOnly: false });
  return {
    ...presentOwn(row, extras),
    customer_id: row.customer_id ? encodePublicId('cus', row.customer_id) : null,
    source: row.source,
  };
}

const ORDER_LINE_PREFIX = 'orl';

export function reviewHandlers(deps: CustomerDependencies) {
  const catalog = deps.reviewCatalog;

  const summaryDeps = (settings: LoadedReviewSettings) => ({
    catalog,
    priorWeight: settings.bayesian_prior_weight,
    now: deps.now(),
  });

  async function findReview(
    environmentId: string,
    ref: string,
    options: { lock?: boolean; field?: string } = {},
  ): Promise<ReviewRow> {
    const id = decodeId('rev', ref, options.field ?? 'id');
    const query = db
      .select()
      .from(schema.productReview)
      .where(
        and(
          eq(schema.productReview.environment_id, environmentId),
          eq(schema.productReview.id, id),
          sql`${schema.productReview.deleted_at} is null`,
        ),
      )
      .limit(1);
    const [row] = await (options.lock ? query.for('update') : query);
    if (!row) throw notFound(options.field ?? 'id');
    return row;
  }

  async function publishedReview(environmentId: string, ref: string): Promise<ReviewRow> {
    const row = await findReview(environmentId, ref, { lock: true, field: 'review_id' });
    if (row.status !== 'published') throw notFound('review_id');
    return row;
  }

  /** The author's other published reviews (§8.13 fact `author_review_count_published`). */
  async function publishedCount(
    environmentId: string,
    author: { customerId: string | null; email: string | null },
  ): Promise<number> {
    if (author.customerId === null && author.email === null) return 0;
    const rows = await db.execute<{ count: string }>(sql`
      select count(*)::text as count from product_review
       where environment_id = ${environmentId}::uuid and status = 'published' and deleted_at is null
         and ${
           author.customerId === null
             ? sql`lower(author_email::text) = lower(${author.email})`
             : sql`customer_id = ${author.customerId}::uuid`
         }`);
    return Number(rows.rows[0]?.count ?? 0);
  }

  async function duplicateOf(environmentId: string, hash: string, except?: string) {
    const rows = await db.execute<{ id: string }>(sql`
      select id::text from product_review
       where environment_id = ${environmentId}::uuid and content_hash = ${hash}
         and created_at > now() - interval '30 days' and deleted_at is null
         ${except === undefined ? sql`` : sql`and id <> ${except}::uuid`}
       limit 1`);
    return rows.rows.length > 0;
  }

  /**
   * The §8.13 signals about the author and where the review came from (F14.13): other reviews
   * from the same IP in the last 10 minutes, the account's age and whether an earlier review of
   * the author was rejected as spam, fake or profanity ("flagged").
   */
  async function authorSignals(
    environmentId: string,
    author: { customerId: string | null; email: string | null },
    ip: string | null,
    except?: string,
  ): Promise<{ recentFromIp: number; authorAgeMinutes: number | null; authorFlagged: boolean }> {
    const skip = except === undefined ? sql`` : sql`and id <> ${except}::uuid`;
    const recent =
      ip === null
        ? 0
        : Number(
            (
              await db.execute<{ count: string }>(sql`
                select count(*)::text as count from product_review
                 where environment_id = ${environmentId}::uuid and submitted_ip = ${ip}::inet
                   and created_at > now() - interval '10 minutes' ${skip}`)
            ).rows[0]?.count ?? 0,
          );
    let authorAgeMinutes: number | null = null;
    if (author.customerId !== null) {
      const [customer] = await db
        .select({ created_at: schema.customer.created_at })
        .from(schema.customer)
        .where(eq(schema.customer.id, author.customerId))
        .limit(1);
      if (customer !== undefined) {
        authorAgeMinutes = (deps.now().getTime() - customer.created_at.getTime()) / 60_000;
      }
    }
    const flagged =
      author.customerId === null && author.email === null
        ? []
        : (
            await db.execute<{ id: string }>(sql`
              select id::text from product_review
               where environment_id = ${environmentId}::uuid and status = 'rejected'
                 and moderation_reason in ('spam', 'fake', 'profanity') ${skip}
                 and ${
                   author.customerId === null
                     ? sql`lower(author_email::text) = lower(${author.email})`
                     : sql`customer_id = ${author.customerId}::uuid`
                 }
               limit 1`)
          ).rows;
    return { recentFromIp: recent, authorAgeMinutes, authorFlagged: flagged.length > 0 };
  }

  function assertText(
    settings: LoadedReviewSettings,
    title: string | null,
    body: string | null,
  ): void {
    if (settings.require_title && title === null) throw invalid('title', 'required');
    const length = (body ?? '').length;
    if (length < settings.min_body_length) throw customerError('BODY_TOO_SHORT', 'body');
    if (length > settings.max_body_length) {
      throw new ApiError({
        code: 'TOO_LONG',
        field: 'body',
        details: { max: settings.max_body_length },
      });
    }
  }

  /** Moves a review to `status`, keeping the summary and the review events in step. */
  async function transition(
    context: OperationContext,
    before: ReviewRow,
    patch: Partial<typeof schema.productReview.$inferInsert>,
    settings: LoadedReviewSettings,
    options: { reason?: string | null; notifyAuthor?: boolean } = {},
  ): Promise<ReviewRow> {
    const now = deps.now();
    const status: Status = patch.status ?? before.status;
    const values: Partial<typeof schema.productReview.$inferInsert> = {
      ...patch,
      version: before.version + 1,
      updated_at: now,
    };
    const firstPublish = status === 'published' && before.published_at === null;
    if (firstPublish) values.published_at = now;
    const [after] = await db
      .update(schema.productReview)
      .set(values)
      .where(eq(schema.productReview.id, before.id))
      .returning();
    if (!after) throw new Error('product_review update');
    const environmentId = environmentOf(context).id;
    await applyDelta(
      context,
      environmentId,
      after.product_id,
      stateOf(before),
      stateOf(after),
      summaryDeps(settings),
    );
    if (status !== before.status) {
      const ref = { id: rev(after.id), product_id: encodePublicId('prd', after.product_id) };
      if (status === 'published') {
        await emit(context, 'review.published', after.id, {
          ...(await eventData(after)),
          is_first_publish: firstPublish,
          incentive_eligible:
            firstPublish &&
            after.customer_id !== null &&
            after.source !== 'admin' &&
            after.source !== 'import',
        });
      } else if (status === 'rejected') {
        await emit(context, 'review.rejected', after.id, {
          ...ref,
          reason: options.reason ?? after.moderation_reason,
          notify_author: options.notifyAuthor ?? false,
        });
      } else if (before.status === 'published') {
        await emit(context, 'review.unpublished', after.id, {
          ...ref,
          reason: options.reason ?? after.moderation_reason ?? 'other',
        });
      }
    }
    return after;
  }

  /**
   * §8.13 for one review: the built-in filters, then the moderation apps when the merchant turned
   * them on. A review the filters already reject is not sent out.
   */
  async function moderated(
    review: { id: string; productId: string },
    input: ModerationInput,
    loaded: LoadedReviewSettings,
  ): Promise<ModerationResult> {
    const settings = {
      ...loaded,
      spam_hold_threshold: Number(loaded.spam_hold_threshold),
      spam_reject_threshold: Number(loaded.spam_reject_threshold),
    };
    const builtIn = moderate(input, settings);
    if (!loaded.external_moderation_enabled || builtIn.status === 'rejected') return builtIn;
    const external = await deps.reviewModeration.verdict(
      {
        id: rev(review.id),
        product_id: encodePublicId('prd', review.productId),
        rating: input.rating,
        title: input.title,
        body: input.body,
        locale: input.locale,
      },
      builtIn.autoModeration,
    );
    return moderate({ ...input, external }, settings);
  }

  type AuthorInput = {
    customerId: string | null;
    email: string | null;
    name: string;
    location: string | null;
  };

  /** §8.12, §8.13 and the insert of a new review; shared by the storefront and Admin. */
  async function createReview(
    context: OperationContext,
    settings: LoadedReviewSettings,
    input: {
      productId: string;
      variantId: string | null;
      rating: number;
      title: string | null;
      body: string | null;
      locale: string;
      channelId: string | null;
      author: AuthorInput;
      orderLineId?: string;
      source: 'storefront' | 'admin' | 'import' | 'review_request';
      status?: Status;
      verifiedHistorical?: boolean;
      publishedAt?: Date;
    },
  ): Promise<ReviewRow> {
    const environmentId = environmentOf(context).id;
    const existing = await db.execute<{ id: string }>(sql`
      select id::text from product_review
       where environment_id = ${environmentId}::uuid and product_id = ${input.productId}::uuid
         and deleted_at is null and ${
           input.author.customerId === null
             ? sql`customer_id is null and lower(author_email::text) = lower(${input.author.email})`
             : sql`customer_id = ${input.author.customerId}::uuid`
         }
       limit 1`);
    if (existing.rows.length > 0) {
      throw input.source === 'storefront'
        ? customerError('ALREADY_REVIEWED', 'product_id')
        : new ApiError({ code: 'UNIQUE', field: 'product_id' });
    }

    const verification = await deps.reviewPurchases.verify(
      environmentId,
      { customerId: input.author.customerId, email: input.author.email },
      input.productId,
      {
        requiresFulfillment: settings.verified_requires_fulfillment,
        excludesRefunded: settings.verified_excludes_refunded,
      },
      input.orderLineId,
    );
    if (verification === 'invalid_order_line') {
      throw customerError('INVALID_ORDER_LINE', 'order_line_id');
    }
    const verified = verification !== null || input.verifiedHistorical === true;
    if (input.source === 'storefront' && settings.require_verified_purchase && !verified) {
      throw customerError('NOT_VERIFIED_PURCHASER', 'product_id');
    }

    const id = newId();
    const hash = contentHash(input.body);
    let decision: ModerationResult;
    if (input.status !== undefined) {
      decision = {
        status: input.status,
        reason: null,
        title: input.title,
        body: input.body,
        original: null,
        autoModeration: { decision: input.status, source: input.source },
      };
    } else {
      decision = await moderated(
        { id, productId: input.productId },
        {
          title: input.title,
          body: input.body,
          rating: input.rating,
          locale: input.locale,
          source: input.source,
          isVerified: verified,
          isGuest: input.author.customerId === null,
          hasMedia: false,
          authorPublishedCount: await publishedCount(environmentId, input.author),
          duplicate: await duplicateOf(environmentId, hash),
          ...(await authorSignals(
            environmentId,
            input.author,
            input.source === 'storefront' ? context.request.ip : null,
          )),
        },
        settings,
      );
    }

    const now = deps.now();
    const actor = context.principal.actor;
    const [row] = await db
      .insert(schema.productReview)
      .values({
        id,
        product_id: input.productId,
        variant_id: input.variantId ?? verification?.variantId ?? null,
        customer_id: input.author.customerId,
        author_email: input.author.email,
        author_name: input.author.name,
        author_location: input.author.location,
        order_line_id: verification?.orderLineId ?? null,
        is_verified_purchase: verified,
        rating: input.rating,
        title: decision.title,
        body: decision.body,
        locale: input.locale,
        channel_id: input.channelId,
        status: decision.status,
        moderation_reason: decision.reason,
        auto_moderation: decision.autoModeration,
        moderated_at: input.status === undefined ? now : null,
        published_at: decision.status === 'published' ? (input.publishedAt ?? now) : null,
        content_hash: hash,
        source: input.source,
        submitted_ip: input.source === 'storefront' ? context.request.ip : null,
        submitted_user_agent:
          input.source === 'storefront' ? (context.request.userAgent?.slice(0, 512) ?? null) : null,
        private_metadata: decision.original ? { _original: decision.original } : {},
        created_by_type: actor.type,
        created_by_id: actor.id,
      })
      .returning();
    if (!row) throw new Error('product_review insert');
    await applyDelta(
      context,
      environmentId,
      row.product_id,
      null,
      stateOf(row),
      summaryDeps(settings),
    );
    const data = await eventData(row);
    await emit(context, 'review.submitted', row.id, {
      ...data,
      auto_moderation: row.auto_moderation,
    });
    if (row.status === 'published') {
      await emit(context, 'review.published', row.id, {
        ...data,
        is_first_publish: true,
        incentive_eligible: row.customer_id !== null && input.source === 'storefront',
      });
    }
    return row;
  }

  async function productOf(environmentId: string, ref: string, field: string) {
    const id = decodeId('prd', ref, field);
    const product = (await catalog.products(environmentId, [id])).get(id);
    if (!product) throw notFound(field);
    return product;
  }

  async function variantOf(
    environmentId: string,
    productId: string,
    ref: string | null | undefined,
  ) {
    if (ref === null || ref === undefined) return null;
    const id = decodeId('var', ref, 'variant_id');
    const owner = (await catalog.variantOwners(environmentId, [id])).get(id);
    if (owner !== productId) throw invalid('variant_id', 'not_of_product');
    return id;
  }

  async function ownReview(context: OperationContext, ref: string): Promise<ReviewRow> {
    if (!context.customer) throw customerError('CUSTOMER_TOKEN_INVALID');
    const row = await findReview(environmentOf(context).id, ref, { lock: true });
    if (row.customer_id !== context.customer.customerId) throw notFound('id');
    return row;
  }

  async function storefrontSettings(context: OperationContext) {
    const settings = await loadReviewSettings(environmentOf(context).id);
    if (!settings.reviews_enabled) throw customerError('FEATURE_DISABLED');
    return settings;
  }

  async function moderateOne(
    context: OperationContext,
    row: ReviewRow,
    action: 'approve' | 'reject' | 'unpublish' | 'reopen',
    settings: LoadedReviewSettings,
    options: { reason?: string | undefined; note?: string | null | undefined; notify?: boolean },
  ): Promise<ReviewRow> {
    const next: Record<typeof action, { from: Status[]; to: Status }> = {
      approve: { from: ['pending', 'rejected'], to: 'published' },
      reject: { from: ['pending', 'published'], to: 'rejected' },
      unpublish: { from: ['published'], to: 'pending' },
      reopen: { from: ['rejected'], to: 'pending' },
    };
    const rule = next[action];
    if (!rule.from.includes(row.status)) {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        field: 'action',
        details: { from: row.status, action },
      });
    }
    const actor = context.principal.actor;
    const reason =
      action === 'approve' ? null : ((options.reason as ReviewRow['moderation_reason']) ?? null);
    const after = await transition(
      context,
      row,
      {
        status: rule.to,
        moderation_reason: reason,
        ...(options.note === undefined ? {} : { moderation_note: options.note }),
        moderated_by_type: actor.type,
        moderated_by_id: actor.id,
        moderated_at: deps.now(),
      },
      settings,
      { reason, notifyAuthor: options.notify ?? false },
    );
    await writeAudit(deps.audit, context, {
      operation: 'review.moderate',
      action: 'update',
      resource: { type: 'product_review', id: row.id, display: rev(row.id) },
      before: { status: row.status, moderation_reason: row.moderation_reason },
      after: { status: after.status, moderation_reason: after.moderation_reason },
      context: { action },
    });
    return after;
  }

  /** Extras of admin views: the public extras plus F07's product and variant names. */
  async function adminExtras(rows: readonly ReviewRow[]): Promise<Extras> {
    const extras = await extrasOf(rows, { publicOnly: false });
    const first = rows[0];
    if (first === undefined) return extras;
    extras.displays = await catalog.displays(
      first.environment_id,
      [...new Set(rows.map((row) => row.product_id))],
      [...new Set(rows.flatMap((row) => (row.variant_id ? [row.variant_id] : [])))],
    );
    return extras;
  }

  async function adminView(row: ReviewRow): Promise<Review> {
    return presentAdmin(row, await adminExtras([row]));
  }

  /** The reviews of report rows in short, for `presentReport`. */
  async function reportedReviews(rows: readonly ReportRow[]): Promise<ReportedReviews> {
    const ids = [...new Set(rows.map((row) => row.review_id))];
    const out: ReportedReviews = new Map();
    if (ids.length === 0) return out;
    const reviews = await db
      .select()
      .from(schema.productReview)
      .where(
        and(inArray(schema.productReview.id, ids), sql`${schema.productReview.deleted_at} is null`),
      );
    const first = reviews[0];
    if (first === undefined) return out;
    const displays = await catalog.displays(
      first.environment_id,
      [...new Set(reviews.map((review) => review.product_id))],
      [],
    );
    for (const review of reviews) {
      const body = review.body?.trim() ?? null;
      out.set(review.id, {
        rating: review.rating,
        title: review.title,
        excerpt:
          body === null || body.length <= EXCERPT_LENGTH
            ? body
            : `${body.slice(0, EXCERPT_LENGTH).trimEnd()}…`,
        status: review.status,
        product_name: displays.products.get(review.product_id)?.name ?? null,
      });
    }
    return out;
  }

  /** The author's reviews in the environment (customer id, or e-mail for a guest). */
  async function authorStats(row: ReviewRow): Promise<{ reviews: number; published: number }> {
    const author = row.customer_id
      ? sql`customer_id = ${row.customer_id}::uuid`
      : row.author_email
        ? sql`customer_id is null and lower(author_email) = lower(${row.author_email})`
        : sql`id = ${row.id}::uuid`;
    const result = await db.execute<{ reviews: string; published: string }>(sql`
      select count(*) as reviews, count(*) filter (where status = 'published') as published
        from product_review
       where environment_id = ${row.environment_id}::uuid and deleted_at is null and ${author}`);
    const stats = result.rows[0];
    return { reviews: Number(stats?.reviews ?? 0), published: Number(stats?.published ?? 0) };
  }

  /** The sent, unexpired review request of a token (F14.14), as raw ids. */
  async function requestRow(token: string) {
    const [row] = await db
      .select()
      .from(schema.reviewRequest)
      .where(eq(schema.reviewRequest.token_hash, hashReviewToken(token)))
      .limit(1);
    if (!row?.token_expires_at || row.status !== 'sent' || row.token_expires_at <= deps.now()) {
      throw customerError('INVALID_TOKEN', 'review_token');
    }
    return row;
  }

  async function requestOf(token: string, productRef: string) {
    const row = await requestRow(token);
    const product = decodePublicId('prd', productRef);
    const orderLineId = product === undefined ? undefined : row.order_lines[product];
    if (orderLineId === undefined) throw invalid('product_id', 'not_in_review_request');
    return { ...row, orderLineId };
  }

  return {
    // -------------------------------------------------------------------------------------------
    // Storefront (§9.8)

    tokenInfo: (async (input, context) => {
      const environmentId = environmentOf(context).id;
      const row = await requestRow(input.review_token);
      const products = await deps.reviewCatalog.products(environmentId, row.product_ids);
      const reviewed = new Set(
        (
          await db
            .select({ product_id: schema.productReview.product_id })
            .from(schema.productReview)
            .where(
              and(
                inArray(schema.productReview.product_id, row.product_ids),
                sql`${schema.productReview.deleted_at} is null`,
                row.customer_id === null
                  ? sql`${schema.productReview.author_email} = ${row.email}`
                  : eq(schema.productReview.customer_id, row.customer_id),
              ),
            )
        ).map((entry) => entry.product_id),
      );
      const [customer] = row.customer_id
        ? await db
            .select()
            .from(schema.customer)
            .where(eq(schema.customer.id, row.customer_id))
            .limit(1)
        : [];
      const settings = await loadReviewSettings(environmentId);
      return {
        valid: true as const,
        products: row.product_ids.flatMap((id) => {
          const product = products.get(id);
          const line = row.order_lines[id];
          if (!product || line === undefined) return [];
          return [
            {
              product: { id: encodePublicId('prd', id), name: product.name, slug: product.slug },
              order_line_id: encodePublicId(ORDER_LINE_PREFIX, line),
              already_reviewed: reviewed.has(id),
            },
          ];
        }),
        author_name_default: customer
          ? displayName(settings.display_name_format, customer.first_name, customer.last_name)
          : null,
        expires_at: (row.token_expires_at ?? deps.now()).toISOString(),
      };
    }) satisfies OperationHandler<typeof reviewTokenInfo>,

    listForProduct: (async (input, context) => {
      const environmentId = environmentOf(context).id;
      await storefrontSettings(context);
      let product;
      if (input.product_id)
        product = await productOf(environmentId, input.product_id, 'product_id');
      else if (input.slug) product = await catalog.productBySlug(environmentId, input.slug);
      else throw invalid('product_id', 'required');
      if (!product) throw notFound('slug');
      const channel = await resolveStorefrontChannel(context, { channel: input.channel });
      const conditions = [
        sql`r.environment_id = ${environmentId}::uuid`,
        sql`r.product_id = ${product.id}::uuid`,
        sql`r.status = 'published'`,
        sql`r.deleted_at is null`,
      ];
      const ratings = input.rating ?? [];
      if (ratings.length > 0) {
        conditions.push(
          sql`r.rating in (${sql.join(
            ratings.map((value) => sql`${value}`),
            sql`, `,
          )})`,
        );
      }
      if (input.verified_only) conditions.push(sql`r.is_verified_purchase`);
      if (input.with_media_only) conditions.push(sql`r.media_count > 0`);
      if (input.only_locale) {
        const locale = input.locale ?? context.request.localeHeader ?? channel.locale;
        conditions.push(sql`split_part(r.locale, '-', 1) = split_part(${locale}, '-', 1)`);
      }
      const order = {
        most_helpful: sql`r.is_featured desc, r.helpful_count - r.not_helpful_count desc, r.published_at desc`,
        newest: sql`r.published_at desc`,
        highest: sql`r.rating desc, r.published_at desc`,
        lowest: sql`r.rating asc, r.published_at desc`,
        featured: sql`r.is_featured desc, r.published_at desc`,
      }[input.sort ?? 'most_helpful'];
      const first = input.first ?? 10;
      const offset = input.after ? decodeOffset(input.after) : 0;
      const ids = await db.execute<{ id: string }>(sql`
        select r.id::text from product_review r where ${sql.join(conditions, sql` and `)}
         order by ${order}, r.id desc limit ${first + 1} offset ${offset}`);
      const page = ids.rows.slice(0, first).map((row) => row.id);
      const rows =
        page.length === 0
          ? []
          : await db
              .select()
              .from(schema.productReview)
              .where(inArray(schema.productReview.id, page));
      const byId = new Map(rows.map((row) => [row.id, row]));
      const ordered = page.flatMap((id) => byId.get(id) ?? []);
      const extras = await extrasOf(ordered, { publicOnly: true, voter: voterKey(context) });
      const summary = (await summariesOf(environmentId, [product.id])).get(product.id);
      const hasNext = ids.rows.length > first;
      return {
        items: ordered.map((row) => presentPublic(row, extras)),
        summary: presentSummary(product.id, summary),
        page_info: {
          has_next_page: hasNext,
          end_cursor: hasNext ? encodeOffset(offset + first) : null,
        },
      };
    }) satisfies OperationHandler<typeof reviewListForProduct>,

    getSummary: (async (input, context) => {
      const environmentId = environmentOf(context).id;
      const ids = input.product_ids.map((ref) => decodeId('prd', ref, 'product_ids'));
      const rows = await summariesOf(environmentId, ids);
      return { items: ids.map((id) => presentSummary(id, rows.get(id))) };
    }) satisfies OperationHandler<typeof reviewGetSummary>,

    submit: (async (input, context) => {
      const environmentId = environmentOf(context).id;
      const settings = await storefrontSettings(context);
      const channel = await resolveStorefrontChannel(context, { channel: input.channel });
      let author: AuthorInput;
      // F14.14: a review request token names the author and the order line of the product.
      const request = input.review_token
        ? await requestOf(input.review_token, input.product_id)
        : null;
      if (request) {
        const [customer] = request.customer_id
          ? await db
              .select()
              .from(schema.customer)
              .where(eq(schema.customer.id, request.customer_id))
              .limit(1)
          : [];
        const name =
          input.author_name ??
          (customer
            ? displayName(settings.display_name_format, customer.first_name, customer.last_name)
            : null);
        if (!name) throw invalid('author_name', 'required');
        author = {
          customerId: request.customer_id,
          email: customer?.email ?? request.email,
          name,
          location: input.author_location ?? null,
        };
      } else if (context.customer) {
        const [customer] = await db
          .select()
          .from(schema.customer)
          .where(eq(schema.customer.id, context.customer.customerId))
          .limit(1);
        if (!customer) throw customerError('CUSTOMER_TOKEN_INVALID');
        const name =
          input.author_name ??
          displayName(settings.display_name_format, customer.first_name, customer.last_name);
        if (!name) throw invalid('author_name', 'required');
        author = {
          customerId: customer.id,
          email: customer.email,
          name,
          location: input.author_location ?? null,
        };
      } else {
        if (!settings.allow_guest_reviews) throw customerError('GUEST_REVIEWS_DISABLED');
        if (!input.author_email) throw invalid('author_email', 'required');
        if (!input.author_name) throw invalid('author_name', 'required');
        author = {
          customerId: null,
          email: input.author_email,
          name: input.author_name,
          location: input.author_location ?? null,
        };
      }
      const product = await productOf(environmentId, input.product_id, 'product_id');
      const variantId = await variantOf(environmentId, product.id, input.variant_id);
      const title = normalizeText(input.title);
      const body = normalizeText(input.body);
      assertText(settings, title, body);
      const orderLineId = request
        ? request.orderLineId
        : input.order_line_id
          ? decodeId(ORDER_LINE_PREFIX, input.order_line_id, 'order_line_id')
          : undefined;
      if (!product.published && orderLineId === undefined) {
        // BR-F14-41: an unpublished product takes reviews only from its verified buyers.
        const bought = await deps.reviewPurchases.verify(
          environmentId,
          { customerId: author.customerId, email: author.email },
          product.id,
          { requiresFulfillment: false, excludesRefunded: false },
        );
        if (bought === null || bought === 'invalid_order_line') throw notFound('product_id');
      }
      const row = await createReview(asCustomerOr(context, author.customerId), settings, {
        productId: product.id,
        variantId,
        rating: input.rating,
        title,
        body,
        locale: input.locale ?? context.request.localeHeader ?? channel.locale,
        channelId: channel.id,
        author,
        ...(orderLineId === undefined ? {} : { orderLineId }),
        source: request ? 'review_request' : 'storefront',
      });
      const extras = await extrasOf([row], { publicOnly: false });
      return {
        review: presentOwn(row, extras),
        status: row.status,
        message_key: row.status === 'published' ? 'published' : 'pending_moderation',
      };
    }) satisfies OperationHandler<typeof reviewSubmit>,

    storefrontUpdate: (async (input, context) => {
      const settings = await storefrontSettings(context);
      const row = await ownReview(context, input.id);
      if (!settings.allow_author_edit) throw customerError('EDIT_DISABLED');
      const window = settings.edit_window_days * 86_400_000;
      if (deps.now().getTime() - row.created_at.getTime() > window) {
        throw customerError('EDIT_WINDOW_CLOSED');
      }
      const title = input.title === undefined ? row.title : normalizeText(input.title);
      const body = input.body === undefined ? row.body : normalizeText(input.body);
      const rating = input.rating ?? row.rating;
      assertText(settings, title, body);
      const environmentId = environmentOf(context).id;
      const hash = contentHash(body);
      const decision = await moderated(
        { id: row.id, productId: row.product_id },
        {
          title,
          body,
          rating,
          locale: row.locale,
          source: row.source,
          isVerified: row.is_verified_purchase,
          isGuest: row.customer_id === null,
          hasMedia: row.media_count > 0,
          authorPublishedCount: await publishedCount(environmentId, {
            customerId: row.customer_id,
            email: row.author_email,
          }),
          duplicate: await duplicateOf(environmentId, hash, row.id),
          ...(await authorSignals(
            environmentId,
            { customerId: row.customer_id, email: row.author_email },
            null,
            row.id,
          )),
        },
        settings,
      );
      const context2 = asCustomerOr(context, row.customer_id);
      const after = await transition(
        context2,
        row,
        {
          title: decision.title,
          body: decision.body,
          rating,
          content_hash: hash,
          status: decision.status,
          moderation_reason: decision.reason,
          auto_moderation: decision.autoModeration,
          moderated_at: deps.now(),
          edited_at: deps.now(),
          private_metadata: decision.original
            ? { ...row.private_metadata, _original: decision.original }
            : row.private_metadata,
        },
        settings,
        { reason: decision.reason ?? 'edited' },
      );
      const changed = (['title', 'body', 'rating'] as const).filter(
        (field) => row[field] !== after[field],
      );
      await emit(
        context2,
        'review.updated',
        after.id,
        await eventData(after),
        Object.fromEntries(changed.map((field) => [field, [row[field], after[field]]])),
      );
      const extras = await extrasOf([after], { publicOnly: false });
      return {
        review: presentOwn(after, extras),
        status: after.status,
        message_key: after.status === 'published' ? 'published' : 'pending_moderation',
      };
    }) satisfies OperationHandler<typeof storefrontReviewUpdate>,

    storefrontDelete: (async (input, context) => {
      const settings = await storefrontSettings(context);
      const row = await ownReview(context, input.id);
      await softDelete(asCustomerOr(context, row.customer_id), row, settings);
      return { deleted: true };
    }) satisfies OperationHandler<typeof storefrontReviewDelete>,

    vote: (async (input, context) => {
      await storefrontSettings(context);
      const environmentId = environmentOf(context).id;
      const row = await publishedReview(environmentId, input.review_id);
      const key = voterKey(context);
      if (context.customer && row.customer_id === context.customer.customerId) {
        throw customerError('CANNOT_VOTE_OWN_REVIEW', 'review_id');
      }
      if (input.value === 'none') {
        await db
          .delete(schema.reviewVote)
          .where(
            and(
              eq(schema.reviewVote.environment_id, environmentId),
              eq(schema.reviewVote.review_id, row.id),
              eq(schema.reviewVote.voter_key, key),
            ),
          );
      } else {
        await db
          .insert(schema.reviewVote)
          .values({
            review_id: row.id,
            voter_key: key,
            customer_id: context.customer?.customerId ?? null,
            value: input.value,
          })
          .onConflictDoUpdate({
            target: [
              schema.reviewVote.environment_id,
              schema.reviewVote.review_id,
              schema.reviewVote.voter_key,
            ],
            set: { value: input.value, updated_at: deps.now() },
          });
      }
      const counts = await db.execute<{ helpful: string; not_helpful: string }>(sql`
        select count(*) filter (where value = 'helpful')::text as helpful,
               count(*) filter (where value = 'not_helpful')::text as not_helpful
          from review_vote where review_id = ${row.id}::uuid`);
      const helpful = Number(counts.rows[0]?.helpful ?? 0);
      const notHelpful = Number(counts.rows[0]?.not_helpful ?? 0);
      await db
        .update(schema.productReview)
        .set({ helpful_count: helpful, not_helpful_count: notHelpful })
        .where(eq(schema.productReview.id, row.id));
      await emit(context, 'review.voted', row.id, {
        review_id: rev(row.id),
        helpful_count: helpful,
        not_helpful_count: notHelpful,
      });
      return {
        helpful_count: helpful,
        not_helpful_count: notHelpful,
        my_vote: input.value === 'none' ? null : input.value,
      };
    }) satisfies OperationHandler<typeof reviewVote>,

    report: (async (input, context) => {
      const settings = await storefrontSettings(context);
      const environmentId = environmentOf(context).id;
      const row = await publishedReview(environmentId, input.review_id);
      const inserted = await db
        .insert(schema.reviewReport)
        .values({
          review_id: row.id,
          reporter_key: voterKey(context),
          customer_id: context.customer?.customerId ?? null,
          reason: input.reason,
          comment: input.comment ?? null,
        })
        .onConflictDoNothing()
        .returning();
      if (inserted.length === 0) throw customerError('ALREADY_REPORTED', 'review_id');
      const open = await openReports(row.id);
      await db
        .update(schema.productReview)
        .set({ report_count: open })
        .where(eq(schema.productReview.id, row.id));
      await emit(context, 'review.reported', row.id, {
        review_id: rev(row.id),
        reason: input.reason,
        open_report_count: open,
      });
      const threshold = settings.report_auto_hide_threshold;
      if (threshold > 0 && open >= threshold) {
        // BR-F14-47: enough open reports send the review back to moderation.
        await transition(
          context,
          { ...row, report_count: open },
          { status: 'pending', moderation_reason: 'reported', report_count: open },
          settings,
          { reason: 'reported' },
        );
      }
      return { accepted: true as const };
    }) satisfies OperationHandler<typeof reviewReport>,

    // -------------------------------------------------------------------------------------------
    // Admin (§9.4)

    list: (async (input, context) => {
      const environmentId = environmentOf(context).id;
      const conditions = [
        sql`r.environment_id = ${environmentId}::uuid`,
        sql`r.deleted_at is null`,
      ];
      const any = (column: ReturnType<typeof sql>, values: readonly (string | number)[]) =>
        sql`${column} in (${sql.join(
          values.map((value) => sql`${value}`),
          sql`, `,
        )})`;
      if (input.status?.length) conditions.push(any(sql`r.status`, input.status));
      if (input.product_ids?.length) {
        conditions.push(
          sql`r.product_id in (${sql.join(
            input.product_ids.map((ref) => sql`${decodeId('prd', ref, 'product_ids')}::uuid`),
            sql`, `,
          )})`,
        );
      }
      if (input.category_ids?.length) {
        // F08's products of the categories with their subcategories (03 C-27).
        const inCategories = await productIdsInCategories(
          input.category_ids.map((ref) => decodeId('cat', ref, 'category_ids')),
          true,
        );
        conditions.push(
          inCategories.length === 0
            ? sql`false`
            : sql`r.product_id in (${sql.join(
                inCategories.map((id) => sql`${id}::uuid`),
                sql`, `,
              )})`,
        );
      }
      if (input.customer_id) {
        conditions.push(
          sql`r.customer_id = ${decodeId('cus', input.customer_id, 'customer_id')}::uuid`,
        );
      }
      if (input.rating?.length) conditions.push(any(sql`r.rating`, input.rating));
      if (input.verified !== undefined) {
        conditions.push(sql`r.is_verified_purchase = ${input.verified}`);
      }
      if (input.has_media !== undefined) {
        conditions.push(input.has_media ? sql`r.media_count > 0` : sql`r.media_count = 0`);
      }
      if (input.has_reply !== undefined) {
        conditions.push(
          sql`${input.has_reply ? sql`` : sql`not`} exists (select 1 from review_reply p where p.review_id = r.id)`,
        );
      }
      if (input.reported !== undefined) {
        conditions.push(input.reported ? sql`r.report_count > 0` : sql`r.report_count = 0`);
      }
      if (input.locale?.length) conditions.push(any(sql`r.locale`, input.locale));
      if (input.channel_ids?.length) {
        conditions.push(
          sql`r.channel_id in (${sql.join(
            input.channel_ids.map((ref) => sql`${decodeId('chn', ref, 'channel_ids')}::uuid`),
            sql`, `,
          )})`,
        );
      }
      if (input.moderation_reason?.length) {
        conditions.push(any(sql`r.moderation_reason`, input.moderation_reason));
      }
      if (input.source?.length) conditions.push(any(sql`r.source`, input.source));
      if (input.created_from)
        conditions.push(sql`r.created_at >= ${input.created_from}::timestamptz`);
      if (input.created_to) conditions.push(sql`r.created_at < ${input.created_to}::timestamptz`);
      if (input.search) {
        const pattern = `%${input.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        conditions.push(
          sql`(r.title ilike ${pattern} or r.body ilike ${pattern} or r.author_name ilike ${pattern})`,
        );
      }
      const first = input.first;
      const sortBy = input.sort ? ADMIN_SORTS[input.sort] : undefined;
      // A value sort pages by offset; creation time pages by the time-ordered id (uuid v7), and
      // `oldest` walks it upwards, for the moderation queue.
      const offset = sortBy && input.after ? decodeOffset(input.after) : 0;
      const after = !sortBy && input.after ? decodePublicId('rev', input.after) : undefined;
      const oldest = input.order === 'oldest';
      const total = input.include_total
        ? await db.execute<{ count: number }>(sql`
            select count(*)::int as count from product_review r where ${sql.join(conditions, sql` and `)}`)
        : undefined;
      if (after) conditions.push(oldest ? sql`r.id > ${after}::uuid` : sql`r.id < ${after}::uuid`);
      const ids = await db.execute<{ id: string }>(sql`
        select r.id::text from product_review r where ${sql.join(conditions, sql` and `)}
         order by ${sortBy ?? sql`r.id ${oldest ? sql`asc` : sql`desc`}`}
         limit ${first + 1} offset ${offset}`);
      const page = ids.rows.slice(0, first).map((row) => row.id);
      const rows =
        page.length === 0
          ? []
          : await db
              .select()
              .from(schema.productReview)
              .where(inArray(schema.productReview.id, page));
      const byId = new Map(rows.map((row) => [row.id, row]));
      const ordered = page.flatMap((id) => byId.get(id) ?? []);
      const extras = await adminExtras(ordered);
      const items = ordered.map((row) => presentAdmin(row, extras));
      return {
        items,
        page_info: sortBy
          ? {
              has_next_page: ids.rows.length > first,
              has_previous_page: offset > 0,
              start_cursor: items.length > 0 ? encodeOffset(offset) : null,
              end_cursor: ids.rows.length > first ? encodeOffset(offset + first) : null,
            }
          : {
              has_next_page: ids.rows.length > first,
              has_previous_page: after !== undefined,
              start_cursor: items[0]?.id ?? null,
              end_cursor: items.at(-1)?.id ?? null,
            },
        ...(total === undefined ? {} : { total_count: total.rows[0]?.count ?? 0 }),
      };
    }) satisfies OperationHandler<typeof reviewList>,

    get: (async (input, context) => {
      const row = await findReview(environmentOf(context).id, input.id);
      const reports = await db
        .select()
        .from(schema.reviewReport)
        .where(eq(schema.reviewReport.review_id, row.id))
        .orderBy(schema.reviewReport.created_at);
      const orders = row.order_line_id
        ? await deps.reviewPurchases.ordersOfLines(row.environment_id, [row.order_line_id])
        : new Map<string, PurchaseOrder>();
      const order = row.order_line_id ? orders.get(row.order_line_id) : undefined;
      const reviews = await reportedReviews(reports);
      return {
        ...(await adminView(row)),
        reports: reports.map((report) => presentReport(report, reviews)),
        order: order ? { id: encodePublicId('ord', order.orderId), number: order.number } : null,
        author_stats: await authorStats(row),
      };
    }) satisfies OperationHandler<typeof reviewGet>,

    create: (async (input, context) => {
      const environmentId = environmentOf(context).id;
      const settings = await loadReviewSettings(environmentId);
      const product = await productOf(environmentId, input.product_id, 'product_id');
      const variantId = await variantOf(environmentId, product.id, input.variant_id);
      let author: AuthorInput;
      if (input.customer_id) {
        const customerId = decodeId('cus', input.customer_id, 'customer_id');
        const [customer] = await db
          .select()
          .from(schema.customer)
          .where(
            and(
              eq(schema.customer.id, customerId),
              eq(schema.customer.environment_id, environmentId),
            ),
          )
          .limit(1);
        if (!customer) throw notFound('customer_id');
        const name =
          input.author_name ??
          displayName(settings.display_name_format, customer.first_name, customer.last_name);
        if (!name) throw invalid('author_name', 'required');
        author = {
          customerId,
          email: customer.email,
          name,
          location: input.author_location ?? null,
        };
      } else {
        if (!input.author_name) throw invalid('author_name', 'required');
        author = {
          customerId: null,
          email: input.author_email ?? null,
          name: input.author_name,
          location: input.author_location ?? null,
        };
      }
      const orderLineId = input.order_line_id
        ? decodeId(ORDER_LINE_PREFIX, input.order_line_id, 'order_line_id')
        : undefined;
      if (
        input.is_verified_purchase === true &&
        !orderLineId &&
        input.import_mode !== 'historical'
      ) {
        // BR-F14-43: staff may mark a review verified only with an order line or a historical import.
        throw invalid('is_verified_purchase', 'needs_order_line_or_historical_import');
      }
      const row = await createReview(context, settings, {
        productId: product.id,
        variantId,
        rating: input.rating,
        title: normalizeText(input.title),
        body: normalizeText(input.body),
        locale: input.locale,
        channelId: null,
        author,
        ...(orderLineId === undefined ? {} : { orderLineId }),
        source: input.source ?? 'admin',
        status: input.status ?? 'published',
        verifiedHistorical:
          input.import_mode === 'historical' && input.is_verified_purchase === true,
        ...(input.published_at ? { publishedAt: new Date(input.published_at) } : {}),
      });
      await writeAudit(deps.audit, context, {
        operation: 'review.create',
        action: 'create',
        resource: { type: 'product_review', id: row.id, display: rev(row.id) },
        after: { status: row.status, rating: row.rating, product_id: row.product_id },
      });
      return adminView(row);
    }) satisfies OperationHandler<typeof reviewCreate>,

    update: (async (input, context) => {
      const environmentId = environmentOf(context).id;
      const settings = await loadReviewSettings(environmentId);
      const row = await findReview(environmentId, input.id, { lock: true });
      if (input.expected_version !== undefined && input.expected_version !== row.version) {
        throw new ApiError({ code: 'CONFLICT', details: { current_version: row.version } });
      }
      const patch: Partial<typeof schema.productReview.$inferInsert> = {};
      if (input.title !== undefined) patch.title = normalizeText(input.title);
      if (input.body !== undefined) {
        patch.body = normalizeText(input.body);
        patch.content_hash = contentHash(patch.body);
      }
      if (input.rating !== undefined) patch.rating = input.rating;
      if (input.locale !== undefined) patch.locale = input.locale;
      if (input.author_name !== undefined) patch.author_name = input.author_name;
      if (input.is_featured !== undefined) patch.is_featured = input.is_featured;
      if (input.is_incentivized !== undefined) patch.is_incentivized = input.is_incentivized;
      const fields = (
        [
          'title',
          'body',
          'rating',
          'locale',
          'author_name',
          'is_featured',
          'is_incentivized',
        ] as const
      ).filter((field) => patch[field] !== undefined && patch[field] !== row[field]);
      if (fields.length === 0) return adminView(row);
      const after = await transition(context, row, patch, settings);
      const changes = Object.fromEntries(
        fields.map((field): [string, [unknown, unknown]] => [field, [row[field], after[field]]]),
      );
      await writeAudit(deps.audit, context, {
        operation: 'review.update',
        action: 'update',
        resource: { type: 'product_review', id: row.id, display: rev(row.id) },
        before: Object.fromEntries(fields.map((field) => [field, row[field]])),
        after: Object.fromEntries(fields.map((field) => [field, after[field]])),
      });
      await emit(context, 'review.updated', after.id, await eventData(after), changes);
      return adminView(after);
    }) satisfies OperationHandler<typeof reviewUpdate>,

    moderate: (async (input, context) => {
      const environmentId = environmentOf(context).id;
      const settings = await loadReviewSettings(environmentId);
      const row = await findReview(environmentId, input.id, { lock: true });
      const after = await moderateOne(context, row, input.action, settings, {
        reason: input.reason,
        note: input.note,
        notify: input.notify_author ?? false,
      });
      return adminView(after);
    }) satisfies OperationHandler<typeof reviewModerate>,

    bulkModerate: (async (input, context) => {
      const environmentId = environmentOf(context).id;
      const settings = await loadReviewSettings(environmentId);
      let updated = 0;
      const errors: { id: string; code: string }[] = [];
      for (const ref of input.ids) {
        try {
          // A savepoint per review: one refusal does not undo the others.
          await db.transaction(async () => {
            const row = await findReview(environmentId, ref, { lock: true });
            await moderateOne(context, row, input.action, settings, {
              reason: input.reason,
              note: input.note,
              notify: input.notify_author ?? false,
            });
          });
          updated += 1;
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          errors.push({ id: ref, code: error.items[0]?.code ?? 'INVALID' });
        }
      }
      return { updated, errors };
    }) satisfies OperationHandler<typeof reviewBulkModerate>,

    replyUpsert: (async (input, context) => {
      const environmentId = environmentOf(context).id;
      const row = await findReview(environmentId, input.review_id, {
        lock: true,
        field: 'review_id',
      });
      const [existing] = await db
        .select()
        .from(schema.reviewReply)
        .where(eq(schema.reviewReply.review_id, row.id))
        .limit(1);
      const isPublic = input.is_public ?? existing?.is_public ?? true;
      const now = deps.now();
      const actor = context.principal.actor;
      const authorName =
        input.author_display_name ??
        existing?.author_display_name ??
        (await storeTeamName(context));
      const notify = isPublic && (input.notify_customer ?? false);
      const values = {
        body: input.body,
        author_display_name: authorName,
        is_public: isPublic,
        // BR-F14-45: editing keeps the first publication time.
        published_at: existing?.published_at ?? (isPublic ? now : null),
        ...(notify ? { customer_notified_at: now } : {}),
        updated_by_type: actor.type,
        updated_by_id: actor.id,
      };
      const [reply] = existing
        ? await db
            .update(schema.reviewReply)
            .set({ ...values, version: existing.version + 1 })
            .where(eq(schema.reviewReply.id, existing.id))
            .returning()
        : await db
            .insert(schema.reviewReply)
            .values({
              review_id: row.id,
              ...values,
              created_by_type: actor.type,
              created_by_id: actor.id,
            })
            .returning();
      if (!reply) throw new Error('review_reply upsert');
      await writeAudit(deps.audit, context, {
        operation: 'review.reply_upsert',
        action: existing ? 'update' : 'create',
        resource: {
          type: 'review_reply',
          id: reply.id,
          parent: { type: 'product_review', id: row.id },
        },
        before: existing ? { body: existing.body, is_public: existing.is_public } : null,
        after: { body: reply.body, is_public: reply.is_public },
      });
      if (reply.is_public) {
        await emit(context, 'review.replied', row.id, {
          review_id: rev(row.id),
          product_id: encodePublicId('prd', row.product_id),
          customer_id: row.customer_id ? encodePublicId('cus', row.customer_id) : null,
          reply: reply.body,
          notify_customer: notify,
        });
      }
      return {
        review_id: rev(row.id),
        body: reply.body,
        author_display_name: reply.author_display_name,
        is_public: reply.is_public,
        published_at: iso(reply.published_at),
      };
    }) satisfies OperationHandler<typeof reviewReplyUpsert>,

    replyDelete: (async (input, context) => {
      const environmentId = environmentOf(context).id;
      const row = await findReview(environmentId, input.review_id, { field: 'review_id' });
      const deleted = await db
        .delete(schema.reviewReply)
        .where(eq(schema.reviewReply.review_id, row.id))
        .returning();
      const reply = deleted[0];
      if (!reply) return { deleted: false };
      await writeAudit(deps.audit, context, {
        operation: 'review.reply_delete',
        action: 'delete',
        resource: {
          type: 'review_reply',
          id: reply.id,
          parent: { type: 'product_review', id: row.id },
        },
        before: { body: reply.body, is_public: reply.is_public },
      });
      await emit(context, 'review.updated', row.id, await eventData(row), {
        reply: [reply.body, null],
      });
      return { deleted: true };
    }) satisfies OperationHandler<typeof reviewReplyDelete>,

    delete: (async (input, context) => {
      const environmentId = environmentOf(context).id;
      const settings = await loadReviewSettings(environmentId);
      const row = await findReview(environmentId, input.id, { lock: true });
      await softDelete(context, row, settings);
      await writeAudit(deps.audit, context, {
        operation: 'review.delete',
        action: 'delete',
        resource: { type: 'product_review', id: row.id, display: rev(row.id) },
        before: { status: row.status, rating: row.rating },
      });
      return { deleted: true };
    }) satisfies OperationHandler<typeof reviewDelete>,

    reportsList: (async (input, context) => {
      const environmentId = environmentOf(context).id;
      const conditions = [eq(schema.reviewReport.environment_id, environmentId)];
      if (input.status) conditions.push(eq(schema.reviewReport.status, input.status));
      if (input.reason?.length) {
        conditions.push(inArray(schema.reviewReport.reason, input.reason));
      }
      if (input.review_id) {
        conditions.push(
          eq(schema.reviewReport.review_id, decodeId('rev', input.review_id, 'review_id')),
        );
      }
      const after = input.after ? decodePublicId('rrp', input.after) : undefined;
      if (after) conditions.push(sql`${schema.reviewReport.id} < ${after}::uuid`);
      const rows = await db
        .select()
        .from(schema.reviewReport)
        .where(and(...conditions))
        .orderBy(sql`${schema.reviewReport.id} desc`)
        .limit(input.first + 1);
      const pageRows = rows.slice(0, input.first);
      const reviews = await reportedReviews(pageRows);
      const items = pageRows.map((row) => presentReport(row, reviews));
      return {
        items,
        page_info: {
          has_next_page: rows.length > input.first,
          has_previous_page: after !== undefined,
          start_cursor: items[0]?.id ?? null,
          end_cursor: items.at(-1)?.id ?? null,
        },
      };
    }) satisfies OperationHandler<typeof reviewReportsList>,

    reportResolve: (async (input, context) => {
      const environmentId = environmentOf(context).id;
      const settings = await loadReviewSettings(environmentId);
      const ids = input.report_ids.map((ref) => decodeId('rrp', ref, 'report_ids'));
      const reports = await db
        .select()
        .from(schema.reviewReport)
        .where(
          and(
            eq(schema.reviewReport.environment_id, environmentId),
            inArray(schema.reviewReport.id, ids),
          ),
        )
        .for('update');
      if (reports.length !== ids.length) throw notFound('report_ids');
      const actor = context.principal.actor;
      const status = input.action === 'dismiss' ? 'dismissed' : 'upheld';
      const resolved = await db
        .update(schema.reviewReport)
        .set({
          status,
          resolved_by_type: actor.type,
          resolved_by_id: actor.id,
          resolved_at: deps.now(),
        })
        .where(inArray(schema.reviewReport.id, ids))
        .returning();
      for (const reviewId of new Set(reports.map((report) => report.review_id))) {
        const [review] = await db
          .select()
          .from(schema.productReview)
          .where(eq(schema.productReview.id, reviewId))
          .for('update');
        if (!review || review.deleted_at !== null) continue;
        const open = await openReports(review.id);
        if (input.action === 'uphold' && review.status !== 'rejected') {
          await transition(
            context,
            review,
            {
              status: 'rejected',
              moderation_reason: 'reported',
              report_count: open,
              moderated_by_type: actor.type,
              moderated_by_id: actor.id,
              moderated_at: deps.now(),
            },
            settings,
            { reason: 'reported' },
          );
        } else if (
          input.action === 'dismiss' &&
          open === 0 &&
          review.status === 'pending' &&
          review.moderation_reason === 'reported'
        ) {
          // A review hidden by reports is published again when none stay open.
          await transition(
            context,
            review,
            { status: 'published', moderation_reason: null, report_count: 0 },
            settings,
          );
        } else {
          await db
            .update(schema.productReview)
            .set({ report_count: open })
            .where(eq(schema.productReview.id, review.id));
        }
      }
      await writeAudit(deps.audit, context, {
        operation: 'review.report_resolve',
        action: 'update',
        resource: { type: 'review_report', id: ids[0] ?? '' },
        context: { action: input.action, report_ids: input.report_ids },
      });
      const reviews = await reportedReviews(resolved);
      return { items: resolved.map((row) => presentReport(row, reviews)) };
    }) satisfies OperationHandler<typeof reviewReportResolve>,

    summaryGet: (async (input, context) => {
      const environmentId = environmentOf(context).id;
      const ids = input.product_ids.map((ref) => decodeId('prd', ref, 'product_ids'));
      const rows = await summariesOf(environmentId, ids);
      return { items: ids.map((id) => presentSummary(id, rows.get(id))) };
    }) satisfies OperationHandler<typeof productRatingSummaryGet>,

    summaryRecompute: (async (input, context) => {
      const environmentId = environmentOf(context).id;
      if (!input.product_id && !input.all) throw invalid('product_id', 'required');
      const settings = await loadReviewSettings(environmentId);
      let productIds: string[];
      if (input.product_id) {
        productIds = [(await productOf(environmentId, input.product_id, 'product_id')).id];
      } else {
        const rows = await db.execute<{ product_id: string }>(sql`
          select distinct product_id::text from product_review
           where environment_id = ${environmentId}::uuid
          union
          select product_id::text from product_rating_summary
           where environment_id = ${environmentId}::uuid`);
        productIds = rows.rows.map((row) => row.product_id);
      }
      let recomputed = 0;
      for (const productId of productIds) {
        if (await recompute(context, environmentId, productId, summaryDeps(settings))) {
          recomputed += 1;
        }
      }
      await writeAudit(deps.audit, context, {
        operation: 'product_rating_summary.recompute',
        action: 'execute',
        resource: { type: 'environment', id: environmentId },
        context: { products: productIds.length, recomputed },
      });
      return { recomputed };
    }) satisfies OperationHandler<typeof productRatingSummaryRecompute>,
  };

  async function openReports(reviewId: string): Promise<number> {
    const rows = await db.execute<{ count: string }>(sql`
      select count(*)::text as count from review_report
       where review_id = ${reviewId}::uuid and status = 'open'`);
    return Number(rows.rows[0]?.count ?? 0);
  }

  async function softDelete(
    context: OperationContext,
    row: ReviewRow,
    settings: LoadedReviewSettings,
  ): Promise<void> {
    const now = deps.now();
    const [after] = await db
      .update(schema.productReview)
      .set({ deleted_at: now, updated_at: now, version: row.version + 1 })
      .where(eq(schema.productReview.id, row.id))
      .returning();
    if (!after) throw new Error('product_review delete');
    const before: SummaryState = stateOf(row);
    await applyDelta(
      context,
      environmentOf(context).id,
      row.product_id,
      before,
      null,
      summaryDeps(settings),
    );
    await emit(context, 'review.deleted', row.id, {
      id: rev(row.id),
      product_id: encodePublicId('prd', row.product_id),
    });
  }
}

/**
 * The §5.16 default signature: the store name from F05's settings (C-27). The " team" suffix of the
 * spec is shopper-facing text, so it waits for F26 server-side message rendering.
 */
async function storeTeamName(context: OperationContext): Promise<string> {
  const environment = environmentOf(context);
  const name = await storeDisplayName(environment.id);
  if (name === null) throw invalid('author_display_name', 'required');
  return name;
}

function asCustomerOr(context: OperationContext, customerId: string | null): OperationContext {
  return customerId ? asCustomer(context, customerId) : context;
}

function encodeOffset(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset })).toString('base64url');
}

function decodeOffset(cursor: string): number {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as { o?: unknown };
    if (typeof parsed.o === 'number' && Number.isInteger(parsed.o) && parsed.o >= 0)
      return parsed.o;
  } catch {
    // fall through
  }
  throw new ApiError({ code: 'INVALID_CURSOR', field: 'after' });
}
