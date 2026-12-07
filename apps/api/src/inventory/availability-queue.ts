import { PURCHASABLE_STATES } from '@commerce/contracts';
import { db, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { publishDueTransitions } from './availability-events.js';
import { availabilityEngine } from './availability.js';
import type { InventoryDependencies } from './ports.js';

// F10 §8.12 the recompute queue and `variant_channel_availability`. A change of any input of
// (variant, channel) writes a request row inside the business transaction; the
// `inventory.availability_recompute` job drains the queue and keeps the materialized state.
// Events on debounced transitions (`variant.out_of_stock`, `variant.back_in_stock`,
// `variant.low_stock`) are published by availability-events.ts (F10.11) after each drain.

export const AVAILABILITY_RECOMPUTE_JOB = 'inventory.availability_recompute';

const idList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/** Stock rows changed: every channel that serves the warehouse of the row must look again. */
export async function enqueueForStock(stockIds: readonly string[]): Promise<void> {
  if (stockIds.length === 0) return;
  await db.execute(sql`
    insert into availability_recompute (environment_id, variant_id, channel_id, requested_at)
    select distinct s.environment_id, s.variant_id, cw.channel_id, now()
    from stock s join channel_warehouse cw on cw.warehouse_id = s.warehouse_id
    where s.id in (${idList(stockIds)})
    on conflict (variant_id, channel_id) do update set requested_at = excluded.requested_at`);
}

/** The settings, warehouses or flags of a channel changed: every variant with stock there. */
export async function enqueueForChannel(channelId: string): Promise<void> {
  await db.execute(sql`
    insert into availability_recompute (environment_id, variant_id, channel_id, requested_at)
    select environment_id, variant_id, ${channelId}::uuid, now() from (
      select s.environment_id, s.variant_id from stock s
        join channel_warehouse cw on cw.warehouse_id = s.warehouse_id and cw.channel_id = ${channelId}
      union
      select environment_id, variant_id from variant_channel_availability where channel_id = ${channelId}
    ) as affected
    on conflict (variant_id, channel_id) do update set requested_at = excluded.requested_at`);
}

/** A warehouse changed (active, shipping, deleted) or left a channel: its variants in those channels. */
export async function enqueueForWarehouse(
  warehouseId: string,
  channelIds?: readonly string[],
): Promise<void> {
  const channels =
    channelIds === undefined
      ? sql`select channel_id from channel_warehouse where warehouse_id = ${warehouseId}`
      : channelIds.length === 0
        ? sql`select null::uuid as channel_id where false`
        : sql`select channel.id as channel_id from channel where channel.id in (${idList(channelIds)})`;
  await db.execute(sql`
    insert into availability_recompute (environment_id, variant_id, channel_id, requested_at)
    select s.environment_id, s.variant_id, c.channel_id, now()
    from stock s cross join (${channels}) as c
    where s.warehouse_id = ${warehouseId}
    on conflict (variant_id, channel_id) do update set requested_at = excluded.requested_at`);
}

/** The flags of variants changed (tracking, preorder): all channels where they have a row or stock. */
export async function enqueueForVariants(
  variantIds: readonly string[],
  deps?: Pick<InventoryDependencies, 'bundles'>,
): Promise<void> {
  if (variantIds.length === 0) return;
  const bundles = deps ? await deps.bundles.containing(variantIds) : [];
  const all = [...new Set([...variantIds, ...bundles])];
  await db.execute(sql`
    insert into availability_recompute (environment_id, variant_id, channel_id, requested_at)
    select environment_id, variant_id, channel_id, now() from (
      select s.environment_id, s.variant_id, cw.channel_id from stock s
        join channel_warehouse cw on cw.warehouse_id = s.warehouse_id
        where s.variant_id in (${idList(all)})
      union
      select environment_id, variant_id, channel_id from variant_channel_availability
        where variant_id in (${idList(all)})
      union
      select environment_id, variant_id, channel_id from variant_channel_listing
        where variant_id in (${idList(all)})
    ) as affected
    on conflict (variant_id, channel_id) do update set requested_at = excluded.requested_at`);
}

const purchasable = (state: string) => (PURCHASABLE_STATES as readonly string[]).includes(state);

export function availabilityRecomputer(
  deps: Pick<InventoryDependencies, 'zones' | 'bundles' | 'commitments'>,
) {
  const engine = availabilityEngine(deps);

  /** Drains up to `limit` requests of the environment in scope. Returns how many were handled. */
  async function drainEnvironment(limit = 500): Promise<number> {
    const claimed = await db.execute<{ variant_id: string; channel_id: string }>(sql`
      delete from availability_recompute where (variant_id, channel_id) in (
        select variant_id, channel_id from availability_recompute
        order by requested_at limit ${limit} for update skip locked)
      returning variant_id, channel_id`);
    const byChannel = new Map<string, string[]>();
    for (const row of claimed.rows) {
      const list = byChannel.get(row.channel_id) ?? [];
      list.push(row.variant_id);
      byChannel.set(row.channel_id, list);
    }
    for (const [channelId, variantIds] of byChannel) {
      await recomputeChannel(channelId, variantIds);
    }
    // F10.11: crossings that outlasted the channel debounce are published.
    const published = await publishDueTransitions();
    return claimed.rows.length + published;
  }

  /** Recomputes and upserts the rows of the variants in one channel. */
  async function recomputeChannel(channelId: string, variantIds: readonly string[]): Promise<void> {
    let computed;
    try {
      computed = await engine.compute(variantIds, { channelId });
    } catch {
      // The channel is gone (cascade deleted the rows) or has no settings: nothing to keep.
      return;
    }
    const existing = await db
      .select()
      .from(schema.variantChannelAvailability)
      .where(
        sql`${schema.variantChannelAvailability.channel_id} = ${channelId}
          and ${schema.variantChannelAvailability.variant_id} in (${idList(variantIds)})`,
      );
    const byVariant = new Map(existing.map((row) => [row.variant_id, row]));
    const now = new Date();
    for (const variantId of variantIds) {
      const result = computed.results.get(variantId);
      if (!result) {
        // The variant is deleted: its row goes with it.
        await db.delete(schema.variantChannelAvailability).where(
          sql`${schema.variantChannelAvailability.variant_id} = ${variantId}
              and ${schema.variantChannelAvailability.channel_id} = ${channelId}`,
        );
        continue;
      }
      const state = result.computed.state;
      const current = byVariant.get(variantId);
      const values = {
        quantity_sellable: result.computed.quantity ?? 0,
        quantity_backorderable:
          result.computed.backorder === Number.POSITIVE_INFINITY ? null : result.computed.backorder,
        quantity_preorderable:
          result.kind === 'preorder'
            ? result.preorder && result.preorder.room !== Number.POSITIVE_INFINITY
              ? result.preorder.room
              : null
            : null,
        click_and_collect_quantity: result.clickAndCollect,
        low_stock_threshold:
          result.threshold?.value ?? computed.context.channel.rules.lowStockThresholdDefault,
        state,
        computed_at: now,
      };
      if (!current) {
        await db.insert(schema.variantChannelAvailability).values({
          ...values,
          variant_id: variantId,
          channel_id: channelId,
          state_changed_at: now,
          published_state: state,
          published_state_at: now,
          pending_state_since: null,
        } as typeof schema.variantChannelAvailability.$inferInsert);
        continue;
      }
      let published = current.published_state;
      let publishedAt = current.published_state_at;
      let pending = current.pending_state_since;
      if (
        purchasable(state) !== purchasable(published) ||
        (state === 'low_stock' && published === 'in_stock')
      ) {
        pending = pending ?? now;
      } else {
        pending = null;
        if (state !== published) {
          published = state;
          publishedAt = now;
        }
      }
      await db
        .update(schema.variantChannelAvailability)
        .set({
          ...values,
          state_changed_at: state === current.state ? current.state_changed_at : now,
          published_state: published,
          published_state_at: publishedAt,
          pending_state_since: pending,
        })
        .where(
          sql`${schema.variantChannelAvailability.variant_id} = ${variantId}
            and ${schema.variantChannelAvailability.channel_id} = ${channelId}`,
        );
    }
  }

  /** One tick of the job: every environment with queued requests, each in its own scope. */
  async function tick(): Promise<number> {
    const environments = await runCrossEnv('availability_recompute_claim', async () => {
      const found = await db.execute<{ environment_id: string; organization_id: string }>(sql`
        select distinct q.environment_id, e.organization_id
        from availability_recompute q join environment e on e.id = q.environment_id
        union
        select distinct a.environment_id, e.organization_id
        from variant_channel_availability a join environment e on e.id = a.environment_id
        where a.pending_state_since is not null
        limit 100`);
      return found.rows;
    });
    let total = 0;
    for (const environment of environments) {
      total += await runInScope(
        {
          kind: 'environment',
          organizationId: environment.organization_id,
          environmentId: environment.environment_id,
        },
        () => drainEnvironment(),
      );
    }
    return total;
  }

  return { drainEnvironment, recomputeChannel, tick };
}
