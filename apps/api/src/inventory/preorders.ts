import {
  encodePublicId,
  inventoryError,
  newRequestId,
  type inventoryConvertPreorders,
} from '@commerce/contracts';
import { db, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emit, environmentOf, writeAudit } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { findVariant } from '../products/support.js';
import { allocationService } from './allocations.js';
import { enqueueForVariants } from './availability-queue.js';
import type { LedgerContext } from './ledger.js';
import type { InventoryDependencies } from './ports.js';

// F10 §8.11 preorder conversion (slice F10.8). A variant is in preorder iff `is_preorder` and its
// `preorder_end_at` has not passed (BR-F10-48); once it leaves preorder, every preorder allocation
// is deleted and allocated again on stock rows by the channel strategy, oldest order first. Units
// without stock become backordered (the customer already bought, BR-F10-51). Batches of 500 per
// transaction; processed allocations are gone, so a run that stops is picked up by the next one.

export const PREORDER_CONVERT_JOB = 'inventory.preorder_convert';
const BATCH = 500;

const NOT_IN_PREORDER = sql`(v.is_preorder = false or (v.preorder_end_at is not null and v.preorder_end_at <= now()))`;

export type PreorderConversion = {
  variantId: string;
  orders: number;
  units: number;
  shortageUnits: number;
  remaining: number;
};

export function preorderConverter(deps: InventoryDependencies) {
  const allocations = allocationService(deps);

  async function inPreorder(variantId: string): Promise<boolean> {
    const found = await db.execute(sql`
      select 1 from product_variant v where v.id = ${variantId} and not ${NOT_IN_PREORDER}`);
    return found.rows.length > 0;
  }

  /** §8.11 for one variant (the caller has checked it is out of preorder). */
  async function convert(context: LedgerContext, variantId: string): Promise<PreorderConversion> {
    await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`preorder:${variantId}`}))`);
    const rows = await db
      .select()
      .from(schema.stockAllocation)
      .where(
        sql`${schema.stockAllocation.variant_id} = ${variantId} and ${schema.stockAllocation.kind} = 'preorder'`,
      )
      .orderBy(schema.stockAllocation.created_at, schema.stockAllocation.id)
      .limit(BATCH + 1)
      .for('update');
    const batch = rows.slice(0, BATCH);
    const orders = await deps.orders.facts([...new Set(batch.map((row) => row.order_id))]);
    const placed = (orderId: string, fallback: Date) =>
      orders.get(orderId)?.placedAt.getTime() ?? fallback.getTime();
    batch.sort(
      (a, b) =>
        placed(a.order_id, a.created_at) - placed(b.order_id, b.created_at) ||
        a.created_at.getTime() - b.created_at.getTime() ||
        a.id.localeCompare(b.id),
    );

    let units = 0;
    let shortageUnits = 0;
    const touchedOrders = new Set<string>();
    for (const allocation of batch) {
      await db
        .delete(schema.stockAllocation)
        .where(sql`${schema.stockAllocation.id} = ${allocation.id}`);
      if (allocation.quantity === 0) continue;
      const order = orders.get(allocation.order_id);
      const outcome = await allocations.allocate(
        context,
        {
          id: allocation.order_id,
          number: order?.number ?? undefined,
          channelId: allocation.channel_id,
          origin: 'api',
          destination: order?.destination,
          pickupWarehouseId: order?.pickupWarehouseId,
          lines: [{ id: allocation.order_line_id, variantId, quantity: allocation.quantity }],
        },
        { source: 'preorder_conversion', allowOversell: true, allowSafetyStock: true },
      );
      touchedOrders.add(allocation.order_id);
      units += allocation.quantity;
      const short = outcome.oversold.reduce((sum, entry) => sum + entry.quantity, 0);
      if (short > 0) {
        shortageUnits += short;
        await emit(context, 'stock.preorder_shortage', variantId, {
          variant_id: encodePublicId('var', variantId),
          order_id: encodePublicId('ord', allocation.order_id),
          order_line_id: encodePublicId('orl', allocation.order_line_id),
          quantity: short,
        });
      }
    }
    // Preorder reservations of open checkouts go; the checkout reserves stock on its next activity.
    await db
      .delete(schema.stockReservation)
      .where(
        sql`${schema.stockReservation.variant_id} = ${variantId} and ${schema.stockReservation.kind} = 'preorder'`,
      );
    await enqueueForVariants([variantId], deps);
    const result: PreorderConversion = {
      variantId,
      orders: touchedOrders.size,
      units,
      shortageUnits,
      remaining: Math.max(0, rows.length - batch.length),
    };
    if (batch.length > 0) {
      await emit(context, 'inventory.preorder.converted', variantId, {
        variant_id: encodePublicId('var', variantId),
        orders: result.orders,
        units,
        shortage_units: shortageUnits,
      });
    }
    return result;
  }

  /** Variants of this environment that left preorder but still hold preorder allocations. */
  async function due(limit: number): Promise<string[]> {
    const found = await db.execute<{ id: string }>(sql`
      select distinct a.variant_id as id from stock_allocation a
      join product_variant v on v.id = a.variant_id
      where a.kind = 'preorder' and ${NOT_IN_PREORDER}
      limit ${limit}`);
    return found.rows.map((row) => row.id);
  }

  /** The scheduled job: each due variant converts in its own transaction. */
  async function tick(): Promise<number> {
    const environments = await runCrossEnv('preorder_conversion_scan', async () => {
      const found = await db.execute<{ environment_id: string; organization_id: string }>(sql`
        select distinct a.environment_id, e.organization_id
        from stock_allocation a
        join product_variant v on v.id = a.variant_id
        join environment e on e.id = a.environment_id
        where a.kind = 'preorder' and ${NOT_IN_PREORDER}
        limit 100`);
      return found.rows;
    });
    let converted = 0;
    for (const environment of environments) {
      const scope = {
        kind: 'environment' as const,
        organizationId: environment.organization_id,
        environmentId: environment.environment_id,
      };
      const variants = await runInScope(scope, () => due(50));
      for (const variantId of variants) {
        converted += await runInScope(scope, async () => {
          const context: LedgerContext = {
            requestId: newRequestId(),
            principal: { actor: { type: 'system', id: null } },
          };
          return (await convert(context, variantId)).units;
        });
      }
    }
    return converted;
  }

  const convertPreorders = (async (input, context) => {
    const variant = await findVariant(environmentOf(context).id, input.variant_id, {
      field: 'variant_id',
    });
    if (await inPreorder(variant.id)) throw inventoryError('PREORDER_ACTIVE', 'variant_id');
    const result = await convert(context, variant.id);
    await writeAudit(deps.audit, context, {
      operation: 'inventory.convert_preorders',
      action: 'execute',
      resource: { type: 'variant', id: variant.id },
      context: { orders: result.orders, units: result.units, shortage_units: result.shortageUnits },
    });
    return {
      variant_id: encodePublicId('var', variant.id),
      orders: result.orders,
      units: result.units,
      shortage_units: result.shortageUnits,
      remaining: result.remaining,
    };
  }) satisfies OperationHandler<typeof inventoryConvertPreorders>;

  return { convert, tick, convertPreorders };
}
