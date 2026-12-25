import { createHash } from 'node:crypto';
import { decodePublicId, type EventEnvelope } from '@commerce/contracts';
import { db, runInScope, sql, type schema } from '@commerce/db';
import type { ConsumerDefinition } from '@commerce/events';

// The F11 consumer (`recommendations`, F04 §9.9.3): product changes queue relation rule runs
// (F11.4) and F18 order events keep the order baskets of co-purchase mining (F11.6).

/** Products of one queued run. */
const RUN_PRODUCTS = 500;

/**
 * F11 §8.3.2 incremental rule materialization (slice F11.4): a changed product gets a queued run of
 * every active relation rule, merged into a run already queued for other products (≤ 500 per run).
 * The API job `merchandising.rules` runs them, for the product and the sources it is a target of.
 */
const WATCHED = [
  'product.created',
  'product.updated',
  'product.published',
  'product.restored',
  'product.type_changed',
  'product.channel_listing.updated',
  'variant.created',
  'variant.updated',
  'variant.price_changed',
];

/** Changes of the catalogue structure: no product event follows, so the rules run in full. */
const STRUCTURE = [
  'category.moved',
  'category.deleted',
  'attribute.value.updated',
  'attribute.value.deleted',
  'attribute.values_merged',
  'brand.merged',
  'tag.merged',
];
const COLLECTION = 'collection.products_changed';

/** The product an event is about (raw id), or null. */
export function merchandisingProductOf(envelope: EventEnvelope): string | null {
  if (envelope.type.startsWith('product.')) return envelope.subject.id;
  const data = (envelope.data ?? {}) as Record<string, unknown>;
  const productId = data['product_id'];
  return typeof productId === 'string' ? (decodePublicId('prd', productId) ?? null) : null;
}

/** The variant whose base price changed (raw id); a promotion price does not move a bundle's. */
export function repricedVariantOf(envelope: EventEnvelope): string | null {
  if (envelope.type !== 'variant.price_changed') return null;
  const data = envelope.data as {
    variant_id?: string;
    old_price?: string | null;
    new_price?: string | null;
  };
  if (!data.variant_id || data.old_price === data.new_price) return null;
  return decodePublicId('var', data.variant_id) ?? null;
}

/** The active rules an event concerns. */
const ALL_RULES = sql`true`;
/** Rules that read collections: in a selector or as a `same_collection` condition. */
const COLLECTION_RULES = sql`concat(source_selector, target_selector, match_conditions) like '%collection%'`;

/** Queues rule runs for the products; the same statements as `queueProductChanges` of the API. */
export async function queueRuleRuns(
  productIds: readonly string[],
  rules = ALL_RULES,
): Promise<number> {
  const ids = JSON.stringify(productIds);
  const room = RUN_PRODUCTS - productIds.length;
  const merged = await db.execute(sql`
    update relation_rule_run r
       set scope = jsonb_build_object('product_ids', (
             select jsonb_agg(distinct value) from jsonb_array_elements_text(r.scope->'product_ids' || ${ids}::jsonb)))
     where r.status = 'queued' and r.trigger = 'product_change' and r.rule_id is not null
       and jsonb_array_length(r.scope->'product_ids') <= ${room}
       and r.rule_id in (select id from relation_rule where status = 'active' and ${rules})`);
  const inserted = await db.execute(sql`
    insert into relation_rule_run (id, job_type, rule_id, trigger, scope, status, created_by_type)
    select gen_random_uuid(), 'rule_materialization', rr.id, 'product_change',
           jsonb_build_object('product_ids', ${ids}::jsonb), 'queued', 'system'
      from relation_rule rr
     where rr.status = 'active' and ${rules}
       and not exists (select 1 from relation_rule_run q where q.rule_id = rr.id
                         and q.status = 'queued' and q.trigger = 'product_change'
                         and (q.scope->'product_ids' @> ${ids}::jsonb or q.scope @> '{"full": true}'::jsonb))`);
  return (merged.rowCount ?? 0) + (inserted.rowCount ?? 0);
}

