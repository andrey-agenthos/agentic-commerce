import { decodePublicId, type EventEnvelope } from '@commerce/contracts';
import { db, newId, runInScope, sql } from '@commerce/db';
import type { ConsumerDefinition } from '@commerce/events';

/**
 * F22 §8.13 posting, the part B1A.1 needs: `order.created` posts a `placed` ledger row per line,
 * `order.cancelled` a `cancelled` row for the cancelled units, and each new ledger row is added
 * to `analytics_daily_product` (units, orders, sales) on the store-local date. A ledger row is
 * unique per (event, line, kind), so a redelivered event adds nothing twice.
 */

type Money = { net: string; gross: string };
type SnapshotLine = {
  id: string;
  variant_id: string | null;
  product_id: string | null;
  sku: string | null;
  quantity: number;
  quantity_cancelled: number;
  undiscounted_unit_price: Money;
  unit_price: Money;
  total_price: Money;
  is_gift: boolean;
  is_gift_card: boolean;
  bundle_parent_line_id: string | null;
};
type OrderSnapshot = {
  id: string;
  channel: { id: string };
  currency: string;
  placed_at: string | null;
  lines: SnapshotLine[];
};

const ONE = 10_000n;
const units = (value: string): bigint => {
  const [whole = '0', fraction = ''] = value.replace('-', '').split('.');
  const amount = BigInt(whole) * ONE + BigInt((fraction + '0000').slice(0, 4));
  return value.startsWith('-') ? -amount : amount;
};
const decimal = (value: bigint): string => {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const text = `${(abs / ONE).toString()}.${(abs % ONE).toString().padStart(4, '0')}`;
  return negative ? `-${text}` : text;
};

/** The ledger figures of `quantity` units of a line (§5.2.3), signed by `sign`. */
export function lineFigures(line: SnapshotLine, quantity: number, sign: 1 | -1) {
  const share = (total: bigint) =>
    line.quantity === 0 ? 0n : (total * BigInt(quantity)) / BigInt(line.quantity);
  const gross = units(line.undiscounted_unit_price.net) * BigInt(quantity);
  const net = share(units(line.total_price.net));
  const totalGross = share(units(line.total_price.gross));
  if (sign === 1) {
    return {
      quantity,
      gross_sales: decimal(gross),
      discounts: decimal(gross - net),
      returns: '0.0000',
      net_sales: decimal(net),
      taxes: decimal(totalGross - net),
      total_sales: decimal(totalGross),
    };
  }
  return {
    quantity: -quantity,
    gross_sales: '0.0000',
    discounts: '0.0000',
    returns: decimal(net),
    net_sales: decimal(-net),
    taxes: decimal(-(totalGross - net)),
    total_sales: decimal(-totalGross),
  };
}

async function post(
  envelope: EventEnvelope,
  order: OrderSnapshot,
  kind: 'placed' | 'cancelled',
): Promise<void> {
  const orderId = decodePublicId('ord', order.id);
  const channelId = decodePublicId('chn', order.channel.id);
  if (!orderId || !channelId) return;
  const placedAt = order.placed_at ?? envelope.occurred_at;
  let counted = false;
  for (const line of order.lines) {
    const productId = line.product_id ? decodePublicId('prd', line.product_id) : undefined;
    if (!productId) continue;
    const quantity = kind === 'placed' ? line.quantity : line.quantity_cancelled;
    if (quantity <= 0) continue;
    const variantId = line.variant_id ? (decodePublicId('var', line.variant_id) ?? null) : null;
    const figures = lineFigures(line, quantity, kind === 'placed' ? 1 : -1);
    const inserted = await db.execute<{ local_date: string }>(sql`
      insert into analytics_sales_ledger (
        id, environment_id, kind, occurred_at, local_date, order_local_date, order_id, order_line_id,
        source_ref_type, source_event_id, channel_id, currency, variant_id, product_id, sku,
        is_gift_card, is_free_gift, bundle_parent_line_id, quantity, gross_sales, discounts,
        returns, net_sales, taxes, total_sales)
      select ${newId()}::uuid, ${envelope.environment_id}::uuid, ${kind}, ${envelope.occurred_at}::timestamptz,
             (${envelope.occurred_at}::timestamptz at time zone tz.name)::date,
             (${placedAt}::timestamptz at time zone tz.name)::date,
             ${orderId}::uuid, ${decodePublicId('orl', line.id) ?? null}::uuid,
             ${kind === 'placed' ? 'order' : 'cancellation'}, ${envelope.id}::uuid, ${channelId}::uuid,
             ${order.currency}, ${variantId}::uuid, ${productId}::uuid, ${line.sku},
             ${line.is_gift_card}, ${line.is_gift},
             ${line.bundle_parent_line_id ? (decodePublicId('orl', line.bundle_parent_line_id) ?? null) : null}::uuid,
             ${figures.quantity}, ${figures.gross_sales}, ${figures.discounts}, ${figures.returns},
             ${figures.net_sales}, ${figures.taxes}, ${figures.total_sales}
        from (select coalesce(
                (select timezone from store_settings where environment_id = ${envelope.environment_id}::uuid),
                'UTC') as name) tz
      on conflict do nothing
      returning local_date::text`);
    const localDate = inserted.rows[0]?.local_date;
    if (!localDate) continue;
    const orders = kind === 'placed' && !counted ? 1 : 0;
    counted = true;
    await db.execute(sql`
      insert into analytics_daily_product (
        id, environment_id, local_date, channel_id, product_id, variant_id, currency, orders_count,
        units_sold, gross_sales, discounts, returns, net_sales)
      values (${newId()}::uuid, ${envelope.environment_id}::uuid, ${localDate}::date, ${channelId}::uuid,
              ${productId}::uuid, ${variantId}::uuid, ${order.currency}, ${orders},
              ${figures.quantity}, ${figures.gross_sales}, ${figures.discounts}, ${figures.returns},
              ${figures.net_sales})
      on conflict (environment_id, local_date, channel_id, product_id,
                   coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid))
      do update set
        orders_count = analytics_daily_product.orders_count + excluded.orders_count,
        units_sold = analytics_daily_product.units_sold + excluded.units_sold,
        gross_sales = analytics_daily_product.gross_sales + excluded.gross_sales,
        discounts = analytics_daily_product.discounts + excluded.discounts,
        returns = analytics_daily_product.returns + excluded.returns,
        net_sales = analytics_daily_product.net_sales + excluded.net_sales,
        computed_at = now()`);
  }
}

export const analyticsSalesConsumer: ConsumerDefinition = {
  key: 'analytics',
  types: ['order.created', 'order.cancelled'],
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment' || envelope.is_test) return;
    const order = envelope.data as OrderSnapshot | null;
    if (!order?.lines) return;
    await runInScope(scope, () =>
      post(envelope, order, envelope.type === 'order.created' ? 'placed' : 'cancelled'),
    );
  },
};
