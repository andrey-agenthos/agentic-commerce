import {
  ApiError,
  decodePublicId,
  encodePublicId,
  orderError,
  type OrderEdit,
  type OrderEditOperation,
  type OrderEditPreview,
} from '@commerce/contracts';
import { and, db, eq, newId, schema } from '@commerce/db';
import type { DocumentResult, PricingDocument } from '../checkout/pricing/document.js';
import { currencyDecimals } from '../checkout/pricing/pipeline.js';
import type { ManualDiscountInput } from '../checkout/pricing/steps.js';
import type { OperationContext } from '../gateway/handlers.js';
import { resolveInventoryDependencies } from '../inventory/ports.js';
import { reservationService } from '../inventory/reservations.js';
import { divRoundHalfUp, formatDecimal, parseDecimal, roundCurrency } from '../shipping/money.js';
import { contactPhone, draftLines, draftStateOf, pricingAddress } from './drafts.js';
import { chargeBasisOf, refundTotals } from './payment-status.js';
import type { OrderDependencies } from './ports.js';
import { loadOrderSettings } from './settings.js';
import type { OrderRow } from './support.js';

// F18 §8.7 staged order edits (slice F18.10). The staged operations are applied to an in-memory
// copy of the order and priced with F15.15 `calculateDocument` (surface `order_edit`): existing
// lines go in at the price the customer pays per unit (BR-F18-30: snapshot prices are kept, their
// line discounts stay as stored), added lines at the current price, the order's discounts as
// staff discounts rescaled to the new subtotal (or the F13 engine again with
// `reevaluate_discounts`), the shipping at its current price unless the delivery changes, and
// taxes over everything (the address may have changed).

type LineRow = schema.OrderLineRow;
type DiscountRow = schema.OrderDiscountRow;
export type EditRow = schema.OrderEditRow;

export const amount = (value: bigint) => formatDecimal(value, 4);
export const units = (value: string | null | undefined) => parseDecimal(value ?? '0');
const max0 = (value: bigint) => (value > 0n ? value : 0n);

/** Marks an existing order discount passed to F13 as a staff discount (rescaled, §8.7). */
export const KEEP = 'order_discount:';

export type VirtualLine = {
  id: string;
  row: LineRow | null;
  variantId: string | null;
  /** Open units before (ordered − cancelled); 0 for an added line. */
  before: number;
  after: number;
  locked: number;
  override: { price: string; reason: string } | null;
};

export type VirtualOrder = {
  lines: VirtualLine[];
  removedDiscounts: Set<string>;
  manualOrderDiscounts: { valueType: 'fixed' | 'percentage'; value: string; reason: string }[];
  shippingAddress: schema.OrderAddress | null;
  billingAddress: schema.OrderAddress | null;
  email: string | null;
  /** The F17 option (`shm_…` for a shipping method) and its raw method id. */
  delivery: (NonNullable<PricingDocument['delivery']> & { reason?: string | null }) | null;
  shippingAddressChanged: boolean;
  billingAddressChanged: boolean;
  deliveryChanged: boolean;
  emailChanged: boolean;
  counts: Record<string, number>;
};

export const openUnits = (line: LineRow) => line.quantity - line.quantity_cancelled;
export const lockedUnits = (line: LineRow) =>
  line.quantity_fulfilled + line.quantity_in_pending_fulfillments;

function invalidOperation(index: number, code: string, field?: string): ApiError {
  return orderError('INVALID_EDIT_OPERATION', `operations.${String(index)}${field ?? ''}`, {
    index,
    code,
  });
}

export function assertPermission(context: OperationContext, permission: string): void {
  if (!context.principal.permissions.has(permission)) {
    throw new ApiError({
      code: 'PERMISSION_DENIED',
      details: { missing_permissions: [permission], reason: 'missing_permissions' },
    });
  }
}

const SHIPPED: ReadonlySet<OrderRow['shipment_status']> = new Set([
  'partially_shipped',
  'shipped',
  'partially_delivered',
  'delivered',
]);