/**
 * F11.14 §8.10.2 `bundle_price_sync`: queues the bundles that can contain the variant, merged into
 * a run already queued: the bundle variants with it as a fixed item, and the products with a
 * managed price whose choice groups can offer it (a listed option, a variant of the option product,
 * or any selector). The API job `merchandising.bundle_prices` writes the prices.
 */
export async function queueBundlePrices(variantId: string, productId: string): Promise<boolean> {
  const { rows } = await db.execute<{ variant_ids: string[]; product_ids: string[] }>(sql`
    select array(select distinct c.bundle_variant_id::text from bundle_component c
                  where c.component_variant_id = ${variantId}::uuid) as variant_ids,
           array(select distinct d.product_id::text from bundle_definition d
                   join bundle_choice_group g on g.bundle_product_id = d.product_id
                  where d.price_managed
                    and (${variantId}::uuid = any(g.option_variant_ids)
                         or g.option_product_id = ${productId}::uuid
                         or g.option_source = 'selector')) as product_ids
     where not exists (select 1 from bundle_definition where product_id = ${productId}::uuid)
       and exists (select 1 from bundle_definition where price_managed)`);
  const [found] = rows;
  if (!found || found.variant_ids.length + found.product_ids.length === 0) return false;
  const variants = JSON.stringify(found.variant_ids);
  const products = JSON.stringify(found.product_ids);
  const merged = await db.execute(sql`
    update relation_rule_run r
       set scope = jsonb_build_object(
             'variant_ids', (select coalesce(jsonb_agg(distinct value), '[]')
                               from jsonb_array_elements_text(r.scope->'variant_ids' || ${variants}::jsonb)),
             'product_ids', (select coalesce(jsonb_agg(distinct value), '[]')
                               from jsonb_array_elements_text(r.scope->'product_ids' || ${products}::jsonb)))
     where r.id = (select id from relation_rule_run
                    where job_type = 'bundle_price_sync' and status = 'queued'
                    order by created_at limit 1)
       and r.status = 'queued'`);
  if ((merged.rowCount ?? 0) > 0) return true;
  await db.execute(sql`
    insert into relation_rule_run (id, job_type, trigger, scope, status, created_by_type)
    values (gen_random_uuid(), 'bundle_price_sync', 'product_change',
            jsonb_build_object('variant_ids', ${variants}::jsonb, 'product_ids', ${products}::jsonb),
            'queued', 'system')`);
  return true;
}

/** Queues one full run of every active rule it concerns; a full run already queued covers it. */
export async function queueFullRuleRuns(rules = ALL_RULES): Promise<number> {
  const inserted = await db.execute(sql`
    insert into relation_rule_run (id, job_type, rule_id, trigger, scope, status, created_by_type)
    select gen_random_uuid(), 'rule_materialization', rr.id, 'product_change',
           '{"full": true}'::jsonb, 'queued', 'system'
      from relation_rule rr
     where rr.status = 'active' and ${rules}
       and not exists (select 1 from relation_rule_run q where q.rule_id = rr.id
                         and q.status = 'queued' and q.scope @> '{"full": true}'::jsonb)`);
  return inserted.rowCount ?? 0;
}

/** Members added to or removed from a collection; null when the event lists only some of them. */
export function collectionProductsOf(envelope: EventEnvelope): string[] | null {
  const data = envelope.data as {
    added: string[];
    removed: string[];
    added_count: number;
    removed_count: number;
  };
  const ids = [...new Set([...data.added, ...data.removed])].flatMap(
    (id) => decodePublicId('prd', id) ?? [],
  );
  return data.added_count + data.removed_count > RUN_PRODUCTS ? null : ids;
}

