import {
  decodePublicId,
  encodePublicId,
  type AvailabilityDestination,
  type Reservation,
  type StockProblem,
  type inventoryCheckLines,
  type inventoryRefreshReservations,
  type inventoryReleaseCheckout,
  type inventoryReserveCheckout,
} from '@commerce/contracts';
import type { schema } from '@commerce/db';
import { environmentOf, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { findVariant } from '../products/support.js';
import { findWarehouse } from '../warehouses/warehouse.handlers.js';
import type { InventoryDependencies } from './ports.js';
import { reservationService, type CheckoutFacts, type Problem } from './reservations.js';
import { refId } from './stock-locks.js';

// F10 §9.9 the reservation operations (slice F10.6): public ids in, uuids to the service.

type CheckoutInput = {
  checkout_id?: string | undefined;
  channel_id: string;
  destination?: AvailabilityDestination | undefined;
  pickup_warehouse_id?: string | undefined;
  authenticated?: boolean | undefined;
  has_email?: boolean | undefined;
  lines: {
    line_id: string;
    variant_id: string;
    quantity: number;
    parent_line_id?: string | undefined;
  }[];
};

export function presentProblem(problem: Problem): StockProblem {
  return {
    code: problem.code,
    variant_id: encodePublicId('var', problem.variantId),
    required: problem.required,
    available: problem.available,
    line_ids: problem.lineIds.map((id) => encodePublicId('chl', id)),
  };
}

function presentReservation(row: schema.StockReservationRow): Reservation {
  return {
    line_id: encodePublicId('chl', row.checkout_line_id ?? row.reference_id),
    variant_id: encodePublicId('var', row.variant_id),
    warehouse_id: row.warehouse_id ? encodePublicId('wh', row.warehouse_id) : '',
    stock_id: row.stock_id ? encodePublicId('stk', row.stock_id) : '',
    quantity: row.quantity,
    quantity_backordered: row.quantity_backordered,
    expires_at: row.expires_at.toISOString(),
  };
}

/** Variant references to uuids: `var_…` decodes, `sku:` and `ext:` are looked up. */
export async function variantIds(
  environmentId: string,
  refs: readonly { ref: string; field: string }[],
): Promise<string[]> {
  const cache = new Map<string, string>();
  const out: string[] = [];
  for (const { ref, field } of refs) {
    let id = cache.get(ref) ?? decodePublicId('var', ref);
    id ??= (await findVariant(environmentId, ref, { field })).id;
    cache.set(ref, id);
    out.push(id);
  }
  return out;
}

export function channelIdOf(ref: string): string {
  return refId('chn', ref, 'channel_id');
}

async function checkoutFacts(
  context: OperationContext,
  input: CheckoutInput,
): Promise<CheckoutFacts> {
  const environment = environmentOf(context);
  const ids = await variantIds(
    environment.id,
    input.lines.map((line, index) => ({
      ref: line.variant_id,
      field: `lines.${String(index)}.variant_id`,
    })),
  );
  const pickup = input.pickup_warehouse_id
    ? (
        await findWarehouse(environment.id, input.pickup_warehouse_id, {
          field: 'pickup_warehouse_id',
        })
      ).id
    : undefined;
  return {
    checkoutId:
      input.checkout_id === undefined ? undefined : refId('chk', input.checkout_id, 'checkout_id'),
    channelId: channelIdOf(input.channel_id),
    destination: input.destination,
    pickupWarehouseId: pickup,
    authenticated: input.authenticated ?? false,
    hasEmail: input.has_email ?? false,
    lines: input.lines.map((line, index) => ({
      lineId: refId('chl', line.line_id, `lines.${String(index)}.line_id`),
      variantId: ids[index] as string,
      quantity: line.quantity,
      parentLineId:
        line.parent_line_id === undefined
          ? undefined
          : refId('chl', line.parent_line_id, `lines.${String(index)}.parent_line_id`),
    })),
  };
}

export function reservationHandlers(deps: InventoryDependencies) {
  const service = reservationService(deps);

  return {
    service,

    checkLines: (async (input, context) => {
      const facts = await checkoutFacts(context, input);
      const problems = await service.checkLines(facts);
      return { problems: problems.map(presentProblem) };
    }) satisfies OperationHandler<typeof inventoryCheckLines>,

    reserve: (async (input, context) => {
      const facts = await checkoutFacts(context, input);
      const checkoutId = facts.checkoutId as string;
      const outcome = await service.reserveCheckout({ ...facts, checkoutId });
      await writeAudit(deps.audit, context, {
        operation: 'inventory.reserve_checkout',
        action: 'execute',
        resource: { type: 'checkout', id: checkoutId },
        context: {
          lines: facts.lines.length,
          reservations: outcome.reservations.length,
          problems: outcome.problems.length,
        },
      });
      return {
        problems: outcome.problems.map(presentProblem),
        reservation_expires_at: outcome.expiresAt ? outcome.expiresAt.toISOString() : null,
        reservations: outcome.reservations.map(presentReservation),
      };
    }) satisfies OperationHandler<typeof inventoryReserveCheckout>,

    refresh: (async (input, context) => {
      const checkoutId = refId('chk', input.checkout_id, 'checkout_id');
      const expiresAt = await service.refreshReservations(checkoutId);
      await writeAudit(deps.audit, context, {
        operation: 'inventory.refresh_reservations',
        action: 'execute',
        resource: { type: 'checkout', id: checkoutId },
      });
      return { expires_at: expiresAt ? expiresAt.toISOString() : null };
    }) satisfies OperationHandler<typeof inventoryRefreshReservations>,

    release: (async (input, context) => {
      const checkoutId = refId('chk', input.checkout_id, 'checkout_id');
      const released = await service.releaseCheckout(checkoutId);
      await writeAudit(deps.audit, context, {
        operation: 'inventory.release_checkout',
        action: 'execute',
        resource: { type: 'checkout', id: checkoutId },
        context: { released },
      });
      return { released };
    }) satisfies OperationHandler<typeof inventoryReleaseCheckout>,
  };
}