/** The delivery of a placed order as an F17 option reference. */
export function orderDelivery(order: OrderRow): VirtualOrder['delivery'] {
  const snapshot = order.delivery_snapshot as {
    option_id?: string;
    pickup_point_snapshot?: { id?: string } | null;
  } | null;
  const optionId =
    snapshot?.option_id ??
    (order.shipping_method_id ? encodePublicId('shm', order.shipping_method_id) : null);
  if (!optionId) return null;
  return {
    optionId,
    methodId: order.shipping_method_id,
    priceOverride: null,
    pickupPointId: snapshot?.pickup_point_snapshot?.id ?? null,
  };
}

/** Checks every operation against the order and folds them into the virtual order (§8.7). */
export function applyOperations(
  order: OrderRow,
  lines: readonly LineRow[],
  discounts: readonly DiscountRow[],
  operations: readonly OrderEditOperation[],
  context: OperationContext,
): VirtualOrder {
  const virtual: VirtualOrder = {
    lines: lines
      .filter((line) => openUnits(line) > 0)
      .map((line) => ({
        id: line.id,
        row: line,
        variantId: line.variant_id,
        before: openUnits(line),
        after: openUnits(line),
        locked: lockedUnits(line),
        override: null,
      })),
    removedDiscounts: new Set(),
    manualOrderDiscounts: [],
    shippingAddress: order.shipping_address,
    billingAddress: order.billing_address,
    email: order.customer_email,
    delivery: orderDelivery(order),
    shippingAddressChanged: false,
    billingAddressChanged: false,
    deliveryChanged: false,
    emailChanged: false,
    counts: {},
  };
  const lineOf = (index: number, reference: string) => {
    const id = decodePublicId('orl', reference);
    const line = id === undefined ? undefined : virtual.lines.find((entry) => entry.id === id);
    if (!line) throw invalidOperation(index, 'LINE_NOT_FOUND', '.order_line_id');
    return line;
  };
  operations.forEach((operation, index) => {
    virtual.counts[operation.op] = (virtual.counts[operation.op] ?? 0) + 1;
    switch (operation.op) {
      case 'add_line': {
        const variantId = decodePublicId('var', operation.variant_id);
        if (variantId === undefined) {
          throw invalidOperation(index, 'VARIANT_NOT_IN_CHANNEL', '.variant_id');
        }
        const override = operation.price_override ?? null;
        if (override !== null) {
          assertPermission(context, 'draft_orders:override_price');
          if (!operation.reason) throw invalidOperation(index, 'REASON_REQUIRED', '.reason');
        }
        const id = operation.line_id ? decodePublicId('orl', operation.line_id) : undefined;
        virtual.lines.push({
          id: id ?? newId(),
          row: null,
          variantId,
          before: 0,
          after: operation.quantity,
          locked: 0,
          override: override === null ? null : { price: override, reason: operation.reason ?? '' },
        });
        break;
      }
      case 'update_quantity': {
        const line = lineOf(index, operation.order_line_id);
        if (operation.quantity < line.locked) {
          throw invalidOperation(index, 'QUANTITY_BELOW_FULFILLED', '.quantity');
        }
        if (line.row === null && operation.quantity === 0) {
          virtual.lines = virtual.lines.filter((entry) => entry !== line);
        } else line.after = operation.quantity;
        break;
      }
      case 'remove_line': {
        const line = lineOf(index, operation.order_line_id);
        if (line.row === null) virtual.lines = virtual.lines.filter((entry) => entry !== line);
        else line.after = line.locked;
        break;
      }
      case 'override_price': {
        assertPermission(context, 'draft_orders:override_price');
        const line = lineOf(index, operation.order_line_id);
        line.override = { price: operation.unit_price, reason: operation.reason };
        break;
      }
      case 'add_manual_discount':
        assertPermission(context, 'discounts:apply_manual');
        virtual.manualOrderDiscounts.push({
          valueType: operation.value_type,
          value: operation.value,
          reason: operation.reason,
        });
        break;
      case 'remove_discount': {
        const id =
          decodePublicId('odi', operation.order_discount_id) ?? operation.order_discount_id;
        const found = discounts.find(
          (discount) => discount.id === id && discount.scope === 'order',
        );
        if (!found) throw invalidOperation(index, 'DISCOUNT_NOT_FOUND', '.order_discount_id');
        virtual.removedDiscounts.add(found.id);
        break;
      }
      case 'set_shipping_address':
        // BR-F18-31: only until the first shipment left.
        if (SHIPPED.has(order.shipment_status)) {
          throw invalidOperation(index, 'ADDRESS_CHANGE_NOT_ALLOWED', '.address');
        }
        virtual.shippingAddress = operation.address as schema.OrderAddress;
        virtual.shippingAddressChanged = true;
        break;
      case 'set_billing_address':
        virtual.billingAddress = operation.address as schema.OrderAddress;
        virtual.billingAddressChanged = true;
        break;
      case 'set_delivery': {
        if (operation.price_override !== undefined && operation.price_override !== null) {
          assertPermission(context, 'draft_orders:override_price');
          if (!operation.reason) throw invalidOperation(index, 'REASON_REQUIRED', '.reason');
        }
        virtual.delivery = {
          optionId: operation.option_id,
          methodId: operation.option_id.startsWith('shm_')
            ? (decodePublicId('shm', operation.option_id) ?? null)
            : null,
          priceOverride: operation.price_override ?? null,
          pickupPointId: operation.pickup_point_id ?? null,
          reason: operation.reason ?? null,
        };
        virtual.deliveryChanged = true;
        break;
      }
      case 'set_customer_email':
        virtual.email = operation.email;
        virtual.emailChanged = virtual.email !== order.customer_email;
        break;
    }
  });
  return virtual;
}

