import {
  decodePublicId,
  type CheckoutDelivery,
  type DeliveryOption,
  type DeliverySnapshot,
} from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import { formatDecimal } from '../taxes/engine/money.js';
import { unitsOf, type CheckoutAddressSnapshot, type PricingContext } from './pricing/steps.js';
import type { CheckoutRow, LineRow } from './store.js';

// F15 §5.4 `checkout_delivery` and §8.4 (slice F15.6): the stored selection, the facts F17 is
// asked with, and the representation. F17 lists, quotes and validates (`shipping/checkout-delivery.ts`).

export type DeliveryRow = schema.CheckoutDeliveryRow;

export async function loadDelivery(checkoutId: string): Promise<DeliveryRow | null> {
  const [row] = await db
    .select()
    .from(schema.checkoutDelivery)
    .where(eq(schema.checkoutDelivery.checkout_id, checkoutId))
    .limit(1);
  return row ?? null;
}

/** The selection as the pricing pipeline sees it (`PricingContext.delivery`). */
export async function selectionOf(row: CheckoutRow): Promise<PricingContext['delivery']> {
  const delivery = await loadDelivery(row.id);
  if (!delivery) return null;
  return {
    optionId: delivery.option_id,
    methodId: delivery.shipping_method_id,
    kind: delivery.kind,
    pickupPointId: delivery.pickup_point_id,
    quotedPrice: unitsOf(delivery.quoted_price_amount),
    taxClassId: delivery.tax_class_id,
    pickupWarehouseId: delivery.pickup_warehouse_id,
    pickupAddress: delivery.kind === 'click_and_collect' ? pickupAddressOf(delivery) : null,
  };
}

/** The warehouse address stored with a click & collect selection, as a checkout address. */
function pickupAddressOf(delivery: DeliveryRow): CheckoutAddressSnapshot | null {
  const address = delivery.pickup_point_snapshot?.['address'];
  if (typeof address !== 'object' || address === null) return null;
  const a = address as Record<string, unknown>;
  const text = (key: string) => (typeof a[key] === 'string' && a[key] !== '' ? a[key] : null);
  const country = text('country');
  if (country === null) return null;
  return {
    first_name: null,
    last_name: null,
    company_name: null,
    street_address_1: text('street_address_1'),
    street_address_2: text('street_address_2'),
    city: text('city'),
    city_area: text('city_area'),
    postal_code: text('postal_code'),
    country,
    country_area: text('country_area'),
    phone: null,
    vat_id: null,
    validation_status: 'valid',
    is_partial: false,
  };
}

/** §8.4 facts: the shippable lines and the subtotal after discounts (entered basis). */
export function deliveryFactsOf(lines: readonly LineRow[]) {
  let subtotal = 0n;
  for (const line of lines) {
    subtotal +=
      unitsOf(line.base_unit_price_amount) * BigInt(line.quantity) -
      unitsOf(line.line_discount_amount) -
      unitsOf(line.order_discount_allocated_amount);
  }
  return {
    lines: lines.flatMap((line) =>
      line.variant_id && line.is_shipping_required
        ? [{ variantId: line.variant_id, quantity: line.quantity }]
        : [],
    ),
    subtotal: subtotal < 0n ? 0n : subtotal,
  };
}

/** §5.4 `kind` of an F17 option. */
export function kindOf(option: DeliveryOption): DeliveryRow['kind'] {
  if (option.type === 'collection_point') return 'click_and_collect';
  if (option.type === 'pickup_point' || option.requires_pickup_point) return 'pickup_point';
  return 'shipping';
}

/** Stores a validated selection (replacing the previous one). */
export async function storeDelivery(
  row: CheckoutRow,
  option: DeliveryOption,
  snapshot: DeliverySnapshot,
  selection: { pickupPointId: string | null; phone: string | null },
  now: Date,
): Promise<void> {
  const taxClassId = option.tax_class_id
    ? (decodePublicId('txc', option.tax_class_id) ?? null)
    : null;
  const values = {
    checkout_id: row.id,
    kind: kindOf(option),
    delivery_type: option.type,
    option_id: option.id,
    shipping_method_id: snapshot.shipping_method_id
      ? (decodePublicId('shm', snapshot.shipping_method_id) ?? null)
      : null,
    external_method_id: snapshot.external_method_id,
    external_app_id: snapshot.external_app_id,
    pickup_warehouse_id:
      option.type === 'collection_point' ? (decodePublicId('wh', option.id) ?? null) : null,
    pickup_point_id: option.requires_pickup_point ? selection.pickupPointId : null,
    // Click & collect keeps the warehouse (address, hours) where a pickup point keeps the point.
    pickup_point_snapshot:
      option.type === 'collection_point' && option.warehouse
        ? (option.warehouse as unknown as Record<string, unknown>)
        : snapshot.pickup_point_snapshot,
    method_name: option.name,
    method_description: option.description,
    carrier_key: option.carrier,
    carrier_service: option.service_code,
    quoted_price_amount: option.price ? formatDecimal(unitsOf(option.price.amount), 4) : '0',
    currency: row.currency,
    tax_class_id: taxClassId,
    estimated_delivery_from: option.estimate?.min_date ?? null,
    estimated_delivery_to: option.estimate?.max_date ?? null,
    phone: selection.phone,
    external_metadata: option.type === 'external' ? option.metadata : {},
    snapshot: snapshot as unknown as Record<string, unknown>,
    quoted_at: now,
    is_valid: true,
    invalid_reason: null,
    selected_at: now,
  };
  await db.delete(schema.checkoutDelivery).where(eq(schema.checkoutDelivery.checkout_id, row.id));
  await db.insert(schema.checkoutDelivery).values(values);
}

export async function clearDelivery(checkoutId: string): Promise<boolean> {
  const removed = await db
    .delete(schema.checkoutDelivery)
    .where(eq(schema.checkoutDelivery.checkout_id, checkoutId))
    .returning({ id: schema.checkoutDelivery.checkout_id });
  return removed.length > 0;
}

/** §9.1 `delivery`. `price` is the undiscounted quote; the taxed price is in `totals.shipping`. */
export function presentDelivery(
  delivery: DeliveryRow | null,
  money: (value: string) => string,
): CheckoutDelivery | null {
  if (!delivery) return null;
  return {
    kind: delivery.kind,
    option_id: delivery.option_id,
    name: delivery.method_name,
    carrier: delivery.carrier_key,
    price: money(delivery.quoted_price_amount),
    estimated_delivery:
      delivery.estimated_delivery_from && delivery.estimated_delivery_to
        ? { from: delivery.estimated_delivery_from, to: delivery.estimated_delivery_to }
        : null,
    pickup_point: delivery.pickup_point_snapshot ?? null,
    is_valid: delivery.is_valid,
    invalid_reason: delivery.invalid_reason,
  };
}