/**
 * F11.6 §8.4.1: F18 order events keep `copurchase_order`, the order facts co-purchase mining
 * builds baskets from (F11 never reads F18 tables). Order snapshot events replace the row's lines
 * when their order version is not older; `order.lines_cancelled`, `order.refunded` and
 * `order.return.completed` add a correction keyed by event id, so a redelivered event changes
 * nothing. Drafts and test orders are not stored. The customer is kept as a hash for merging the
 * orders of one customer (§8.4.1), never as an email.
 */

type SnapshotLine = {
  id: string;
  product_id: string | null;
  product_type_kind: string;
  quantity: number;
  quantity_cancelled: number;
  quantity_returned: number;
  quantity_refunded: number;
  is_gift: boolean;
  is_gift_card: boolean;
  bundle_parent_line_id: string | null;
};
type OrderSnapshot = {
  id: string;
  status: string;
  version: number;
  is_test?: boolean;
  channel?: { id: string } | null;
  customer?: { id: string | null } | null;
  customer_email?: string | null;
  placed_at: string | null;
  lines: SnapshotLine[];
};

const SNAPSHOT_EVENTS = [
  'order.created',
  'order.updated',
  'order.confirmed',
  'order.paid',
  'order.fulfilled',
  'order.cancelled',
  'order.expired',
  'order.reactivated',
] as const;
const CORRECTION_EVENTS = ['order.lines_cancelled', 'order.refunded', 'order.return.completed'];
/** Orders in these states are not baskets (§8.4.1 `status ∉ {draft, cancelled, expired}`). */
const VOID_STATUSES = new Set(['cancelled', 'expired']);

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** The customer's merge key: the customer id, else the normalized email. */
export function customerKey(order: OrderSnapshot): string | null {
  const customerId = order.customer?.id ? decodePublicId('cus', order.customer.id) : undefined;
  if (customerId) return hash(`customer:${customerId}`);
  const email = order.customer_email?.trim().toLowerCase();
  return email ? hash(`email:${email}`) : null;
}

export function basketLines(order: OrderSnapshot): schema.CopurchaseOrderLine[] {
  return order.lines.flatMap((line) => {
    const lineId = decodePublicId('orl', line.id);
    if (!lineId) return [];
    return [
      {
        line_id: lineId,
        product_id: line.product_id ? (decodePublicId('prd', line.product_id) ?? null) : null,
        quantity: line.quantity,
        cancelled: line.quantity_cancelled,
        returned: line.quantity_returned,
        refunded: line.quantity_refunded,
        // §8.4.1: gifts, gift cards and bundle children are not basket items (bundle parents are).
        excluded:
          line.is_gift ||
          line.is_gift_card ||
          line.product_type_kind === 'gift_card' ||
          line.bundle_parent_line_id !== null,
      },
    ];
  });
}

async function storeSnapshot(envelope: EventEnvelope): Promise<boolean> {
  const order = envelope.data as OrderSnapshot | null;
  if (!order?.lines || order.is_test === true || order.status === 'draft') return false;
  const orderId = decodePublicId('ord', order.id);
  if (!orderId) return false;
  const channelId = order.channel?.id ? (decodePublicId('chn', order.channel.id) ?? null) : null;
  const placedAt = order.placed_at ?? envelope.occurred_at;
  const stored = await db.execute(sql`
    insert into copurchase_order (order_id, channel_id, customer_key, placed_at, is_void, lines,
                                  order_version, updated_at)
    values (${orderId}::uuid, ${channelId}::uuid, ${customerKey(order)}, ${placedAt}::timestamptz,
            ${VOID_STATUSES.has(order.status)}, ${JSON.stringify(basketLines(order))}::jsonb,
            ${order.version}, now())
    on conflict (environment_id, order_id) do update set
      channel_id = excluded.channel_id, customer_key = excluded.customer_key,
      placed_at = excluded.placed_at, is_void = excluded.is_void, lines = excluded.lines,
      order_version = excluded.order_version, updated_at = now()
    where copurchase_order.order_version <= excluded.order_version`);
  return (stored.rowCount ?? 0) > 0;
}

