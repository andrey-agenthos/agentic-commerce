import { randomBytes } from 'node:crypto';
import { ApiError, orderError } from '@commerce/contracts';
import { db, eq, newId, schema } from '@commerce/db';
import { environmentOf } from '../attributes/support.js';
import type { DocumentResult, PricingDocument } from '../checkout/pricing/document.js';
import { currencyDecimals } from '../checkout/pricing/pipeline.js';
import type { OperationContext } from '../gateway/handlers.js';
import { allocationService } from '../inventory/allocations.js';
import { resolveInventoryDependencies } from '../inventory/ports.js';
import { loadPolicy } from '../inventory/stock-locks.js';
import { toNumeric } from '../payments/money.js';
import {
  createdColumns,
  draftStateOf,
  orderValues,
  pricingAddress,
  writeLinePrices,
} from './drafts.js';
import { orderDelivery } from './edits.js';
import { allocateNumber } from './numbering.js';
import { confirmOrder, recomputePayment } from './payment-status.js';
import type { OrderDependencies } from './ports.js';
import { eventData, loadView, presentOrder } from './present.js';
import { emitOrder, findChannel, ordId, recordEvent, type OrderRow } from './support.js';

// F18 §8.13 exchanges (slice F18.12): the exchange order a return creates for its exchange lines.
// Priced with F15.15 `calculate_document` at the current channel price for the order's customer,
// without F13 promotions, shipped free with the original order's delivery, and paid with the
// returned value as exchange credit (`exchange_credit_tender_amount`, a tender in §8.3).

type LineRow = schema.OrderLineRow;
type ReturnRow = schema.OrderReturnRow;
type ReturnLineRow = schema.OrderReturnLineRow;

/** §8.13: the customer has 7 days to pay a difference. */
const EXCHANGE_PAYMENT_DUE_MS = 7 * 86_400_000;

/** An exchange line: the variant and quantity one return line asks for. */
export type ExchangeLine = { returnLineId: string; variantId: string; quantity: number };

/** The exchange lines of a return: lines resolved as `exchange` with units to act on. */
export function exchangeLinesOf(
  lines: readonly ReturnLineRow[],
  resolved: (line: ReturnLineRow) => number,
): ExchangeLine[] {
  return lines.flatMap((line): ExchangeLine[] =>
    line.resolution === 'exchange' && line.exchange_variant_id !== null && resolved(line) > 0
      ? [
          {
            returnLineId: line.id,
            variantId: line.exchange_variant_id,
            quantity: line.exchange_quantity ?? resolved(line),
          },
        ]
      : [],
  );
}

/**
 * The §8.13 pricing document: current prices without promotions, the original order's delivery
 * at price 0, taxes for the order's address. `lineIds` names each exchange line in the result
 * (the return line id by default).
 */
export async function priceExchange(
  deps: Pick<OrderDependencies, 'draftPricing' | 'now'>,
  order: OrderRow,
  lines: readonly ExchangeLine[],
  options: { documentId?: string; lineIds?: ReadonlyMap<string, string> } = {},
): Promise<DocumentResult> {
  const delivery = orderDelivery(order);
  const document: PricingDocument = {
    surface: 'draft_order',
    environmentId: order.environment_id,
    documentId: options.documentId ?? order.id,
    channelId: order.channel_id,
    currency: order.currency,
    decimals: await currencyDecimals(order.currency),
    customerId: order.customer_id,
    email: order.customer_email,
    locale: order.customer_locale,
    shippingAddress: pricingAddress(order.shipping_address),
    billingAddress: pricingAddress(order.billing_address),
    lines: lines.map((line) => ({
      lineId: options.lineIds?.get(line.returnLineId) ?? line.returnLineId,
      variantId: line.variantId,
      quantity: line.quantity,
      priceOverride: null,
      frozenUnitPrice: null,
      snapshotUnitPrice: null,
    })),
    voucherCodes: [],
    manualDiscounts: [],
    delivery: delivery ? { ...delivery, priceOverride: '0' } : null,
    promotions: false,
    metadata: {},
    now: deps.now(),
  };
  return deps.draftPricing.calculate(document);
}

