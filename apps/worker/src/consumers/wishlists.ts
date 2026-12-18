import { decodePublicId, encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { db, runInScope, sql } from '@commerce/db';
import { emitEvent, type ConsumerDefinition } from '@commerce/events';

/**
 * F14 §8.11 price-drop detection for wishlists (slice F14.11). A price change of a variant in a
 * channel checks the items of registered customers' wishlists in that channel: the variant itself,
 * and product-level items when the variant is now the product's cheapest. An item alerts when the
 * price is at least `price_drop_threshold_percent` below its reference (the price when added, or
 * the price of the last alert when lower), at most once per `price_drop_cooldown_days`.
 */

type Item = {
  id: string;
  wishlist_id: string;
  customer_id: string;
  product_id: string;
  variant_id: string | null;
  added_price_amount: string | null;
  last_price_alert_amount: string | null;
  last_price_alert_at: Date | null;
  lowest_seen_price_amount: string | null;
};

/** The price drop in percent, one decimal (`5.5`), or null when there is no drop. */
export function dropPercent(reference: string, price: string): string | null {
  const ref = Number(reference);
  const now = Number(price);
  if (!(ref > 0) || !(now < ref)) return null;
  return (Math.round(((ref - now) / ref) * 1000) / 10).toString();
}

export async function detectPriceDrops(envelope: EventEnvelope, now = new Date()): Promise<number> {
  const data = (envelope.data ?? {}) as Record<string, unknown>;
  const variantId = decodePublicId('var', String(data['variant_id']));
  const productId = decodePublicId('prd', String(data['product_id']));
  const channelId = decodePublicId('chn', String(data['channel_id']));
  const raw = data['new_effective_price'] ?? data['new_price'];
  if (!variantId || !productId || !channelId || typeof raw !== 'string') return 0;
  const currency = String(data['currency']);
  const [settings] = (
    await db.execute<{ threshold: string; cooldown: number }>(sql`
      select coalesce((select price_drop_threshold_percent from customer_account_settings), 5)::text as threshold,
             coalesce((select price_drop_cooldown_days from customer_account_settings), 7)::int as cooldown`)
  ).rows;
  const threshold = Number(settings?.threshold ?? '5');
  const cooldownMs = (settings?.cooldown ?? 7) * 86_400_000;
  // The cheapest effective price of the product in the channel, for product-level items.
  const [cheapest] = (
    await db.execute<{ price: string | null }>(sql`
      select min(coalesce(vcl.discounted_price_amount, vcl.price_amount))::text as price
      from variant_channel_listing vcl join product_variant v on v.id = vcl.variant_id
      where v.product_id = ${productId} and vcl.channel_id = ${channelId} and v.deleted_at is null`)
  ).rows;
  const floor = cheapest?.price ?? null;
  const isCheapest = floor !== null && Number(raw) <= Number(floor);
  const items = await db.execute<Item>(sql`
    select i.id, i.wishlist_id, w.customer_id, i.product_id, i.variant_id,
           i.added_price_amount::text as added_price_amount,
           i.last_price_alert_amount::text as last_price_alert_amount,
           i.last_price_alert_at, i.lowest_seen_price_amount::text as lowest_seen_price_amount
    from wishlist_item i join wishlist w on w.id = i.wishlist_id
    where w.channel_id = ${channelId} and w.customer_id is not null
      and (i.variant_id = ${variantId}
           or (${isCheapest} and i.variant_id is null and i.product_id = ${productId}))
    order by i.id
    limit 1000`);
  let alerts = 0;
  for (const item of items.rows) {
    const references = [item.added_price_amount, item.last_price_alert_amount].filter(
      (value): value is string => value !== null,
    );
    if (references.length === 0) continue;
    const reference = references.reduce((a, b) => (Number(b) < Number(a) ? b : a));
    const lowest =
      item.lowest_seen_price_amount === null || Number(raw) < Number(item.lowest_seen_price_amount)
        ? raw
        : item.lowest_seen_price_amount;
    const percent = dropPercent(reference, raw);
    const cooled =
      item.last_price_alert_at === null ||
      now.getTime() - new Date(item.last_price_alert_at).getTime() >= cooldownMs;
    if (percent === null || Number(percent) < threshold || !cooled) {
      await db.execute(
        sql`update wishlist_item set lowest_seen_price_amount = ${lowest} where id = ${item.id}`,
      );
      continue;
    }
    await db.execute(sql`
      update wishlist_item set last_price_alert_at = ${now}, last_price_alert_amount = ${raw},
        lowest_seen_price_amount = ${lowest}
      where id = ${item.id}`);
    await emitEvent({
      type: 'wishlist.item_price_dropped',
      subject: { id: item.wishlist_id },
      data: {
        wishlist_id: encodePublicId('wsl', item.wishlist_id),
        customer_id: encodePublicId('cus', item.customer_id),
        channel_id: encodePublicId('chn', channelId),
        product_id: encodePublicId('prd', item.product_id),
        variant_id: item.variant_id ? encodePublicId('var', item.variant_id) : null,
        reference_price: Number(reference).toFixed(2),
        new_price: Number(raw).toFixed(2),
        currency,
        drop_percent: percent,
      },
      actor: { type: 'system', id: null },
      ...(envelope.correlation_id ? { correlationId: envelope.correlation_id } : {}),
      causationId: envelope.id,
    });
    alerts += 1;
  }
  return alerts;
}

export const wishlistPriceDropConsumer: ConsumerDefinition = {
  key: 'wishlist_alerts',
  types: ['variant.price_changed'],
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment') return;
    await runInScope(scope, () => detectPriceDrops(envelope));
  },
};