/** The unit price the customer pays for an existing line before order discounts (entered basis). */
const keptUnitPrice = (line: LineRow) =>
  amount(max0(units(line.base_unit_price_amount) - units(line.unit_discount_amount)));

/** The shipping price the customer pays now (entered basis, after shipping discounts). */
const keptShippingPrice = (order: OrderRow) =>
  order.prices_entered_with_tax ? order.shipping_gross_amount : order.shipping_net_amount;

export function editDocument(
  order: OrderRow,
  discounts: readonly DiscountRow[],
  virtual: VirtualOrder,
  edit: Pick<EditRow, 'reevaluate_discounts' | 'recompute_shipping'>,
  input: { decimals: number; now: Date },
): PricingDocument {
  const orderScope = discounts.filter(
    (discount) => discount.scope === 'order' && !virtual.removedDiscounts.has(discount.id),
  );
  // Rescaled (default) or, re-evaluating, only the staff discounts stay as they are (BR-F18-30).
  const kept = orderScope.filter(
    (discount) => !edit.reevaluate_discounts || discount.source === 'manual',
  );
  const manual: ManualDiscountInput[] = [
    ...kept.map((discount) => ({
      scope: 'order' as const,
      lineId: null,
      valueType:
        discount.value_type === 'percentage' ? ('percentage' as const) : ('fixed' as const),
      value: discount.value_type === 'percentage' ? discount.value : discount.amount,
      reason: `${KEEP}${discount.id}`,
    })),
    ...virtual.manualOrderDiscounts.map((discount) => ({
      scope: 'order' as const,
      lineId: null,
      ...discount,
    })),
  ];
  const codes = edit.reevaluate_discounts
    ? [
        ...new Set(
          discounts.flatMap((discount) =>
            discount.voucher_code && !virtual.removedDiscounts.has(discount.id)
              ? [discount.voucher_code]
              : [],
          ),
        ),
      ]
    : [];
  const repriceShipping = virtual.deliveryChanged || edit.recompute_shipping;
  return {
    surface: 'order_edit',
    environmentId: order.environment_id,
    documentId: order.id,
    channelId: order.channel_id,
    currency: order.currency,
    decimals: input.decimals,
    customerId: order.customer_id,
    email: virtual.email,
    locale: order.customer_locale,
    shippingAddress: pricingAddress(virtual.shippingAddress),
    // An order placed with "No shipping required" stays so until a delivery is chosen.
    noShipping: virtual.delivery === null && draftStateOf(order).no_shipping,
    billingAddress: pricingAddress(virtual.billingAddress),
    lines: virtual.lines
      .filter((line) => line.after > 0)
      .map((line) => ({
        lineId: line.id,
        variantId: line.variantId,
        quantity: line.after,
        priceOverride: line.override
          ? line.override.price
          : line.row
            ? keptUnitPrice(line.row)
            : null,
        frozenUnitPrice: null,
        snapshotUnitPrice: line.row?.base_unit_price_amount ?? null,
        ...(line.row
          ? {
              snapshot: {
                productId: line.row.product_id,
                productName: line.row.product_name,
                variantName: line.row.variant_name,
                sku: line.row.sku,
                taxClassId: line.row.tax_class_id,
                isShippingRequired: line.row.is_shipping_required,
              },
            }
          : {}),
      })),
    voucherCodes: codes,
    manualDiscounts: manual,
    delivery: virtual.delivery
      ? {
          optionId: virtual.delivery.optionId,
          methodId: virtual.delivery.methodId,
          priceOverride: repriceShipping
            ? virtual.delivery.priceOverride
            : keptShippingPrice(order),
          pickupPointId: virtual.delivery.pickupPointId ?? null,
        }
      : null,
    phone: contactPhone(order.customer_phone, virtual.shippingAddress),
    metadata: order.metadata,
    now: input.now,
  };
}

