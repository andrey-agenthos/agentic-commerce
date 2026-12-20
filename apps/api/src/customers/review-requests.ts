import { createHash, randomBytes } from 'node:crypto';
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  orderGet,
  renderUrlTemplate,
} from '@commerce/contracts';
import { and, db, eq, inArray, or, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import { jobContext } from '../checkout/auto-complete.js';
import type { OperationContext, OperationHandlers } from '../gateway/handlers.js';
import { invoke } from '../gateway/invoke.js';
import type { CustomerDependencies } from './ports.js';
import { loadReviewSettings, type LoadedReviewSettings } from './review-settings.js';

// F14 §8.15 review requests (slice F14.14). The F18 events schedule a row per fulfillment (worker
// consumer `reviews`); this job sends the due ones: it reads the order through F18 `order.get`,
// picks the products to review, stores the hash of a fresh token and emits `review.request_due`.

export const REVIEW_REQUESTS_JOB = 'customers.review_requests';
const DAY_MS = 86_400_000;
const SEND_HOUR_UTC = 10;

type Row = schema.ReviewRequestRow;
type Order = Awaited<ReturnType<typeof readOrder>>;
type Environment = { id: string; organization_id: string; store_id: string; type: string };

export const hashReviewToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** §8.15: `base_at` + the delay (or the fallback after fulfilment) days, at 10:00 UTC. */
export function reviewRequestDueAt(
  row: Pick<Row, 'basis' | 'base_at'>,
  settings: Pick<
    LoadedReviewSettings,
    'request_delay_days' | 'request_fallback_days_after_fulfilled'
  >,
): Date {
  const days =
    row.basis === 'delivered'
      ? settings.request_delay_days
      : settings.request_fallback_days_after_fulfilled;
  const base = new Date(row.base_at);
  const day = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate());
  return new Date(day + days * DAY_MS + SEND_HOUR_UTC * 3_600_000);
}

function readOrder(handlers: OperationHandlers, orderId: string, context: OperationContext) {
  return invoke(handlers, orderGet, { id: encodePublicId('ord', orderId) }, context);
}

/** Every environment with scheduled rows, each sent in its own scope. */
export async function reviewRequestsTick(
  handlers: OperationHandlers,
  deps: CustomerDependencies,
): Promise<number> {
  const environments = await runCrossEnv('review_request_scan', async () => {
    const found = await db.execute<Environment>(sql`
      select distinct e.id, e.organization_id, e.store_id, e.type
        from review_request r join environment e on e.id = r.environment_id
       where r.status = 'scheduled'`);
    return found.rows;
  });
  let sent = 0;
  for (const environment of environments) {
    sent += await runInScope(
      {
        kind: 'environment',
        organizationId: environment.organization_id,
        environmentId: environment.id,
      },
      () => sendDue(handlers, deps, environment),
    );
  }
  return sent;
}

async function sendDue(
  handlers: OperationHandlers,
  deps: CustomerDependencies,
  environment: Environment,
): Promise<number> {
  const now = deps.now();
  const settings = await loadReviewSettings(environment.id);
  const rows = await db
    .select()
    .from(schema.reviewRequest)
    .where(eq(schema.reviewRequest.status, 'scheduled'))
    .orderBy(schema.reviewRequest.base_at)
    .limit(500);
  let sent = 0;
  for (const row of rows) {
    if (reviewRequestDueAt(row, settings) > now) continue;
    const done = await db.transaction(() =>
      sendOne(handlers, deps, environment, settings, row, now),
    );
    if (done) sent += 1;
  }
  return sent;
}

async function skip(row: Row, reason: string) {
  await db
    .update(schema.reviewRequest)
    .set({ status: 'skipped', skip_reason: reason })
    .where(eq(schema.reviewRequest.id, row.id));
  return false;
}