type CorrectionData = {
  order_id?: string;
  order?: { id?: string };
  lines?: { order_line_id: string; quantity?: number; is_cancellation?: boolean }[];
  return?: { order_id: string; lines: { order_line_id: string; quantity_received: number }[] };
};

export function correctionOf(
  type: string,
  data: CorrectionData,
): { orderRef: string; correction: schema.CopurchaseOrderCorrection } | null {
  const lines: Record<string, number> = {};
  const add = (ref: string, quantity: number) => {
    const id = decodePublicId('orl', ref);
    if (id && quantity > 0) lines[id] = (lines[id] ?? 0) + quantity;
  };
  if (type === 'order.return.completed') {
    if (!data.return) return null;
    for (const line of data.return.lines) add(line.order_line_id, line.quantity_received);
    return { orderRef: data.return.order_id, correction: { kind: 'returned', lines } };
  }
  const orderRef = type === 'order.refunded' ? data.order?.id : data.order_id;
  if (!orderRef || !data.lines) return null;
  for (const line of data.lines) {
    // A refund of cancelled units is not a return.
    if (type === 'order.refunded' && line.is_cancellation === true) continue;
    add(line.order_line_id, line.quantity ?? 0);
  }
  return {
    orderRef,
    correction: { kind: type === 'order.refunded' ? 'refunded' : 'cancelled', lines },
  };
}

async function storeCorrection(envelope: EventEnvelope): Promise<boolean> {
  const found = correctionOf(envelope.type, envelope.data ?? {});
  if (!found || Object.keys(found.correction.lines).length === 0) return false;
  const orderId = decodePublicId('ord', found.orderRef);
  if (!orderId) return false;
  const entry = JSON.stringify({ [envelope.id]: found.correction });
  // Before the order's snapshot arrives the row holds the correction only (no lines, version -1).
  const stored = await db.execute(sql`
    insert into copurchase_order (order_id, placed_at, corrections, order_version, updated_at)
    values (${orderId}::uuid, ${envelope.occurred_at}::timestamptz, ${entry}::jsonb, -1, now())
    on conflict (environment_id, order_id) do update set
      corrections = copurchase_order.corrections || excluded.corrections, updated_at = now()
    where not (copurchase_order.corrections ? ${envelope.id})`);
  return (stored.rowCount ?? 0) > 0;
}

const ORDER_EVENTS = new Set<string>([...SNAPSHOT_EVENTS, ...CORRECTION_EVENTS]);

export const merchandisingConsumer: ConsumerDefinition = {
  // F04 §9.9.3 catalog: `recommendations` is the F11 consumer.
  key: 'recommendations',
  types: [...WATCHED, ...STRUCTURE, COLLECTION, ...SNAPSHOT_EVENTS, ...CORRECTION_EVENTS],
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment') return;
    if (ORDER_EVENTS.has(envelope.type)) {
      if (envelope.is_test) return;
      await runInScope(scope, () =>
        CORRECTION_EVENTS.includes(envelope.type)
          ? storeCorrection(envelope)
          : storeSnapshot(envelope),
      );
      return;
    }
    if (envelope.type === COLLECTION) {
      const products = collectionProductsOf(envelope);
      if (products?.length === 0) return;
      await runInScope(scope, () =>
        products === null
          ? queueFullRuleRuns(COLLECTION_RULES)
          : queueRuleRuns(products, COLLECTION_RULES),
      );
      return;
    }
    if (STRUCTURE.includes(envelope.type)) {
      // Rules compare values by slug: a new name or color of a value changes nothing.
      if (envelope.type === 'attribute.value.updated' && !('slug' in (envelope.changes ?? {}))) {
        return;
      }
      await runInScope(scope, () => queueFullRuleRuns());
      return;
    }
    const productId = merchandisingProductOf(envelope);
    if (productId === null) return;
    const variantId = repricedVariantOf(envelope);
    await runInScope(scope, async () => {
      await queueRuleRuns([productId]);
      if (variantId !== null) await queueBundlePrices(variantId, productId);
    });
  },
};
