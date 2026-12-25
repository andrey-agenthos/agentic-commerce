import {
  ApiError,
  decodePublicId,
  encodePublicId,
  orderError,
  type DraftOrder,
} from '@commerce/contracts';
import { asc, db, eq, newId, schema, sql } from '@commerce/db';
import { environmentOf } from '../attributes/support.js';
import {
  documentAmount as amount,
  type DocumentResult,
  type PricingDocument,
} from '../checkout/pricing/document.js';
import { currencyDecimals } from '../checkout/pricing/pipeline.js';
import { DbCheckoutCustomers } from '../customers/checkout-customers.js';
import type { OperationContext } from '../gateway/handlers.js';
import type { OrderDependencies } from './ports.js';
import { loadView, presentOrder } from './present.js';
import { loadOrderSettings } from './settings.js';
import { actorColumns, chnId, cusId, findOrder, ordId, orlId, type OrderRow } from './support.js';

// F18 §8.6 draft orders (slice F18.4): the draft is a `sales_order` in status `draft` with its own
// `order_line` and `order_discount` rows. Every mutation prices it again through F15.15
// `pricing.calculate_document` (`DraftPricing`) and stores the result; `draft_state` keeps what has
// no column of its own (attached codes, the manual order discount, the chosen delivery) and the
// findings of the last pricing (code states, warnings, tax and delivery status).

type LineRow = schema.OrderLineRow;

export type ManualOrderDiscount = {
  value_type: 'fixed' | 'percentage';
  value: string;
  reason: string;
};

export type DraftDelivery = {
  /** The F17 option id (public, as `draft_order.delivery_options` lists it). */
  option_id: string;
  /** The raw shipping method id of the option, when it has one (F13 shipping conditions). */
  method_id: string | null;
  /** `<provider>:<external_id>` of an option that needs a pickup point. */
  pickup_point_id?: string | null;
  price_override: string | null;
  reason: string | null;
};

type Warning = DraftOrder['draft']['warnings'][number];

export type DraftState = {
  voucher_codes: {
    code: string;
    status: 'applied' | 'inactive' | 'invalid';
    error_code: string | null;
  }[];
  manual_order_discount: ManualOrderDiscount | null;
  delivery: DraftDelivery | null;
  /** BR-F18-23 "No shipping required"; the placed order keeps it for its edits. */
  no_shipping: boolean;
  warnings: Warning[];
  tax_status: DraftOrder['draft']['tax_status'];
  delivery_status: 'not_required' | 'missing' | 'invalid' | 'valid';
};

export function draftStateOf(row: Pick<OrderRow, 'draft_state'>): DraftState {
  const stored = row.draft_state as Partial<DraftState>;
  return {
    voucher_codes: stored.voucher_codes ?? [],
    manual_order_discount: stored.manual_order_discount ?? null,
    delivery: stored.delivery ?? null,
    no_shipping: stored.no_shipping ?? false,
    warnings: stored.warnings ?? [],
    tax_status: stored.tax_status ?? 'not_calculated',
    delivery_status: stored.delivery_status ?? 'not_required',
  };
}

/** Creator and updater columns of a new row. */
export const createdColumns = (context: OperationContext) => ({
  created_by_type: context.principal.actor.type as schema.SalesOrderRow['created_by_type'],
  created_by_id: context.principal.actor.id,
  ...actorColumns(context),
});