/** §8.15 line choice: in the fulfillment, reviewable, not returned, not reviewed yet. */
async function chooseLines(
  deps: CustomerDependencies,
  environmentId: string,
  order: Order,
  row: Row,
  max: number,
) {
  const fulfillment = order.fulfillments.find(
    (entry) => entry.id === encodePublicId('ful', row.fulfillment_id),
  );
  if (!fulfillment) return [];
  const inFulfillment = new Set(fulfillment.lines.map((line) => line.order_line_id));
  const lines = order.lines.filter(
    (line) =>
      inFulfillment.has(line.id) &&
      line.product_id !== null &&
      !line.is_gift_card &&
      line.product_type_kind !== 'gift_card' &&
      line.quantity_returned < line.quantity,
  );
  const productIds = [...new Set(lines.map((line) => line.product_id ?? ''))]
    .map((id) => decode('prd', id))
    .filter((id): id is string => id !== undefined);
  const products = await deps.reviewCatalog.products(environmentId, productIds);
  const reviewed = new Set(
    productIds.length === 0
      ? []
      : (
          await db
            .select({ product_id: schema.productReview.product_id })
            .from(schema.productReview)
            .where(
              and(
                inArray(schema.productReview.product_id, productIds),
                or(
                  row.customer_id === null
                    ? sql`false`
                    : eq(schema.productReview.customer_id, row.customer_id),
                  row.email === null
                    ? sql`false`
                    : sql`${schema.productReview.author_email} = ${row.email}`,
                ),
              ),
            )
        ).map((entry) => entry.product_id),
  );
  const chosen = new Map<string, { line: Order['lines'][number]; product: string; name: string }>();
  const byPrice = [...lines].sort(
    (a, b) => Number(b.unit_price.gross) - Number(a.unit_price.gross),
  );
  for (const line of byPrice) {
    const product = decode('prd', line.product_id ?? '');
    if (!product || chosen.has(product) || reviewed.has(product)) continue;
    const found = products.get(product);
    if (!found?.published) continue;
    chosen.set(product, { line, product, name: found.name });
    if (chosen.size >= max) break;
  }
  return [...chosen.values()].map((entry) => ({
    ...entry,
    slug: products.get(entry.product)?.slug ?? '',
  }));
}

const decode = (prefix: string, id: string) => decodePublicId(prefix, id);

async function sendOne(
  handlers: OperationHandlers,
  deps: CustomerDependencies,
  environment: Environment,
  settings: LoadedReviewSettings,
  row: Row,
  now: Date,
): Promise<boolean> {
  if (!settings.request_enabled) return skip(row, 'disabled');
  const context = jobContext(environment);
  let order: Order;
  try {
    order = await readOrder(handlers, row.order_id, context);
  } catch (error) {
    if (error instanceof ApiError && error.items[0]?.code === 'NOT_FOUND')
      return skip(row, 'order_missing');
    throw error;
  }
  if (order.status === 'cancelled') return skip(row, 'order_cancelled');
  const author = {
    ...row,
    customer_id: order.customer?.id ? (decode('cus', order.customer.id) ?? null) : null,
    email: order.customer_email,
  };
  const chosen = await chooseLines(
    deps,
    environment.id,
    order,
    author,
    settings.request_max_products,
  );
  if (chosen.length === 0) return skip(row, 'nothing_to_review');
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + settings.request_token_ttl_days * DAY_MS);
  const orderLines = Object.fromEntries(
    chosen.map((entry) => [entry.product, decode('orl', entry.line.id) ?? '']),
  );
  await db
    .update(schema.reviewRequest)
    .set({
      status: 'sent',
      sent_at: now,
      customer_id: author.customer_id,
      email: author.email,
      token_hash: hashReviewToken(token),
      token_expires_at: expiresAt,
      product_ids: chosen.map((entry) => entry.product),
      order_lines: orderLines,
    })
    .where(eq(schema.reviewRequest.id, row.id));
  const links = await deps.references.channelLinks(order.channel.id);
  const template = links?.templates['review_request'];
  const reviewUrl = (product: string, slug: string) => {
    if (!links || template === undefined) return null;
    const rendered = renderUrlTemplate(
      'review_request',
      template,
      {
        baseUrl: links.baseUrl,
        channelSlug: links.slug,
        locale: order.customer_locale,
        values: {
          product_slug: slug,
          product_id: encodePublicId('prd', product),
          order_token: order.public_token,
          order_number: order.number ?? '',
        },
      },
      { production: environment.type === 'production' },
    );
    if (!rendered.ok) return null;
    const url = new URL(rendered.url);
    url.searchParams.set('review_token', token);
    return url.toString();
  };
  await emit(context, 'review.request_due', row.order_id, {
    order_id: order.id,
    order_number: order.number,
    fulfillment_id: encodePublicId('ful', row.fulfillment_id),
    customer_id: order.customer?.id ?? null,
    email: order.customer_email,
    locale: order.customer_locale,
    channel_id: order.channel.id,
    products: chosen.map((entry) => ({
      product_id: encodePublicId('prd', entry.product),
      variant_id: entry.line.variant_id,
      order_line_id: entry.line.id,
      name: entry.line.translated_product_name ?? entry.line.product_name,
      review_url: reviewUrl(entry.product, entry.slug),
    })),
    review_token: token,
    expires_at: expiresAt.toISOString(),
  });
  return true;
}
