import {
  ApiError,
  decodePublicId,
  encodePublicId,
  orderEdited,
  orderError,
  orderUpdated,
  type orderEditBegin,
  type orderEditCommit,
  type orderEditDeliveryOptions,
  type orderEditDiscard,
  type orderEditGet,
  type OrderEditOperation,
  type orderEditPreview,
  type orderEditStage,
} from '@commerce/contracts';
import { and, db, eq, newId, schema, sql } from '@commerce/db';
import { environmentOf, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { allocationService } from '../inventory/allocations.js';
import { resolveInventoryDependencies } from '../inventory/ports.js';
import { loadPolicy } from '../inventory/stock-locks.js';
import { draftLines } from './drafts.js';
import {
  amount,
  assertOpen,
  assertPermission,
  computeEdit,
  priceEdit,
  findEdit,
  KEEP,
  keptDiscountOf,
  presentEdit,
  scaledAmount,
  units,
  type EditRow,
} from './edits.js';
import { recomputePayment } from './payment-status.js';
import type { OrderDependencies } from './ports.js';
import { eventData, loadView, presentOrder } from './present.js';
import { loadOrderSettings } from './settings.js';
import { recomputeStatus } from './status.js';
import {
  actorColumns,
  emitOrder,
  findOrder,
  invalid,
  ordId,
  orlId,
  recordEvent,
  type OrderRow,
} from './support.js';

// F18 §9.4 order edit operations (slice F18.10): begin, stage, preview, commit and discard of a
// staged edit (§5.16, §8.7). Nothing changes on the order before the commit.

type Context = OperationContext;

const EDIT_TTL_MS = 2 * 3_600_000;
const PAYMENT_DUE_MS = 72 * 3_600_000;

/** BR-F18-27: the statuses an order can be edited in. */
export const EDITABLE: ReadonlySet<OrderRow['status']> = new Set([
  'unconfirmed',
  'unfulfilled',
  'partially_fulfilled',
]);

/** BR-F18-27/28: why an order cannot be edited now, or null. */
export async function editBlocker(
  order: OrderRow,
  context: Context,
  now: Date,
): Promise<'status' | 'hold' | 'window' | 'payment' | null> {
  if (!EDITABLE.has(order.status)) return 'status';
  if (order.is_on_hold && order.hold_reason === 'payment_review') return 'hold';
  const settings = await loadOrderSettings(order.channel_id);
  const override = context.principal.permissions.has('orders:edit_override');
  if (
    !override &&
    settings.edit_window_minutes !== null &&
    order.placed_at !== null &&
    now.getTime() > order.placed_at.getTime() + settings.edit_window_minutes * 60_000
  ) {
    return 'window';
  }
  if (!settings.allow_edit_after_payment && order.charge_status !== 'none') return 'payment';
  return null;
}

export function editHandlers(deps: OrderDependencies) {
  let allocations: ReturnType<typeof allocationService> | undefined;
  const allocator = () => {
    allocations ??= allocationService(resolveInventoryDependencies());
    return allocations;
  };

  async function orderOf(context: Context, edit: EditRow, lock = false) {
    return findOrder(deps, context, environmentOf(context).id, ordId(edit.order_id), {
      lock,
      field: 'edit_id',
    });
  }

  return {
    begin: (async (input, context) => {
      const now = deps.now();
      const order = await findOrder(deps, context, environmentOf(context).id, input.id, {
        lock: true,
      });
      const blocker = await editBlocker(order, context, now);
      if (blocker) throw orderError('EDIT_NOT_ALLOWED', 'id', { reason: blocker });
      const [open] = await db
        .select()
        .from(schema.orderEdit)
        .where(and(eq(schema.orderEdit.order_id, order.id), eq(schema.orderEdit.status, 'open')))
        .for('update');
      if (open) {
        if (open.expires_at > now) {
          throw orderError('EDIT_SESSION_EXISTS', 'id', {
            edit_id: encodePublicId('oed', open.id),
          });
        }
        await db
          .update(schema.orderEdit)
          .set({ status: 'expired' })
          .where(eq(schema.orderEdit.id, open.id));
      }
      // The first preview shows the order as it is; one that cannot be priced now waits for a stage.
      const initial = await computeEdit(deps, context, order, {
        operations: [],
        reevaluate_discounts: false,
        recompute_shipping: false,
      }).then(
        (computed) => computed.preview as unknown as Record<string, unknown>,
        (error: unknown) => {
          if (error instanceof ApiError) return null;
          throw error;
        },
      );
      const actor = context.principal.actor;
      const [row] = await db
        .insert(schema.orderEdit)
        .values({
          id: newId(),
          environment_id: order.environment_id,
          order_id: order.id,
          base_order_version: order.version,
          preview: initial,
          reason: input.reason ?? null,
          expires_at: new Date(now.getTime() + EDIT_TTL_MS),
          created_by_type: actor.type as EditRow['created_by_type'],
          created_by_id: actor.id,
          ...actorColumns(context),
        })
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await writeAudit(deps.audit, context, {
        operation: 'order.edit_begin',
        action: 'create',
        resource: { type: 'order_edit', id: row.id, parent: { type: 'order', id: order.id } },
        after: row,
      });
      return presentEdit(row);
    }) satisfies OperationHandler<typeof orderEditBegin>,

    get: (async (input, context) => {
      const edit = await findEdit(input.edit_id);
      await orderOf(context, edit);
      return presentEdit(edit);
    }) satisfies OperationHandler<typeof orderEditGet>,

    stage: (async (input, context) => {
      const edit = await findEdit(input.edit_id, { lock: true });
      await assertOpen(edit, deps.now());
      const order = await orderOf(context, edit);
      // An added line gets its order line id now, so later operations can name it.
      const staged = input.operations.map((operation) =>
        operation.op === 'add_line' && !operation.line_id
          ? { ...operation, line_id: orlId(newId()) }
          : operation,
      );
      const operations = [
        ...(input.replace ? [] : (edit.operations as unknown as OrderEditOperation[])),
        ...staged,
      ];
      if (operations.length > 200) throw invalid('operations', 'too_many');
      const next = {
        operations: operations as unknown as Record<string, unknown>[],
        reevaluate_discounts: input.reevaluate_discounts ?? edit.reevaluate_discounts,
        recompute_shipping: input.recompute_shipping ?? edit.recompute_shipping,
      };
      const { preview } = await computeEdit(deps, context, order, next);
      const [row] = await db
        .update(schema.orderEdit)
        .set({
          ...next,
          preview,
          updated_at: deps.now(),
          ...actorColumns(context),
          version: sql`${schema.orderEdit.version} + 1`,
        })
        .where(eq(schema.orderEdit.id, edit.id))
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      return presentEdit(row);
    }) satisfies OperationHandler<typeof orderEditStage>,

    preview: (async (input, context) => {
      const edit = await findEdit(input.edit_id, { lock: true });
      await assertOpen(edit, deps.now());
      const order = await orderOf(context, edit);
      const { preview } = await computeEdit(deps, context, order, edit);
      await db
        .update(schema.orderEdit)
        .set({ preview, updated_at: deps.now() })
        .where(eq(schema.orderEdit.id, edit.id));
      return preview;
    }) satisfies OperationHandler<typeof orderEditPreview>,

    deliveryOptions: (async (input, context) => {
      const edit = await findEdit(input.edit_id);
      await assertOpen(edit, deps.now());
      const order = await orderOf(context, edit);
      const { document, result } = await priceEdit(deps, context, order, {
        ...edit,
        ...(input.operations ? { operations: input.operations } : {}),
      });
      if (!document.shippingAddress) return { options: [] };
      return { options: await deps.draftPricing.deliveryOptions(document, result) };
    }) satisfies OperationHandler<typeof orderEditDeliveryOptions>,

    discard: (async (input, context) => {
      const edit = await findEdit(input.edit_id, { lock: true });
      await assertOpen(edit, deps.now());
      const order = await orderOf(context, edit);
      const [row] = await db
        .update(schema.orderEdit)
        .set({ status: 'discarded', updated_at: deps.now(), ...actorColumns(context) })
        .where(eq(schema.orderEdit.id, edit.id))
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await recordEvent(context, order, 'edit_discarded', {
        data: { edit_id: encodePublicId('oed', edit.id) },
      });
      await writeAudit(deps.audit, context, {
        operation: 'order.edit_discard',
        action: 'update',
        resource: { type: 'order_edit', id: row.id, parent: { type: 'order', id: order.id } },
        before: edit,
        after: row,
      });
      return presentEdit(row);
    }) satisfies OperationHandler<typeof orderEditDiscard>,

    commit: (async (input, context) => {
      const now = deps.now();
      const edit = await findEdit(input.edit_id, { lock: true });
      await assertOpen(edit, now);
      const order = await orderOf(context, edit, true);
      // AC-F18-32: the order changed since the edit began — preview again in a new edit.
      if (order.version !== edit.base_order_version) {
        throw new ApiError({
          code: 'CONFLICT',
          field: 'edit_id',
          details: { base_version: edit.base_order_version, current_version: order.version },
        });
      }
      const blocker = await editBlocker(order, context, now);
      if (blocker) throw orderError('EDIT_NOT_ALLOWED', 'edit_id', { reason: blocker });
      if (input.allow_oversell) assertPermission(context, 'inventory:adjust');

      const { virtual, result, preview, newTotals, decimals } = await computeEdit(
        deps,
        context,
        order,
        edit,
      );
      const balance = units(preview.balance);
      const suggested = preview.suggested_balance_action;
      const action = input.balance_action ?? {
        type: suggested.type,
        mode: suggested.mode ?? 'manual',
      };
      const expectedType = balance > 0n ? 'collect' : balance < 0n ? 'refund' : 'none';
      if (action.type !== expectedType) {
        throw invalid('balance_action.type', 'does_not_match_balance');
      }
      const refundModes = new Set(['auto_refund', 'grant_only']);
      if (action.type === 'refund') {
        if (!refundModes.has(action.mode)) throw invalid('balance_action.mode', 'invalid_mode');
        assertPermission(context, 'orders:refund');
      }
      if (action.type === 'collect' && refundModes.has(action.mode)) {
        throw invalid('balance_action.mode', 'invalid_mode');
      }

      const actor = context.principal.actor;
      const byId = new Map(result.lines.map((line) => [line.lineId, line]));
      const added = new Set<string>();
      const allocate = new Map<string, number>();
      const release: { id: string; quantity: number }[] = [];
      const repriced = new Set<string>();

      // Lines (BR-F18-29): increases raise `quantity`, decreases cancel units.
      let sort = (await draftLines(order.id)).reduce(
        (max, line) => Math.max(max, line.sort + 1),
        0,
      );
      for (const line of virtual.lines) {
        const priced = byId.get(line.id);
        const quantity = BigInt(line.after);
        const per = (total: bigint) => (quantity > 0n ? total / quantity : 0n);
        const prices = priced
          ? {
              unit_price_net_amount: amount(per(priced.taxed.net)),
              unit_price_gross_amount: amount(per(priced.taxed.gross)),
              line_subtotal_net_amount: amount(priced.taxed.net),
              line_subtotal_gross_amount: amount(priced.taxed.gross),
              order_discount_allocated_amount: amount(priced.orderAllocated),
              total_price_net_amount: amount(priced.taxed.net),
              total_price_gross_amount: amount(priced.taxed.gross),
              tax_rate: amount(priced.taxed.rate),
              tax_amount: amount(priced.taxed.tax),
            }
          : {
              line_subtotal_net_amount: amount(0n),
              line_subtotal_gross_amount: amount(0n),
              order_discount_allocated_amount: amount(0n),
              total_price_net_amount: amount(0n),
              total_price_gross_amount: amount(0n),
              tax_amount: amount(0n),
            };
        if (line.row === null) {
          if (!priced || !line.variantId) continue;
          added.add(line.id);
          allocate.set(line.id, line.after);
          await db.insert(schema.orderLine).values({
            id: line.id,
            environment_id: order.environment_id,
            order_id: order.id,
            sort: sort++,
            variant_id: line.variantId,
            product_id: priced.productId,
            product_type_kind:
              priced.productKind === null || priced.productKind === 'bundle'
                ? 'standard'
                : priced.productKind,
            product_name: (priced.productName ?? '').slice(0, 250),
            variant_name: (priced.variantName ?? '').slice(0, 255),
            sku: priced.sku,
            tax_class_id: priced.taxClassId,
            is_shipping_required: priced.isShippingRequired,
            weight_grams: priced.unitWeightGrams,
            quantity: line.after,
            base_unit_price_amount: amount(priced.baseUnit),
            undiscounted_unit_price_net_amount: amount(per(priced.taxed.undiscountedNet)),
            undiscounted_unit_price_gross_amount: amount(per(priced.taxed.undiscountedGross)),
            undiscounted_total_price_net_amount: amount(priced.taxed.undiscountedNet),
            undiscounted_total_price_gross_amount: amount(priced.taxed.undiscountedGross),
            unit_discount_amount: amount(per(priced.lineDiscount)),
            unit_price_net_amount: amount(per(priced.taxed.net)),
            unit_price_gross_amount: amount(per(priced.taxed.gross)),
            ...prices,
            is_price_overridden: line.override !== null,
            price_override_reason: line.override?.reason.slice(0, 255) ?? null,
            created_by_type: actor.type as schema.OrderLineRow['created_by_type'],
            created_by_id: actor.id,
            ...actorColumns(context),
          });
          continue;
        }
        const row = line.row;
        const delta = line.after - line.before;
        if (delta > 0) allocate.set(row.id, delta);
        if (delta < 0) release.push({ id: row.id, quantity: -delta });
        const overridden = line.override
          ? (repriced.add(row.id),
            {
              base_unit_price_amount: priced ? amount(priced.baseUnit) : line.override.price,
              undiscounted_unit_price_net_amount: amount(
                priced ? per(priced.taxed.undiscountedNet) : 0n,
              ),
              undiscounted_unit_price_gross_amount: amount(
                priced ? per(priced.taxed.undiscountedGross) : 0n,
              ),
              undiscounted_total_price_net_amount: amount(priced?.taxed.undiscountedNet ?? 0n),
              undiscounted_total_price_gross_amount: amount(priced?.taxed.undiscountedGross ?? 0n),
              unit_discount_amount: amount(0n),
              unit_discount_type: null,
              unit_discount_value: null,
              unit_discount_reason: null,
              is_price_overridden: true,
              price_override_reason: line.override.reason.slice(0, 255),
            })
          : {
              undiscounted_total_price_net_amount: amount(
                units(row.undiscounted_unit_price_net_amount) * quantity,
              ),
              undiscounted_total_price_gross_amount: amount(
                units(row.undiscounted_unit_price_gross_amount) * quantity,
              ),
            };
        await db
          .update(schema.orderLine)
          .set({
            ...(delta > 0 ? { quantity: row.quantity + delta } : {}),
            ...(delta < 0 ? { quantity_cancelled: row.quantity_cancelled - delta } : {}),
            ...overridden,
            ...prices,
            ...actorColumns(context),
          })
          .where(eq(schema.orderLine.id, row.id));
      }

      // Discounts: kept order discounts take their rescaled amount (BR-F18-30), line discounts
      // of existing lines scale with the quantity, new ones come from the pricing.
      const discounts = await db
        .select()
        .from(schema.orderDiscount)
        .where(eq(schema.orderDiscount.order_id, order.id));
      const kept = keptDiscountOf(result);
      const repriceShipping = virtual.deliveryChanged || edit.recompute_shipping;
      const lineById = new Map(virtual.lines.map((line) => [line.id, line]));
      for (const discount of discounts) {
        if (discount.scope === 'order') {
          const match = kept.get(discount.id);
          if (!match) {
            await db.delete(schema.orderDiscount).where(eq(schema.orderDiscount.id, discount.id));
            continue;
          }
          await db
            .update(schema.orderDiscount)
            .set({
              amount: amount(match.amount),
              allocations: match.allocations.map((allocation) => ({
                order_line_id: allocation.lineId,
                amount: amount(allocation.amount),
              })),
            })
            .where(eq(schema.orderDiscount.id, discount.id));
        } else if (discount.scope === 'line' && discount.order_line_id) {
          const line = lineById.get(discount.order_line_id);
          if (!line) continue;
          if (repriced.has(discount.order_line_id)) {
            await db.delete(schema.orderDiscount).where(eq(schema.orderDiscount.id, discount.id));
          } else if (line.after !== line.before) {
            await db
              .update(schema.orderDiscount)
              .set({ amount: scaledAmount(discount.amount, line.before, line.after, decimals) })
              .where(eq(schema.orderDiscount.id, discount.id));
          }
        } else if (discount.scope === 'shipping' && repriceShipping) {
          await db.delete(schema.orderDiscount).where(eq(schema.orderDiscount.id, discount.id));
        }
      }
      for (const discount of result.discounts) {
        const fresh =
          (discount.scope === 'order' && !(discount.reason ?? '').startsWith(KEEP)) ||
          (discount.scope === 'line' && discount.lineId !== null && added.has(discount.lineId)) ||
          (discount.scope === 'shipping' && repriceShipping);
        if (!fresh || discount.amount === 0n) continue;
        await db.insert(schema.orderDiscount).values({
          environment_id: order.environment_id,
          order_id: order.id,
          scope: discount.scope,
          order_line_id: discount.scope === 'line' ? discount.lineId : null,
          source: discount.source,
          source_id: discount.sourceId,
          promotion_rule_id: discount.promotionRuleId,
          voucher_code: discount.voucherCode,
          voucher_code_id: discount.voucherCodeId,
          discount_class:
            discount.discountClass ?? (discount.scope === 'line' ? 'line' : discount.scope),
          promotion_type: discount.promotionType,
          name: discount.name.slice(0, 255),
          reason: discount.reason?.slice(0, 500) ?? null,
          value_type: discount.valueType,
          value: amount(discount.value),
          amount: amount(discount.amount),
          currency: order.currency,
          allocations: discount.allocations.map((allocation) => ({
            order_line_id: allocation.lineId,
            amount: amount(allocation.amount),
          })),
          quantity_affected: discount.quantityAffected,
          application_count: discount.applicationCount,
          is_gift_reward: discount.isGiftReward,
          created_by_type: actor.type as schema.OrderDiscountRow['created_by_type'],
          created_by_id: actor.id,
        });
      }

      // Totals: the lines and the order discounts from the pricing; the shipping keeps its
      // undiscounted price and discount unless the delivery was priced again.
      const totals = result.totals;
      const delivery = result.delivery.status === 'valid' ? result.delivery : null;
      const shippingDiscount = repriceShipping
        ? totals.shippingDiscount
        : units(order.shipping_discount_amount);
      const shippingUndiscountedNet = repriceShipping
        ? totals.shipping.undiscountedNet
        : units(order.undiscounted_shipping_net_amount);
      const shippingUndiscountedGross = repriceShipping
        ? totals.shipping.undiscountedGross
        : units(order.undiscounted_shipping_gross_amount);
      const collectDue =
        action.type === 'collect' && action.mode !== 'manual'
          ? new Date(now.getTime() + PAYMENT_DUE_MS)
          : null;
      const methodId = delivery?.snapshot.shipping_method_id
        ? (decodePublicId('shm', delivery.snapshot.shipping_method_id) ?? null)
        : null;
      const collectionPointId =
        delivery?.option.type === 'collection_point' && delivery.snapshot.pickup_warehouse_id
          ? (decodePublicId('wh', delivery.snapshot.pickup_warehouse_id) ?? null)
          : null;
      const [updated] = await db
        .update(schema.salesOrder)
        .set({
          customer_email: virtual.email,
          shipping_address: virtual.shippingAddress,
          billing_address: virtual.billingAddress,
          requires_shipping: totals.requiresShipping,
          undiscounted_subtotal_net_amount: amount(newTotals.subtotalUndiscountedNet),
          undiscounted_subtotal_gross_amount: amount(newTotals.subtotalUndiscountedGross),
          subtotal_net_amount: amount(totals.subtotalNet),
          subtotal_gross_amount: amount(totals.subtotalGross),
          line_discount_amount: amount(newTotals.lineDiscount),
          order_discount_amount: amount(totals.orderDiscount),
          undiscounted_shipping_net_amount: amount(shippingUndiscountedNet),
          undiscounted_shipping_gross_amount: amount(shippingUndiscountedGross),
          shipping_net_amount: amount(totals.shipping.net),
          shipping_gross_amount: amount(totals.shipping.gross),
          shipping_discount_amount: amount(shippingDiscount),
          shipping_tax_rate: amount(totals.shipping.rate),
          shipping_tax_amount: amount(totals.shipping.tax),
          total_net_amount: amount(totals.totalNet),
          total_gross_amount: amount(totals.totalGross),
          total_tax_amount: amount(totals.taxTotal),
          undiscounted_total_net_amount: amount(
            newTotals.subtotalUndiscountedNet + shippingUndiscountedNet,
          ),
          undiscounted_total_gross_amount: amount(
            newTotals.subtotalUndiscountedGross + shippingUndiscountedGross,
          ),
          total_discount_amount: amount(
            newTotals.lineDiscount + totals.orderDiscount + shippingDiscount,
          ),
          ...(repriceShipping && delivery
            ? {
                delivery_type: delivery.option.type,
                shipping_method_id: methodId,
                shipping_method_name: delivery.option.name.slice(0, 255),
                shipping_tax_class_id: delivery.taxClassId,
                collection_point_warehouse_id: collectionPointId,
                delivery_snapshot: {
                  ...delivery.snapshot,
                  price_amount: amount(delivery.price),
                  price_overridden: delivery.overridden,
                  price_override_reason: virtual.delivery?.reason ?? null,
                },
              }
            : {}),
          total_weight_grams: totals.weightGrams.toFixed(3),
          lines_count: totals.linesCount,
          items_quantity: totals.itemsQuantity,
          ...(collectDue ? { payment_due_at: collectDue } : {}),
          edit_count: sql`${schema.salesOrder.edit_count} + 1`,
          last_edited_at: now,
          version: sql`${schema.salesOrder.version} + 1`,
          updated_at: now,
          ...actorColumns(context),
        })
        .where(eq(schema.salesOrder.id, order.id))
        .returning();
      if (!updated) throw new ApiError({ code: 'INTERNAL' });

      // BR-F18-33: stock follows the open quantities (an unpaid order that allocates on payment
      // has nothing allocated yet).
      const environment = environmentOf(context);
      const ledger = {
        requestId: context.requestId,
        principal: context.principal,
        ...(context.via ? { via: context.via } : {}),
        environmentId: environment.id,
        environmentKind: environment.kind,
      };
      const policy = await loadPolicy(order.channel_id);
      const allocated = policy.allocateOn !== 'payment' || order.charge_status === 'full';
      if (allocated && allocate.size > 0) {
        const fresh = await draftLines(order.id);
        const ship = virtual.shippingAddress;
        await allocator().allocate(
          ledger,
          {
            id: order.id,
            ...(order.number ? { number: order.number } : {}),
            channelId: order.channel_id,
            origin: order.origin,
            ...(ship?.country
              ? {
                  destination: {
                    country: ship.country,
                    ...(ship.country_area ? { country_area: ship.country_area } : {}),
                    ...(ship.postal_code ? { postal_code: ship.postal_code } : {}),
                  },
                }
              : {}),
            ...(updated.collection_point_warehouse_id
              ? { pickupWarehouseId: updated.collection_point_warehouse_id }
              : {}),
            lines: fresh.flatMap((line) =>
              allocate.has(line.id) && line.variant_id
                ? [
                    {
                      id: line.id,
                      variantId: line.variant_id,
                      quantity: line.quantity - line.quantity_cancelled - line.quantity_fulfilled,
                    },
                  ]
                : [],
            ),
          },
          { source: 'edit', allowOversell: input.allow_oversell, extra: allocate },
        );
      }
      if (allocated) {
        for (const entry of release) await deps.stock.deallocate(context, entry.id, entry.quantity);
      }

      // §8.3 with the new total, then the balance (BR-F18-32).
      let current = (await recomputePayment(deps, context, order.id))?.order ?? updated;
      let refundId: string | null = null;
      const notify = input.notify_customer ?? edit.notify_customer;
      if (action.type === 'refund') {
        const charged = units(current.total_charged_amount);
        const refundAmount = -balance < charged ? -balance : charged;
        const refund = await deps.refunds.grantCancellationRefund(context, current, {
          amount: refundAmount,
          execute: action.mode === 'auto_refund',
          lines: [],
          settlement: true,
          edit: { id: edit.id, reason: edit.reason, notifyCustomer: notify },
        });
        refundId = refund?.refundId ?? null;
        current =
          (
            await db.select().from(schema.salesOrder).where(eq(schema.salesOrder.id, order.id))
          )[0] ?? current;
      }
      current = await recomputeStatus(deps, context, current);

      const summary = virtual.counts;
      const balanceAction = {
        type: action.type,
        mode: action.type === 'none' ? null : action.mode,
        amount: amount(balance < 0n ? -balance : balance),
      };
      await db
        .update(schema.orderEdit)
        .set({
          status: 'committed',
          committed_at: now,
          preview,
          balance_action: balanceAction,
          notify_customer: notify,
          updated_at: now,
          ...actorColumns(context),
        })
        .where(eq(schema.orderEdit.id, edit.id));
      await recordEvent(context, current, 'edit_committed', {
        data: {
          edit_id: encodePublicId('oed', edit.id),
          summary,
          total_before: order.total_gross_amount,
          total_after: current.total_gross_amount,
          balance: preview.balance,
        },
        occurred_at: now,
      });
      await writeAudit(deps.audit, context, {
        operation: 'order.edit_commit',
        action: 'update',
        resource: { type: 'order', id: order.id, display: order.number ?? order.id },
        before: order,
        after: current,
        context: {
          edit_id: edit.id,
          operations: summary,
          balance: preview.balance,
          balance_action: balanceAction,
          allow_oversell: input.allow_oversell,
        },
      });

      const view = await loadView(current);
      const lineSummary = (rows: { id: string; variant_id: string | null; open: number }[]) =>
        rows.map((row) => ({
          line_id: orlId(row.id),
          variant_id: row.variant_id ? encodePublicId('var', row.variant_id) : null,
          quantity: row.open,
        }));
      const options = { channelId: order.channel_id, isTest: order.is_test };
      const snapshot = eventData(await presentOrder(view, new Set()));
      await emitOrder(context, orderUpdated.type, order.id, snapshot, {
        ...options,
        changes: {
          lines: [
            lineSummary(
              virtual.lines
                .filter((line) => line.row !== null)
                .map((line) => ({ id: line.id, variant_id: line.variantId, open: line.before })),
            ),
            lineSummary(
              virtual.lines.map((line) => ({
                id: line.id,
                variant_id: line.variantId,
                open: line.after,
              })),
            ),
          ],
          total_gross_amount: [order.total_gross_amount, current.total_gross_amount],
          ...(virtual.shippingAddressChanged
            ? { shipping_address: [order.shipping_address, current.shipping_address] }
            : {}),
          ...(virtual.billingAddressChanged
            ? { billing_address: [order.billing_address, current.billing_address] }
            : {}),
          ...(virtual.emailChanged
            ? { customer_email: [order.customer_email, current.customer_email] }
            : {}),
        },
      });
      await emitOrder(
        context,
        orderEdited.type,
        order.id,
        {
          order_id: ordId(order.id),
          order_number: order.number,
          edit_id: encodePublicId('oed', edit.id),
          operations: summary,
          totals_before: preview.totals_before,
          totals_after: preview.totals_after,
          balance: preview.balance,
          currency: order.currency,
        },
        options,
      );
      return {
        ...(await presentOrder(view, context.principal.permissions)),
        edit_id: encodePublicId('oed', edit.id),
        refund_id: refundId ? encodePublicId('rfd', refundId) : null,
        payment_link: null,
      };
    }) satisfies OperationHandler<typeof orderEditCommit>,
  };
}
