import {
  ApiError,
  encodePublicId,
  type Allocation,
  type inventoryAllocateLines,
  type inventoryAllocateOrder,
  type inventoryAllocations,
  type inventoryDeallocate,
  type inventoryDeductForFulfillment,
  type inventoryHoldForPayment,
  type inventoryReallocate,
  type inventoryRestock,
  type OrderInputSchema,
} from '@commerce/contracts';
import type { schema } from '@commerce/db';
import type { z } from 'zod';
import { environmentOf, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { findVariant } from '../products/support.js';
import { findWarehouse } from '../warehouses/warehouse.handlers.js';
import {
  allocationService,
  type AllocationOutcome,
  type OrderFacts,
  type RestockItem,
} from './allocations.js';
import type { AppliedMovement } from './ledger.js';
import type { InventoryDependencies } from './ports.js';
import { variantIds } from './reservation.handlers.js';
import { cleanAmount } from './stock.handlers.js';
import { refId } from './stock-locks.js';

// F10 §9.9 the allocation operations (slice F10.7): public ids in, uuids to the service. Until F18
// exists the order is described in the input; F18 will call allocations.ts in-process instead.

const MAX_HOLD_MS = 7 * 24 * 60 * 60_000;

function presentAllocation(row: schema.StockAllocationRow): Allocation {
  return {
    order_id: encodePublicId('ord', row.order_id),
    order_line_id: encodePublicId('orl', row.order_line_id),
    variant_id: encodePublicId('var', row.variant_id),
    kind: row.kind,
    warehouse_id: row.warehouse_id ? encodePublicId('wh', row.warehouse_id) : null,
    stock_id: row.stock_id ? encodePublicId('stk', row.stock_id) : null,
    quantity: row.quantity,
    quantity_backordered: row.quantity_backordered,
    source: row.source,
    created_at: row.created_at.toISOString(),
  };
}

function presentOutcome(outcome: AllocationOutcome) {
  return {
    allocations: outcome.allocations.map(presentAllocation),
    oversold: outcome.oversold.map((entry) => ({
      order_line_id: encodePublicId('orl', entry.lineId),
      variant_id: encodePublicId('var', entry.variantId),
      warehouse_id: encodePublicId('wh', entry.warehouseId),
      quantity: entry.quantity,
    })),
  };
}

function presentMovement(applied: AppliedMovement, lineId: string | null) {
  const { before, after, movementId } = applied;
  return {
    movement_id: encodePublicId('smv', movementId),
    stock_id: encodePublicId('stk', after.id),
    variant_id: encodePublicId('var', after.variant_id),
    warehouse_id: encodePublicId('wh', after.warehouse_id),
    reason: applied.reason,
    on_hand_delta: after.quantity_on_hand - before.quantity_on_hand,
    allocated_delta: after.quantity_allocated - before.quantity_allocated,
    order_line_id: lineId ? encodePublicId('orl', lineId) : null,
  };
}

async function orderFacts(
  context: OperationContext,
  order: z.infer<typeof OrderInputSchema>,
): Promise<OrderFacts> {
  const environment = environmentOf(context);
  const ids = await variantIds(
    environment.id,
    order.lines.map((line, index) => ({
      ref: line.variant_id,
      field: `order.lines.${String(index)}.variant_id`,
    })),
  );
  const pickup = order.pickup_warehouse_id
    ? (
        await findWarehouse(environment.id, order.pickup_warehouse_id, {
          field: 'order.pickup_warehouse_id',
        })
      ).id
    : undefined;
  return {
    id: refId('ord', order.id, 'order.id'),
    number: order.number,
    channelId: refId('chn', order.channel_id, 'order.channel_id'),
    origin: order.origin,
    checkoutId:
      order.checkout_id === undefined
        ? undefined
        : refId('chk', order.checkout_id, 'order.checkout_id'),
    destination: order.destination,
    pickupWarehouseId: pickup,
    lines: order.lines.map((line, index) => ({
      id: refId('orl', line.id, `order.lines.${String(index)}.id`),
      variantId: ids[index] as string,
      quantity: line.quantity,
      checkoutLineId:
        line.checkout_line_id === undefined
          ? undefined
          : refId('chl', line.checkout_line_id, `order.lines.${String(index)}.checkout_line_id`),
      parentLineId:
        line.parent_line_id === undefined
          ? undefined
          : refId('orl', line.parent_line_id, `order.lines.${String(index)}.parent_line_id`),
    })),
  };
}

/** BR-F10-32: allocating beyond stock for a staff or API order also needs `inventory:adjust`. */
function assertMayOversell(context: OperationContext, allowOversell: boolean | undefined) {
  if (allowOversell && !context.principal.permissions.has('inventory:adjust')) {
    throw new ApiError({
      code: 'PERMISSION_DENIED',
      field: 'allow_oversell',
      details: { required: ['inventory:adjust'] },
    });
  }
}

export function allocationHandlers(deps: InventoryDependencies) {
  const service = allocationService(deps);

  return {
    service,

    allocateOrder: (async (input, context) => {
      assertMayOversell(context, input.allow_oversell);
      const order = await orderFacts(context, input.order);
      const outcome = await service.allocate(context, order, {
        source: input.source ?? 'order_created',
        allowOversell: input.allow_oversell,
        allowSafetyStock: input.allow_safety_stock,
      });
      await writeAudit(deps.audit, context, {
        operation: 'inventory.allocate_order',
        action: 'execute',
        resource: {
          type: 'order',
          id: order.id,
          ...(order.number ? { display: order.number } : {}),
        },
        context: { allocations: outcome.allocations.length, oversold: outcome.oversold.length },
      });
      return presentOutcome(outcome);
    }) satisfies OperationHandler<typeof inventoryAllocateOrder>,

    allocateLines: (async (input, context) => {
      assertMayOversell(context, input.allow_oversell);
      const order = await orderFacts(context, input.order);
      const extra = new Map<string, number>();
      input.lines.forEach((line, index) => {
        const id = refId('orl', line.order_line_id, `lines.${String(index)}.order_line_id`);
        if (!order.lines.some((candidate) => candidate.id === id)) {
          throw new ApiError({
            code: 'INVALID',
            field: `lines.${String(index)}.order_line_id`,
            details: { reason: 'not_in_order' },
          });
        }
        extra.set(id, (extra.get(id) ?? 0) + line.quantity);
      });
      const prefer = input.prefer_warehouse_id
        ? (
            await findWarehouse(environmentOf(context).id, input.prefer_warehouse_id, {
              field: 'prefer_warehouse_id',
            })
          ).id
        : undefined;
      const outcome = await service.allocate(
        context,
        { ...order, lines: order.lines.filter((line) => extra.has(line.id)) },
        {
          source: input.source ?? 'edit',
          allowOversell: input.allow_oversell,
          allowSafetyStock: input.allow_safety_stock,
          extra,
          preferWarehouseId: prefer,
        },
      );
      await writeAudit(deps.audit, context, {
        operation: 'inventory.allocate_lines',
        action: 'execute',
        resource: {
          type: 'order',
          id: order.id,
          ...(order.number ? { display: order.number } : {}),
        },
        context: { lines: extra.size, oversold: outcome.oversold.length },
      });
      return presentOutcome(outcome);
    }) satisfies OperationHandler<typeof inventoryAllocateLines>,

    holdForPayment: (async (input, context) => {
      const orderId = refId('ord', input.order_id, 'order_id');
      const checkoutId = refId('chk', input.checkout_id, 'checkout_id');
      const until = new Date(input.until);
      if (until.getTime() <= Date.now() || until.getTime() > Date.now() + MAX_HOLD_MS) {
        throw new ApiError({
          code: 'INVALID',
          field: 'until',
          details: { reason: 'out_of_range' },
        });
      }
      const { held, expiresAt } = await service.holdForPayment(checkoutId, until);
      await writeAudit(deps.audit, context, {
        operation: 'inventory.hold_for_payment',
        action: 'execute',
        resource: { type: 'order', id: orderId },
        context: { checkout_id: input.checkout_id, held },
      });
      return { held, expires_at: expiresAt ? expiresAt.toISOString() : null };
    }) satisfies OperationHandler<typeof inventoryHoldForPayment>,

    deallocate: (async (input, context) => {
      const lineId = refId('orl', input.order_line_id, 'order_line_id');
      const released = await service.deallocate(context, lineId, input.quantity);
      const allocations = await service.allocationsOfLines([lineId]);
      await writeAudit(deps.audit, context, {
        operation: 'inventory.deallocate',
        action: 'execute',
        resource: { type: 'order_line', id: lineId },
        context: { released },
      });
      return { released, allocations: allocations.map(presentAllocation) };
    }) satisfies OperationHandler<typeof inventoryDeallocate>,

    reallocate: (async (input, context) => {
      const environment = environmentOf(context);
      const lineId = refId('orl', input.order_line_id, 'order_line_id');
      const from = await findWarehouse(environment.id, input.from_warehouse_id, {
        field: 'from_warehouse_id',
      });
      const to = await findWarehouse(environment.id, input.to_warehouse_id, {
        field: 'to_warehouse_id',
      });
      await service.reallocate(context, {
        lineId,
        fromWarehouseId: from.id,
        toWarehouseId: to.id,
        quantity: input.quantity,
        allowSafetyStock: input.allow_safety_stock ?? false,
      });
      const allocations = await service.allocationsOfLines([lineId]);
      await writeAudit(deps.audit, context, {
        operation: 'inventory.reallocate',
        action: 'execute',
        resource: { type: 'order_line', id: lineId },
        context: { from: from.id, to: to.id, quantity: input.quantity },
      });
      return { allocations: allocations.map(presentAllocation) };
    }) satisfies OperationHandler<typeof inventoryReallocate>,

    deductForFulfillment: (async (input, context) => {
      const environment = environmentOf(context);
      const { fulfillment } = input;
      const warehouse = await findWarehouse(environment.id, fulfillment.warehouse_id, {
        field: 'fulfillment.warehouse_id',
      });
      const lines = [];
      for (const [index, line] of fulfillment.lines.entries()) {
        const variant = await findVariant(environment.id, line.variant_id, {
          field: `fulfillment.lines.${String(index)}.variant_id`,
        });
        lines.push({
          lineId: refId(
            'orl',
            line.order_line_id,
            `fulfillment.lines.${String(index)}.order_line_id`,
          ),
          variantId: variant.id,
          quantity: line.quantity,
          tracked: variant.track_inventory,
        });
      }
      const fulfillmentId = refId('ful', fulfillment.id, 'fulfillment.id');
      const movements = await service.deductForFulfillment(
        context,
        {
          id: fulfillmentId,
          number: fulfillment.number,
          orderId: refId('ord', fulfillment.order_id, 'fulfillment.order_id'),
          warehouseId: warehouse.id,
          lines,
        },
        input.allow_stock_to_be_exceeded ?? false,
      );
      await writeAudit(deps.audit, context, {
        operation: 'inventory.deduct_for_fulfillment',
        action: 'execute',
        resource: {
          type: 'fulfillment',
          id: fulfillmentId,
          ...(fulfillment.number ? { display: fulfillment.number } : {}),
        },
        context: { movements: movements.length },
      });
      const lineOf = new Map(lines.map((line) => [line.variantId, line.lineId]));
      return {
        movements: movements.map((movement) =>
          presentMovement(movement, lineOf.get(movement.after.variant_id) ?? null),
        ),
      };
    }) satisfies OperationHandler<typeof inventoryDeductForFulfillment>,

    restock: (async (input, context) => {
      const environment = environmentOf(context);
      const items: RestockItem[] = [];
      for (const [index, item] of input.items.entries()) {
        const variant = await findVariant(environment.id, item.variant_id, {
          field: `items.${String(index)}.variant_id`,
        });
        const warehouse = await findWarehouse(environment.id, item.warehouse_id, {
          field: `items.${String(index)}.warehouse_id`,
        });
        items.push({
          variantId: variant.id,
          warehouseId: warehouse.id,
          quantity: item.quantity,
          reason: item.reason,
          reference: {
            type: item.reference.type,
            id: refId(
              item.reference.type === 'fulfillment' ? 'ful' : 'ret',
              item.reference.id,
              `items.${String(index)}.reference.id`,
            ),
            number: item.reference.number,
          },
          orderId:
            item.order_id === undefined
              ? undefined
              : refId('ord', item.order_id, `items.${String(index)}.order_id`),
          unitCost: item.unit_cost && {
            ...item.unit_cost,
            amount: cleanAmount(item.unit_cost.amount, `items.${String(index)}.unit_cost.amount`),
          },
        });
      }
      const movements = await service.restock(context, items);
      await writeAudit(deps.audit, context, {
        operation: 'inventory.restock',
        action: 'execute',
        resource: {
          type: items[0]?.reference.type ?? 'fulfillment',
          id: items[0]?.reference.id ?? '',
          ...(items[0]?.reference.number ? { display: items[0].reference.number } : {}),
        },
        context: { items: items.length },
      });
      return { movements: movements.map((movement) => presentMovement(movement, null)) };
    }) satisfies OperationHandler<typeof inventoryRestock>,

    allocations: (async (input, context) => {
      const environment = environmentOf(context);
      if (input.order_id) {
        const rows = await service.list({ orderId: refId('ord', input.order_id, 'order_id') });
        return { items: rows.map(presentAllocation) };
      }
      if (!input.variant_id || !input.warehouse_id) {
        throw new ApiError({ code: 'INVALID', field: 'order_id', details: { reason: 'required' } });
      }
      const variant = await findVariant(environment.id, input.variant_id, { field: 'variant_id' });
      const warehouse = await findWarehouse(environment.id, input.warehouse_id, {
        field: 'warehouse_id',
      });
      const rows = await service.list({ variantId: variant.id, warehouseId: warehouse.id });
      return { items: rows.map(presentAllocation) };
    }) satisfies OperationHandler<typeof inventoryAllocations>,
  };
}