/** The F13 result discount that carries an existing order discount (by its marker). */
export function keptDiscountOf(
  result: DocumentResult,
): Map<string, DocumentResult['discounts'][number]> {
  const kept = new Map<string, DocumentResult['discounts'][number]>();
  for (const discount of result.discounts) {
    if (discount.source === 'manual' && discount.reason?.startsWith(KEEP)) {
      kept.set(discount.reason.slice(KEEP.length), discount);
    }
  }
  return kept;
}

/** Line-scope discounts of an existing line scale with its open quantity. */
export const scaledAmount = (value: string, before: number, after: number, decimals: number) =>
  before === 0
    ? amount(0n)
    : amount(roundCurrency(divRoundHalfUp(units(value) * BigInt(after), BigInt(before)), decimals));

export type EditComputation = {
  virtual: VirtualOrder;
  result: DocumentResult;
  preview: OrderEditPreview;
  decimals: number;
  newTotals: {
    lineDiscount: bigint;
    subtotalUndiscountedNet: bigint;
    subtotalUndiscountedGross: bigint;
  };
};

type StagedEdit = Pick<EditRow, 'operations' | 'reevaluate_discounts' | 'recompute_shipping'>;

/** Prices the order as the staged operations leave it. */
export async function priceEdit(
  deps: Pick<OrderDependencies, 'draftPricing' | 'now'>,
  context: OperationContext,
  order: OrderRow,
  edit: StagedEdit,
) {
  const now = deps.now();
  const lines = await draftLines(order.id);
  const discounts = await db
    .select()
    .from(schema.orderDiscount)
    .where(eq(schema.orderDiscount.order_id, order.id));
  const operations = edit.operations as unknown as OrderEditOperation[];
  const virtual = applyOperations(order, lines, discounts, operations, context);
  const decimals = await currencyDecimals(order.currency);
  const document = editDocument(order, discounts, virtual, edit, { decimals, now });
  const result = await deps.draftPricing.calculate(document);
  return { operations, virtual, decimals, document, result };
}