/**
 * BR-F18-51: an exchange variant is one of the same product that the channel sells. Checked on
 * the priced document: unknown or unpurchasable variants and other products are refused.
 */
export function assertExchangeable(
  result: DocumentResult,
  productOf: ReadonlyMap<string, string | null>,
  field: (lineId: string) => string,
): void {
  for (const line of result.lines) {
    if (!line.purchasable || line.variantId === null) {
      throw orderError('RESOLUTION_NOT_ALLOWED', field(line.lineId), {
        reason: 'exchange_unavailable',
        ...(line.reason ? { detail: line.reason } : {}),
      });
    }
    const product = productOf.get(line.lineId);
    if (product !== undefined && product !== null && line.productId !== product) {
      throw orderError('RESOLUTION_NOT_ALLOWED', field(line.lineId), {
        reason: 'exchange_other_product',
      });
    }
  }
}

/**
 * §8.13 `create_exchange_order`: a new order (`origin = reissue`, `reissue_reason = exchange`)
 * with the exchange lines, the credit applied up to its total as exchange credit, staff-confirmed,
 * stock allocated as for a staff order, a difference due in 7 days; `order.created` and
 * `order.confirmed` are emitted. Returns the order, the credit used and the order line of each
 * exchange line (by return line id).
 */
export async function createExchangeOrder(
  deps: OrderDependencies,
  context: OperationContext,
  order: OrderRow,
  ret: ReturnRow,
  lines: readonly ExchangeLine[],
  credit: bigint,
): Promise<{ exchange: OrderRow; used: bigint; lineIds: Map<string, string> }> {
  const id = newId();
  const lineIds = new Map(lines.map((line) => [line.returnLineId, newId()]));
  const result = await priceExchange(deps, order, lines, { documentId: id, lineIds });
  const returnLineOf = new Map(
    [...lineIds].map(([returnLineId, lineId]) => [lineId, returnLineId]),
  );
  assertExchangeable(result, new Map(), (lineId) => {
    const index = lines.findIndex((line) => line.returnLineId === returnLineOf.get(lineId));
    return `lines[${String(Math.max(index, 0))}]`;
  });

  const environment = environmentOf(context);
  const now = deps.now();
  const channel = await findChannel(order.channel_id);
  const number = await allocateNumber(
    'order',
    {
      numbering: await deps.numbering.numbering(),
      environmentKind: environment.kind,
      at: now,
      channelId: order.channel_id,
      channelCode: channel.code,
    },
    async (candidate) => {
      const [row] = await db
        .select({ id: schema.salesOrder.id })
        .from(schema.salesOrder)
        .where(eq(schema.salesOrder.number, candidate))
        .limit(1);
      return row !== undefined;
    },
  );
  const { values } = orderValues(result, draftStateOf({ draft_state: {} }));
  const total = result.totals.totalGross;
  const used = credit < total ? credit : total;
  const [inserted] = await db
    .insert(schema.salesOrder)
    .values({
      ...values,
      draft_state: {},
      id,
      environment_id: order.environment_id,
      number,
      public_token: randomBytes(24).toString('base64url'),
      status: 'unconfirmed',
      origin: 'reissue',
      reissue_reason: 'exchange',
      original_order_id: order.id,
      source_return_id: ret.id,
      channel_id: order.channel_id,
      customer_id: order.customer_id,
      customer_email: order.customer_email,
      customer_phone: order.customer_phone,
      customer_locale: order.customer_locale,
      billing_address: order.billing_address,
      shipping_address: order.shipping_address,
      currency: order.currency,
      prices_entered_with_tax: true,
      tax_calculation_strategy: order.tax_calculation_strategy,
      is_test: order.is_test,
      exchange_credit_tender_amount: toNumeric(used),
      placed_at: now,
      payment_due_at: used < total ? new Date(now.getTime() + EXCHANGE_PAYMENT_DUE_MS) : null,
      metadata: {},
      ...createdColumns(context),
    })
    .returning();
  if (!inserted) throw new ApiError({ code: 'INTERNAL' });

  const rows: LineRow[] = [];
  let sort = 0;
  for (const line of lines) {
    const [row] = await db
      .insert(schema.orderLine)
      .values({
        id: lineIds.get(line.returnLineId) as string,
        environment_id: order.environment_id,
        order_id: id,
        sort: sort++,
        variant_id: line.variantId,
        product_type_kind: 'standard',
        product_name: '',
        is_shipping_required: true,
        quantity: line.quantity,
        undiscounted_unit_price_net_amount: '0',
        undiscounted_unit_price_gross_amount: '0',
        undiscounted_total_price_net_amount: '0',
        undiscounted_total_price_gross_amount: '0',
        base_unit_price_amount: '0',
        unit_price_net_amount: '0',
        unit_price_gross_amount: '0',
        line_subtotal_net_amount: '0',
        line_subtotal_gross_amount: '0',
        total_price_net_amount: '0',
        total_price_gross_amount: '0',
        metadata: {},
        ...createdColumns(context),
      })
      .returning();
    if (row) rows.push(row);
  }
  await writeLinePrices(context, rows, result, { now, freezeHours: null });

  // F10 (§8.5.1) as for a staff order; with `allocate_on = payment` a difference waits for it.
  const policy = await loadPolicy(order.channel_id);
  if (policy.allocateOn !== 'payment' || used >= total) {
    const ship = order.shipping_address;
    await allocationService(resolveInventoryDependencies()).allocate(
      {
        requestId: context.requestId,
        principal: context.principal,
        ...(context.via ? { via: context.via } : {}),
        environmentId: environment.id,
        environmentKind: environment.kind,
      },
      {
        id,
        number,
        channelId: order.channel_id,
        origin: 'reissue',
        ...(ship?.country
          ? {
              destination: {
                country: ship.country,
                ...(ship.country_area ? { country_area: ship.country_area } : {}),
                ...(ship.postal_code ? { postal_code: ship.postal_code } : {}),
              },
            }
          : {}),
        ...(inserted.collection_point_warehouse_id
          ? { pickupWarehouseId: inserted.collection_point_warehouse_id }
          : {}),
        lines: lines.map((line) => ({
          id: lineIds.get(line.returnLineId) as string,
          variantId: line.variantId,
          quantity: line.quantity,
        })),
      },
      { source: 'order_created', allowOversell: false },
    );
  }

  const data = {
    return_id: ret.id,
    return_number: ret.number,
    original_order_id: ordId(order.id),
    original_order_number: order.number,
    exchange_order_id: ordId(id),
    exchange_order_number: number,
    credit: toNumeric(used),
    difference: toNumeric(total - used),
  };
  await recordEvent(context, inserted, 'exchange_order_created', {
    return_id: ret.id,
    is_customer_visible: true,
    data,
    occurred_at: now,
  });
  await recordEvent(context, order, 'exchange_order_created', {
    return_id: ret.id,
    is_customer_visible: true,
    data,
    occurred_at: now,
  });
  // A staff order: confirmed at once (BR-F18-24), then §8.3 with the exchange credit.
  let exchange = await confirmOrder(deps, context, inserted, 'manual');
  exchange = (await recomputePayment(deps, context, id))?.order ?? exchange;
  const view = eventData(await presentOrder(await loadView(exchange), new Set()));
  const options = { channelId: exchange.channel_id, isTest: exchange.is_test };
  await emitOrder(context, 'order.created', id, view, options);
  await emitOrder(context, 'order.confirmed', id, view, options);
  return { exchange, used, lineIds };
}
