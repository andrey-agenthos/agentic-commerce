import { encodePublicId, PURCHASABLE_STATES } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';

// F10 §8.12 BR-F10-66/67 the debounced transition events (slice F10.11). The recompute job keeps
// `state` current and marks a crossing with `pending_state_since`; once the crossing has lasted
// `availability_event_debounce_seconds` of the channel, `published_state` follows and the event is
// emitted. A state that flaps back inside the window clears the mark, so nothing is published
// (AC-F10-27). Runs inside the environment scope of the recompute job.

const purchasable = (state: string) => (PURCHASABLE_STATES as readonly string[]).includes(state);

/** A crossing that is published after the debounce (else the published state follows silently). */
export const isPublishedCrossing = (state: string, published: string) =>
  purchasable(state) !== purchasable(published) ||
  (state === 'low_stock' && published === 'in_stock');

const SYSTEM = { type: 'system', id: null } as const;

/** Publishes every due crossing of the environment in scope. Returns how many were published. */
export async function publishDueTransitions(limit = 500): Promise<number> {
  // The recompute job stamps `pending_state_since` with the application clock, so the debounce is
  // measured on that clock too: comparing with the database clock fails whenever the two drift
  // apart (a crossing with debounce 0 stayed unpublished while the database clock lagged).
  const now = new Date();
  const due = await db.execute<{
    variant_id: string;
    channel_id: string;
    state: schema.VariantChannelAvailabilityRow['state'];
    published_state: string;
    quantity_sellable: number;
    low_stock_threshold: number | null;
    product_id: string | null;
    sku: string | null;
  }>(sql`
    select a.variant_id, a.channel_id, a.state, a.published_state, a.quantity_sellable,
      a.low_stock_threshold, v.product_id, v.sku::text as sku
    from variant_channel_availability a
    join channel_inventory_settings s on s.channel_id = a.channel_id
    left join product_variant v on v.id = a.variant_id
    where a.pending_state_since is not null
      and a.pending_state_since + make_interval(secs => s.availability_event_debounce_seconds) <= ${now}
    order by a.pending_state_since
    limit ${limit}
    for update of a skip locked`);
  let published = 0;
  for (const row of due.rows) {
    await db
      .update(schema.variantChannelAvailability)
      .set({ published_state: row.state, published_state_at: now, pending_state_since: null })
      .where(
        sql`${schema.variantChannelAvailability.variant_id} = ${row.variant_id}
          and ${schema.variantChannelAvailability.channel_id} = ${row.channel_id}`,
      );
    if (!isPublishedCrossing(row.state, row.published_state)) continue;
    const base = {
      variant_id: encodePublicId('var', row.variant_id),
      product_id: row.product_id ? encodePublicId('prd', row.product_id) : '',
      sku: row.sku,
      channel_id: encodePublicId('chn', row.channel_id),
      scope: 'channel' as const,
      previous_state: row.published_state,
      state: row.state,
    };
    const common = {
      subject: { id: row.variant_id },
      channelId: row.channel_id,
      actor: SYSTEM,
    };
    if (purchasable(row.published_state) && !purchasable(row.state)) {
      await emitEvent({
        ...common,
        type: 'variant.out_of_stock',
        data: { ...base, occurred_at: now.toISOString() },
      });
    } else if (!purchasable(row.published_state) && purchasable(row.state)) {
      await emitEvent({
        ...common,
        type: 'variant.back_in_stock',
        // F10.12 (notify-me) adds the count of waiting requests.
        data: {
          ...base,
          quantity_sellable: row.quantity_sellable,
          pending_notification_requests: 0,
        },
      });
    } else if (row.state === 'low_stock' && row.published_state === 'in_stock') {
      await emitEvent({
        ...common,
        type: 'variant.low_stock',
        data: {
          variant_id: base.variant_id,
          channel_id: base.channel_id,
          quantity_sellable: row.quantity_sellable,
          threshold: row.low_stock_threshold ?? 0,
        },
      });
    }
    published += 1;
  }
  return published;
}