/** The §8.7 `edit_preview`: prices the virtual order and compares it with the order. */
export async function computeEdit(
  deps: Pick<OrderDependencies, 'draftPricing' | 'now'>,
  context: OperationContext,
  order: OrderRow,
  edit: StagedEdit,
): Promise<EditComputation> {
  const { operations, virtual, decimals, result } = await priceEdit(deps, context, order, edit);

  // New lines must be sellable in the channel (VARIANT_NOT_IN_CHANNEL at their operation).
  const added = new Set(virtual.lines.filter((line) => line.row === null).map((line) => line.id));
  for (const priced of result.lines) {
    if (!added.has(priced.lineId) || priced.purchasable) continue;
    const index = operations.findIndex(
      (operation) =>
        operation.op === 'add_line' &&
        decodePublicId('var', operation.variant_id) === priced.variantId,
    );
    throw invalidOperation(Math.max(index, 0), 'VARIANT_NOT_IN_CHANNEL', '.variant_id');
  }
  // BR-F18-31: a delivery the (new) address cannot use needs a new delivery option.
  if (
    result.totals.requiresShipping &&
    (result.delivery.status === 'invalid' || result.delivery.status === 'missing')
  ) {
    throw orderError('INVALID_EDIT_OPERATION', 'operations', {
      index: Math.max(
        operations.findIndex(
          (operation) => operation.op === 'set_shipping_address' || operation.op === 'set_delivery',
        ),
        0,
      ),
      code: 'DELIVERY_OPTION_REQUIRED',
      ...(result.delivery.status === 'invalid' ? { reason: result.delivery.reason } : {}),
    });
  }

  // BR-F18-33: added and increased units against stock (the order's own allocations aside).
  const demand = virtual.lines.filter((line) => line.variantId && line.after > line.before);
  const shipping = virtual.shippingAddress;
  const problems =
    demand.length === 0
      ? []
      : await reservationService(resolveInventoryDependencies()).checkLines({
          channelId: order.channel_id,
          ...(shipping?.country
            ? {
                destination: {
                  country: shipping.country,
                  ...(shipping.country_area ? { country_area: shipping.country_area } : {}),
                  ...(shipping.postal_code ? { postal_code: shipping.postal_code } : {}),
                },
              }
            : {}),
          ...(order.collection_point_warehouse_id
            ? { pickupWarehouseId: order.collection_point_warehouse_id }
            : {}),
          authenticated: order.customer_id !== null,
          hasEmail: virtual.email !== null,
          lines: demand.map((line) => ({
            lineId: line.id,
            variantId: line.variantId ?? '',
            quantity: line.after - line.before,
          })),
        });

  const byId = new Map(result.lines.map((line) => [line.lineId, line]));
  let lineDiscount = 0n;
  let undiscountedNet = 0n;
  let undiscountedGross = 0n;
  const previewLines: OrderEditPreview['lines'] = [];
  for (const line of virtual.lines) {
    const priced = byId.get(line.id);
    const row = line.row;
    const after = BigInt(line.after);
    const unitAfter = priced && after > 0n ? amount(priced.taxed.gross / after) : amount(0n);
    if (row && !line.override) {
      lineDiscount += units(row.unit_discount_amount) * after;
      undiscountedNet += units(row.undiscounted_unit_price_net_amount) * after;
      undiscountedGross += units(row.undiscounted_unit_price_gross_amount) * after;
    } else if (priced) {
      lineDiscount += priced.lineDiscount;
      undiscountedNet += priced.taxed.undiscountedNet;
      undiscountedGross += priced.taxed.undiscountedGross;
    }
    const priceChanged = line.override !== null;
    previewLines.push({
      order_line_id: encodePublicId('orl', line.id),
      variant_id: line.variantId ? encodePublicId('var', line.variantId) : null,
      sku: row?.sku ?? priced?.sku ?? null,
      product_name: row?.product_name ?? priced?.productName ?? '',
      variant_name: row?.variant_name ?? priced?.variantName ?? '',
      change:
        row === null
          ? 'added'
          : line.after === line.locked && line.after < line.before
            ? 'removed'
            : line.after !== line.before || priceChanged
              ? 'changed'
              : 'unchanged',
      quantity_before: line.before,
      quantity_after: line.after,
      quantity_locked: line.locked,
      unit_price_before: row ? row.unit_price_gross_amount : null,
      unit_price_after: unitAfter,
      total_before: row ? row.total_price_gross_amount : null,
      total_after: priced ? amount(priced.taxed.gross) : amount(0n),
      price_overridden: line.override !== null || (row?.is_price_overridden ?? false),
    });
  }

  const totals = result.totals;
  const keepShipping = !(virtual.deliveryChanged || edit.recompute_shipping);
  const shippingDiscount = keepShipping
    ? units(order.shipping_discount_amount)
    : totals.shippingDiscount;
  const discountAfter = lineDiscount + totals.orderDiscount + shippingDiscount;
  const settings = await loadOrderSettings(order.channel_id);
  // BR-F18-32: the new charge basis minus the current one (§8.3).
  const refunds = await refundTotals(order.id);
  const basisBefore = chargeBasisOf(order, refunds.refundedToOriginal);
  const basisAfter = chargeBasisOf(
    { ...order, total_gross_amount: amount(totals.totalGross) },
    refunds.refundedToOriginal,
  );
  const balance = basisAfter - basisBefore;
  const preview: OrderEditPreview = {
    lines: previewLines,
    totals_before: {
      subtotal: order.subtotal_gross_amount,
      discount: order.total_discount_amount,
      shipping: order.shipping_gross_amount,
      tax: order.total_tax_amount,
      total: order.total_gross_amount,
    },
    totals_after: {
      subtotal: amount(totals.subtotalGross),
      discount: amount(discountAfter),
      shipping: amount(totals.shipping.gross),
      tax: amount(totals.taxTotal),
      total: amount(totals.totalGross),
    },
    shipping_address_changed: virtual.shippingAddressChanged,
    billing_address_changed: virtual.billingAddressChanged,
    delivery_changed: virtual.deliveryChanged,
    email_changed: virtual.emailChanged,
    stock_problems: problems.map((problem) => ({
      code: problem.code,
      variant_id: encodePublicId('var', problem.variantId),
      required: problem.required,
      available: problem.available,
      order_line_ids: problem.lineIds.map((id) => encodePublicId('orl', id)),
    })),
    tax_status: result.tax.status,
    balance: amount(balance),
    suggested_balance_action:
      balance > 0n
        ? { type: 'collect', mode: settings.edit_additional_payment_mode, amount: amount(balance) }
        : balance < 0n
          ? { type: 'refund', mode: settings.edit_refund_mode, amount: amount(-balance) }
          : { type: 'none', mode: null, amount: amount(0n) },
  };
  return {
    virtual,
    result,
    preview,
    decimals,
    newTotals: {
      lineDiscount,
      subtotalUndiscountedNet: undiscountedNet,
      subtotalUndiscountedGross: undiscountedGross,
    },
  };
}