const units = (value: string | null | undefined) => {
  const text = value ?? '0';
  const negative = text.startsWith('-');
  const [whole = '0', fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const result = BigInt(whole) * 10_000n + BigInt((fraction + '0000').slice(0, 4));
  return negative ? -result : result;
};

/** The draft a reference names; any other order is NOT_FOUND here (§9.3 works on drafts only). */
export async function findDraft(
  deps: Pick<OrderDependencies, 'channels'>,
  context: OperationContext,
  reference: string,
  options: { lock?: boolean } = {},
): Promise<OrderRow> {
  const row = await findOrder(deps, context, environmentOf(context).id, reference, {
    ...options,
    includeDrafts: true,
  });
  if (row.status !== 'draft') throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
  return row;
}

export function draftLines(orderId: string): Promise<LineRow[]> {
  return db
    .select()
    .from(schema.orderLine)
    .where(eq(schema.orderLine.order_id, orderId))
    .orderBy(asc(schema.orderLine.sort), asc(schema.orderLine.created_at));
}

/** BR-F18-23: what a completion still needs, in the order of the spec. */
export function missingOf(row: OrderRow, state: DraftState): DraftOrder['draft']['missing'] {
  const missing: DraftOrder['draft']['missing'] = [];
  if (!row.customer_email) missing.push('email');
  if (!row.billing_address) missing.push('billing_address');
  if (row.requires_shipping && !row.shipping_address) missing.push('shipping_address');
  if (row.requires_shipping && state.delivery_status !== 'valid') missing.push('delivery');
  if (row.lines_count === 0) missing.push('lines');
  if (state.tax_status === 'error') missing.push('taxes');
  return missing;
}

/** The draft with its §9.3 `draft` part. */
export async function presentDraft(row: OrderRow, context: OperationContext): Promise<DraftOrder> {
  const order = await presentOrder(await loadView(row), context.principal.permissions);
  const state = draftStateOf(row);
  return {
    ...order,
    draft: {
      expires_at: row.draft_expires_at?.toISOString() ?? null,
      prices_frozen_until: row.prices_frozen_until?.toISOString() ?? null,
      voucher_codes: state.voucher_codes,
      no_shipping: state.no_shipping,
      missing: missingOf(row, state),
      warnings: state.warnings,
      tax_status: state.tax_status,
      tax_error: row.tax_error,
      payment_link_outstanding: row.payment_link_sent_at !== null,
    },
  };
}

/** The phone a delivery that needs one uses (BR-F17-18): the recipient's, else the customer's. */
export const contactPhone = (
  customerPhone: string | null,
  address: schema.OrderAddress | null,
): string | null => address?.phone?.trim() || customerPhone?.trim() || null;

/** An order address as the pricing steps read it. */
export function pricingAddress(
  address: schema.OrderAddress | null | undefined,
): schema.CheckoutAddress | null {
  if (!address?.country) return null;
  return {
    first_name: address.first_name ?? null,
    last_name: address.last_name ?? null,
    company_name: address.company_name ?? null,
    street_address_1: address.street_address_1,
    street_address_2: address.street_address_2 ?? null,
    city: address.city,
    city_area: address.city_area ?? null,
    postal_code: address.postal_code ?? null,
    country: address.country,
    country_area: address.country_area ?? null,
    phone: address.phone ?? null,
    vat_id: address.vat_id ?? null,
    validation_status: address.validation_status ?? 'unvalidated',
    is_partial: false,
  };
}

/** The manual discounts of a document: per line from `order_line`, the order one from the state. */
export function manualDiscountsOf(
  lines: readonly LineRow[],
  orderDiscount: ManualOrderDiscount | null,
): PricingDocument['manualDiscounts'] {
  return [
    ...lines.flatMap((line) =>
      line.unit_discount_type && line.unit_discount_value && line.unit_discount_reason
        ? [
            {
              scope: 'line' as const,
              lineId: line.id,
              valueType:
                line.unit_discount_type === 'percentage'
                  ? ('percentage' as const)
                  : ('fixed' as const),
              value: line.unit_discount_value,
              reason: line.unit_discount_reason,
            },
          ]
        : [],
    ),
    ...(orderDiscount
      ? [
          {
            scope: 'order' as const,
            lineId: null,
            valueType: orderDiscount.value_type,
            value: orderDiscount.value,
            reason: orderDiscount.reason,
          },
        ]
      : []),
  ];
}

/** The document F15 prices (§8.6 "draft recalculation"). */
export function documentOf(
  row: OrderRow,
  lines: readonly LineRow[],
  state: DraftState,
  input: { decimals: number; freezeHours: number; refresh: boolean; now: Date },
): PricingDocument {
  const frozenUntil = (line: LineRow) =>
    line.price_frozen_at ? line.price_frozen_at.getTime() + input.freezeHours * 3_600_000 : 0;
  return {
    surface: 'draft_order',
    environmentId: row.environment_id,
    documentId: row.id,
    channelId: row.channel_id,
    currency: row.currency,
    decimals: input.decimals,
    customerId: row.customer_id,
    email: row.customer_email,
    locale: row.customer_locale,
    shippingAddress: pricingAddress(row.shipping_address),
    noShipping: state.no_shipping,
    billingAddress: pricingAddress(row.billing_address),
    lines: lines.map((line) => ({
      lineId: line.id,
      variantId: line.variant_id,
      quantity: line.quantity,
      priceOverride: line.is_price_overridden ? line.base_unit_price_amount : null,
      frozenUnitPrice:
        !input.refresh && !line.is_price_overridden && frozenUntil(line) > input.now.getTime()
          ? line.base_unit_price_amount
          : null,
      snapshotUnitPrice: line.base_unit_price_amount,
      snapshot: {
        productId: line.product_id,
        productName: line.product_name,
        variantName: line.variant_name,
        sku: line.sku,
        taxClassId: line.tax_class_id,
        isShippingRequired: line.is_shipping_required,
      },
    })),
    voucherCodes: state.voucher_codes.map((entry) => entry.code),
    manualDiscounts: manualDiscountsOf(lines, state.manual_order_discount),
    delivery: state.delivery
      ? {
          optionId: state.delivery.option_id,
          methodId: state.delivery.method_id,
          priceOverride: state.delivery.price_override,
          pickupPointId: state.delivery.pickup_point_id ?? null,
        }
      : null,
    phone: contactPhone(row.customer_phone, row.shipping_address),
    metadata: row.metadata,
    now: input.now,
  };
}

/** The pricing findings as warnings (BR-F18-20) and the code states. */
function findings(
  result: DocumentResult,
  state: DraftState,
): Pick<DraftState, 'voucher_codes' | 'warnings'> {
  const warnings: Warning[] = [];
  for (const line of result.lines) {
    if (line.purchasable) continue;
    warnings.push({
      code: line.reason === 'deleted' ? 'VARIANT_DELETED' : 'VARIANT_NOT_AVAILABLE_IN_CHANNEL',
      line_id: orlId(line.lineId),
      details: { reason: line.reason },
    });
  }
  if (result.delivery.status === 'invalid') {
    warnings.push({
      code: 'DELIVERY_METHOD_INVALID',
      line_id: null,
      details: { reason: result.delivery.reason },
    });
  }
  const states = new Map(result.codeStates.map((entry) => [entry.code.toLowerCase(), entry]));
  const voucherCodes = state.voucher_codes.map((entry) => {
    const found = states.get(entry.code.toLowerCase());
    const status = found?.status ?? 'invalid';
    const errorCode = status === 'applied' ? null : (found?.errorCode ?? 'VOUCHER_NOT_FOUND');
    if (status !== 'applied') {
      warnings.push({
        code: 'VOUCHER_NOT_APPLICABLE',
        line_id: null,
        details: { code: entry.code, reason: errorCode },
      });
    }
    return { code: entry.code, status, error_code: errorCode };
  });
  return { voucher_codes: voucherCodes, warnings };
}

/** §5.2 `product_type_kind` of a priced line (a bundle parent counts as standard). */
const lineKind = (kind: DocumentResult['lines'][number]['productKind'], fallback: string) =>
  (kind === null
    ? fallback
    : kind === 'bundle'
      ? 'standard'
      : kind) as LineRow['product_type_kind'];

/** What the order row takes of a pricing result (totals, delivery, `draft_state`). */
export function orderValues(result: DocumentResult, state: DraftState) {
  const totals = result.totals;
  const delivery = result.delivery.status === 'valid' ? result.delivery : null;
  const next: DraftState = {
    ...state,
    ...findings(result, state),
    tax_status: result.tax.status,
    delivery_status: result.delivery.status,
  };
  const undiscountedNet = totals.subtotalUndiscountedNet + totals.shipping.undiscountedNet;
  const undiscountedGross = totals.subtotalUndiscountedGross + totals.shipping.undiscountedGross;
  const shippingMethodId = delivery?.snapshot.shipping_method_id
    ? (decodePublicId('shm', delivery.snapshot.shipping_method_id) ?? null)
    : null;
  const pickupWarehouseId = delivery?.snapshot.pickup_warehouse_id
    ? (decodePublicId('wh', delivery.snapshot.pickup_warehouse_id) ?? null)
    : null;
  return {
    state: next,
    values: {
      requires_shipping: totals.requiresShipping,
      display_gross_prices: result.tax.displayGrossPrices,
      tax_error:
        result.tax.status === 'error'
          ? JSON.stringify(result.tax.error ?? {}).slice(0, 1000)
          : null,
      undiscounted_subtotal_net_amount: amount(totals.subtotalUndiscountedNet),
      undiscounted_subtotal_gross_amount: amount(totals.subtotalUndiscountedGross),
      subtotal_net_amount: amount(totals.subtotalNet),
      subtotal_gross_amount: amount(totals.subtotalGross),
      line_discount_amount: amount(totals.lineDiscount),
      order_discount_amount: amount(totals.orderDiscount),
      undiscounted_shipping_net_amount: amount(totals.shipping.undiscountedNet),
      undiscounted_shipping_gross_amount: amount(totals.shipping.undiscountedGross),
      shipping_net_amount: amount(totals.shipping.net),
      shipping_gross_amount: amount(totals.shipping.gross),
      shipping_discount_amount: amount(totals.shippingDiscount),
      shipping_tax_rate: amount(totals.shipping.rate),
      shipping_tax_amount: amount(totals.shipping.tax),
      total_net_amount: amount(totals.totalNet),
      total_gross_amount: amount(totals.totalGross),
      total_tax_amount: amount(totals.taxTotal),
      undiscounted_total_net_amount: amount(undiscountedNet),
      undiscounted_total_gross_amount: amount(undiscountedGross),
      total_discount_amount: amount(
        totals.lineDiscount + totals.orderDiscount + totals.shippingDiscount,
      ),
      charge_basis_amount: amount(totals.totalGross),
      amount_due: amount(totals.totalGross),
      shipment_status: totals.requiresShipping ? ('none' as const) : ('not_applicable' as const),
      delivery_type: delivery ? delivery.option.type : ('none' as const),
      shipping_method_id: shippingMethodId,
      shipping_method_name: delivery?.option.name.slice(0, 255) ?? null,
      collection_point_warehouse_id:
        delivery?.option.type === 'collection_point' ? pickupWarehouseId : null,
      delivery_snapshot: delivery
        ? ({
            ...delivery.snapshot,
            price_amount: amount(delivery.price),
            price_overridden: delivery.overridden,
            price_override_reason: state.delivery?.reason ?? null,
          } as Record<string, unknown>)
        : null,
      total_weight_grams: totals.weightGrams.toFixed(3),
      lines_count: totals.linesCount,
      items_quantity: totals.itemsQuantity,
      draft_state: next as unknown as Record<string, unknown>,
    },
  };
}

/** Writes the priced lines of a document to `order_line` (prices, snapshot facts, freeze). */
export async function writeLinePrices(
  context: OperationContext,
  lines: readonly LineRow[],
  result: DocumentResult,
  options: { now: Date; freezeHours: number | null },
): Promise<Date | null> {
  const byId = new Map(result.lines.map((line) => [line.lineId, line]));
  let frozenUntil: Date | null = null;
  for (const line of lines) {
    const priced = byId.get(line.id);
    if (!priced) continue;
    const quantity = BigInt(line.quantity);
    // A price fetched now (not frozen, not overridden) is frozen from now on (BR-F18-20).
    const fresh = priced.priceSource === 'price_list' || priced.priceSource === 'listing';
    const frozenAt =
      options.freezeHours === null || line.is_price_overridden
        ? null
        : fresh
          ? options.now
          : line.price_frozen_at;
    if (frozenAt && options.freezeHours !== null) {
      const until = new Date(frozenAt.getTime() + options.freezeHours * 3_600_000);
      if (frozenUntil === null || until < frozenUntil) frozenUntil = until;
    }
    const per = (total: bigint) => (quantity > 0n ? total / quantity : 0n);
    await db
      .update(schema.orderLine)
      .set({
        product_id: priced.productId,
        product_type_kind: lineKind(priced.productKind, line.product_type_kind),
        product_name: (priced.productName ?? line.product_name).slice(0, 250),
        variant_name: (priced.variantName ?? line.variant_name).slice(0, 255),
        sku: priced.sku,
        tax_class_id: priced.taxClassId,
        is_shipping_required: priced.isShippingRequired,
        weight_grams: priced.unitWeightGrams ?? line.weight_grams,
        base_unit_price_amount: amount(priced.baseUnit),
        undiscounted_unit_price_net_amount: amount(per(priced.taxed.undiscountedNet)),
        undiscounted_unit_price_gross_amount: amount(per(priced.taxed.undiscountedGross)),
        undiscounted_total_price_net_amount: amount(priced.taxed.undiscountedNet),
        undiscounted_total_price_gross_amount: amount(priced.taxed.undiscountedGross),
        unit_discount_amount: amount(per(priced.lineDiscount)),
        unit_price_net_amount: amount(per(priced.taxed.net)),
        unit_price_gross_amount: amount(per(priced.taxed.gross)),
        line_subtotal_net_amount: amount(priced.taxed.net),
        line_subtotal_gross_amount: amount(priced.taxed.gross),
        order_discount_allocated_amount: amount(priced.orderAllocated),
        total_price_net_amount: amount(priced.taxed.net),
        total_price_gross_amount: amount(priced.taxed.gross),
        tax_rate: amount(priced.taxed.rate),
        tax_amount: amount(priced.taxed.tax),
        price_frozen_at: frozenAt,
        updated_at: options.now,
        ...actorColumns(context),
      })
      .where(eq(schema.orderLine.id, line.id));
  }
  return frozenUntil;
}

/** Replaces the `order_discount` rows of an order with the result's applied discounts. */
export async function writeDiscounts(
  context: OperationContext,
  row: OrderRow,
  result: DocumentResult,
): Promise<void> {
  await db.delete(schema.orderDiscount).where(eq(schema.orderDiscount.order_id, row.id));
  const actor = context.principal.actor;
  for (const discount of result.discounts) {
    if (discount.amount === 0n) continue;
    const scope = discount.scope === 'line' && discount.lineId === null ? 'order' : discount.scope;
    await db.insert(schema.orderDiscount).values({
      environment_id: row.environment_id,
      order_id: row.id,
      scope,
      order_line_id: scope === 'line' ? discount.lineId : null,
      source: discount.source,
      source_id: discount.sourceId,
      promotion_rule_id: discount.promotionRuleId,
      voucher_code: discount.voucherCode,
      voucher_code_id: discount.voucherCodeId,
      discount_class: discount.discountClass ?? (scope === 'line' ? 'line' : scope),
      promotion_type: discount.promotionType,
      name: discount.name.slice(0, 255),
      reason: discount.reason?.slice(0, 500) ?? null,
      value_type: discount.valueType,
      value: amount(discount.value),
      amount: amount(discount.amount),
      currency: row.currency,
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
}

/**
 * Prices the draft and stores the result (§8.6): line prices, `order_discount` rows (all
 * replaced), totals, delivery and `draft_state`; the version goes up and the expiry moves on
 * (BR-F18-26). With `persist: false` only the presented totals change (`draft_order.calculate`).
 */
export async function priceDraft(
  deps: Pick<OrderDependencies, 'draftPricing' | 'now'>,
  context: OperationContext,
  row: OrderRow,
  options: { refresh?: boolean; persist?: boolean; touch?: boolean } = {},
): Promise<{ row: OrderRow; result: DocumentResult; document: PricingDocument }> {
  const now = deps.now();
  const settings = await loadOrderSettings(row.channel_id);
  const lines = await draftLines(row.id);
  const state = draftStateOf(row);
  const document = documentOf(row, lines, state, {
    decimals: await currencyDecimals(row.currency),
    freezeHours: settings.draft_line_price_freeze_hours,
    refresh: options.refresh ?? false,
    now,
  });
  const result = await deps.draftPricing.calculate(document);
  const { values } = orderValues(result, state);
  if (options.persist === false) return { row: { ...row, ...values }, result, document };

  const frozenUntil = await writeLinePrices(context, lines, result, {
    now,
    freezeHours: settings.draft_line_price_freeze_hours,
  });
  await writeDiscounts(context, row, result);
  const [updated] = await db
    .update(schema.salesOrder)
    .set({
      ...values,
      prices_frozen_until: frozenUntil,
      ...(options.touch === false
        ? {}
        : {
            draft_expires_at:
              settings.draft_order_expiry_days === null
                ? null
                : new Date(now.getTime() + settings.draft_order_expiry_days * 86_400_000),
            version: sql`${schema.salesOrder.version} + 1`,
          }),
      updated_at: now,
      ...actorColumns(context),
    })
    .where(eq(schema.salesOrder.id, row.id))
    .returning();
  if (!updated) throw new ApiError({ code: 'INTERNAL' });
  return { row: updated, result, document };
}

/** Newly added lines must be listed in the channel (BR-F18-20, VARIANT_NOT_IN_CHANNEL). */
export function assertListed(result: DocumentResult, lineIds: ReadonlySet<string>): void {
  for (const line of result.lines) {
    if (!lineIds.has(line.lineId) || line.purchasable) continue;
    throw orderError('VARIANT_NOT_IN_CHANNEL', 'lines', {
      variant_id: line.variantId ? encodePublicId('var', line.variantId) : null,
      reason: line.reason,
    });
  }
}

export type DraftLineInput = {
  variant_id: string;
  quantity: number;
  price_override?: string | undefined;
  price_override_reason?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
};

/** Inserts lines (prices come from the next pricing); returns the ids of the touched lines. */
export async function insertDraftLines(
  context: OperationContext,
  row: OrderRow,
  lines: readonly DraftLineInput[],
): Promise<Set<string>> {
  const existing = await draftLines(row.id);
  const ids = new Set<string>();
  let sort = existing.reduce((max, line) => Math.max(max, line.sort + 1), 0);
  for (const [index, line] of lines.entries()) {
    const variantId = decodePublicId('var', line.variant_id);
    if (variantId === undefined) {
      throw orderError('VARIANT_NOT_IN_CHANNEL', `lines[${String(index)}].variant_id`, {
        variant_id: line.variant_id,
      });
    }
    const override = line.price_override;
    if (override !== undefined && !line.price_override_reason) {
      throw orderError(
        'PRICE_OVERRIDE_REASON_REQUIRED',
        `lines[${String(index)}].price_override_reason`,
      );
    }
    // A variant already in the draft at its catalogue price takes the quantity (§9.3).
    const same =
      override === undefined
        ? existing.find((entry) => entry.variant_id === variantId && !entry.is_price_overridden)
        : undefined;
    if (same) {
      await db
        .update(schema.orderLine)
        .set({ quantity: same.quantity + line.quantity })
        .where(eq(schema.orderLine.id, same.id));
      same.quantity += line.quantity;
      ids.add(same.id);
      continue;
    }
    const id = newId();
    ids.add(id);
    await db.insert(schema.orderLine).values({
      id,
      environment_id: row.environment_id,
      order_id: row.id,
      sort: sort++,
      variant_id: variantId,
      product_type_kind: 'standard',
      product_name: '',
      is_shipping_required: true,
      quantity: line.quantity,
      undiscounted_unit_price_net_amount: '0',
      undiscounted_unit_price_gross_amount: '0',
      undiscounted_total_price_net_amount: '0',
      undiscounted_total_price_gross_amount: '0',
      base_unit_price_amount: override ?? '0',
      unit_price_net_amount: '0',
      unit_price_gross_amount: '0',
      line_subtotal_net_amount: '0',
      line_subtotal_gross_amount: '0',
      total_price_net_amount: '0',
      total_price_gross_amount: '0',
      is_price_overridden: override !== undefined,
      price_override_reason: override === undefined ? null : (line.price_override_reason ?? null),
      metadata: line.metadata ?? {},
      ...createdColumns(context),
    });
  }
  return ids;
}

/** The customer of a draft: the id and, unless given, the email of the customer (F14). */
export async function draftCustomer(
  customerRef: string | null | undefined,
  email: string | null | undefined,
): Promise<{ customerId: string | null; email: string | null } | undefined> {
  if (customerRef === undefined) {
    return email === undefined ? undefined : { customerId: null, email };
  }
  if (customerRef === null) return { customerId: null, email: email ?? null };
  const id = decodePublicId('cus', customerRef);
  const found = id ? await new DbCheckoutCustomers().customer(id) : null;
  if (found?.status !== 'active') throw new ApiError({ code: 'NOT_FOUND', field: 'customer_id' });
  return { customerId: found.id, email: email ?? found.email };
}

export const draftEventData = (row: OrderRow) => ({
  draft_order_id: ordId(row.id),
  draft_number: row.draft_number,
  channel_id: chnId(row.channel_id),
  customer_id: row.customer_id ? cusId(row.customer_id) : null,
  total_gross: amount(units(row.total_gross_amount)),
  currency: row.currency,
});