export async function findEdit(
  reference: string,
  options: { lock?: boolean } = {},
): Promise<EditRow> {
  const id = decodePublicId('oed', reference);
  if (id === undefined) throw new ApiError({ code: 'NOT_FOUND', field: 'edit_id' });
  const query = db.select().from(schema.orderEdit).where(eq(schema.orderEdit.id, id));
  const [row] = options.lock ? await query.for('update') : await query;
  if (!row) throw new ApiError({ code: 'NOT_FOUND', field: 'edit_id' });
  return row;
}

/** An open edit whose time ran out is closed as `expired` (§5.16). */
export async function assertOpen(edit: EditRow, now: Date): Promise<void> {
  if (edit.status === 'open' && edit.expires_at <= now) {
    await db
      .update(schema.orderEdit)
      .set({ status: 'expired' })
      .where(and(eq(schema.orderEdit.id, edit.id), eq(schema.orderEdit.status, 'open')));
    throw orderError('EDIT_EXPIRED', 'edit_id', { status: 'expired' });
  }
  if (edit.status !== 'open') throw orderError('EDIT_EXPIRED', 'edit_id', { status: edit.status });
}

export function presentEdit(row: EditRow): OrderEdit {
  return {
    id: encodePublicId('oed', row.id),
    order_id: encodePublicId('ord', row.order_id),
    status: row.status,
    base_order_version: row.base_order_version,
    operations: row.operations as unknown as OrderEditOperation[],
    reevaluate_discounts: row.reevaluate_discounts,
    recompute_shipping: row.recompute_shipping,
    reason: row.reason,
    notify_customer: row.notify_customer,
    preview: (row.preview as OrderEditPreview | null) ?? null,
    balance_action: (row.balance_action as OrderEdit['balance_action']) ?? null,
    expires_at: row.expires_at.toISOString(),
    committed_at: row.committed_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}
