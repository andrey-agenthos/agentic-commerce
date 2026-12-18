import { randomBytes } from 'node:crypto';
import {
  ApiError,
  decodePublicId,
  orderCreated,
  orderImported,
  type orderImport,
} from '@commerce/contracts';
import { and, db, eq, newId, schema } from '@commerce/db';
import { environmentOf, writeAudit } from '../attributes/support.js';
import { DbCheckoutCustomers } from '../customers/checkout-customers.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { ONE, parseAmount, toNumeric } from '../payments/money.js';
import { createdColumns } from './drafts.js';
import { allocateNumber } from './numbering.js';
import { paymentFigures } from './payment-status.js';
import type { OrderDependencies } from './ports.js';
import { eventData, loadView, presentOrder } from './present.js';
import {
  emitOrder,
  findChannel,
  invalid,
  ordId,
  recordEvent,
  unique,
  type OrderRow,
} from './support.js';

// F18.17 `order.import` (§9.2): historical orders from another system with their own prices.
// Lines are snapshots (no repricing, no discounts); `stock_policy = skip` leaves F10 alone (E21).

type ImportInput = Parameters<OperationHandler<typeof orderImport>>[0];
type ImportedOrder = ImportInput['orders'][number];

/** The net part of a gross amount at a tax rate in percent (4-decimal units, half up). */
export function netOf(gross: bigint, rate: string): bigint {
  const factor = ONE * 100n + parseAmount(rate); // (100 + rate) × 10⁴
  return (gross * ONE * 100n + factor / 2n) / factor;
}

/** The status an import gives: cancelled, or from the fulfilled units (BR-F18-49). */
export function importedStatus(order: ImportedOrder): OrderRow['status'] {
  if (order.cancelled) return 'cancelled';
  const fulfilled = order.lines.reduce((sum, line) => sum + line.quantity_fulfilled, 0);
  const total = order.lines.reduce((sum, line) => sum + line.quantity, 0);
  if (fulfilled === 0) return 'unfulfilled';
  return fulfilled >= total ? 'fulfilled' : 'partially_fulfilled';
}

export function importHandlers(deps: OrderDependencies) {
  async function taken(column: 'number' | 'external_reference', value: string, envId: string) {
    const [row] = await db
      .select({ id: schema.salesOrder.id })
      .from(schema.salesOrder)
      .where(
        and(eq(schema.salesOrder.environment_id, envId), eq(schema.salesOrder[column], value)),
      )
      .limit(1);
    return row !== undefined;
  }

  async function importOne(
    entry: ImportedOrder,
    index: number,
    input: ImportInput,
    context: OperationContext,
  ): Promise<{ id: string; number: string }> {
    const at = (field: string) => `orders[${String(index)}].${field}`;
    const environment = environmentOf(context);
    const channel = await findChannel(entry.channel_id, at('channel_id'));
    const allowed = await deps.channels.allowed(context);
    if (allowed !== null && !allowed.has(channel.id)) {
      throw new ApiError({ code: 'NOT_FOUND', field: at('channel_id') });
    }
    let customerId: string | null = null;
    if (entry.customer_id) {
      const id = decodePublicId('cus', entry.customer_id);
      const customer = id ? await new DbCheckoutCustomers().customer(id) : null;
      if (!customer) throw new ApiError({ code: 'NOT_FOUND', field: at('customer_id') });
      customerId = customer.id;
    }
    entry.lines.forEach((line, lineIndex) => {
      if (line.quantity_fulfilled > line.quantity) {
        throw invalid(at(`lines[${String(lineIndex)}].quantity_fulfilled`), 'quantity_exceeded');
      }
    });
    const placedAt = new Date(entry.placed_at);
    const number =
      entry.number ??
      (await allocateNumber(
        'order',
        {
          numbering: await deps.numbering.numbering(),
          environmentKind: environment.kind,
          at: placedAt,
          channelId: channel.id,
          channelCode: channel.code,
        },
        (candidate) => taken('number', candidate, environment.id),
      ));
    if (await taken('number', number, environment.id)) throw unique(at('number'));
    if (
      entry.external_reference &&
      (await taken('external_reference', entry.external_reference, environment.id))
    ) {
      throw unique(at('external_reference'));
    }

    const lines = entry.lines.map((line) => {
      const unitGross = parseAmount(line.unit_price_gross);
      const unitNet = netOf(unitGross, line.tax_rate);
      const quantity = BigInt(line.quantity);
      return { line, unitGross, unitNet, gross: unitGross * quantity, net: unitNet * quantity };
    });
    const subtotalGross = lines.reduce((sum, line) => sum + line.gross, 0n);
    const subtotalNet = lines.reduce((sum, line) => sum + line.net, 0n);
    const shippingGross = parseAmount(entry.shipping_gross);
    const shippingNet = netOf(shippingGross, entry.shipping_tax_rate);
    const totalGross = subtotalGross + shippingGross;
    const totalNet = subtotalNet + shippingNet;
    const status = importedStatus(entry);
    const requiresShipping = entry.lines.some((line) => line.is_shipping_required);
    const fulfilledAll = status === 'fulfilled';
    const cancelled = status === 'cancelled';
    const [inserted] = await db
      .insert(schema.salesOrder)
      .values({
        id: newId(),
        environment_id: environment.id,
        number,
        public_token: randomBytes(24).toString('base64url'),
        status,
        origin: 'import',
        channel_id: channel.id,
        customer_id: customerId,
        customer_email: entry.customer_email,
        customer_phone: entry.customer_phone ?? null,
        customer_locale: entry.customer_locale ?? 'en',
        customer_note: entry.customer_note ?? null,
        billing_address: entry.billing_address as schema.OrderAddress,
        shipping_address: (entry.shipping_address as schema.OrderAddress | undefined) ?? null,
        requires_shipping: requiresShipping,
        currency: channel.currency_code,
        prices_entered_with_tax: true,
        display_gross_prices: true,
        tax_calculation_strategy: 'none',
        undiscounted_subtotal_net_amount: toNumeric(subtotalNet),
        undiscounted_subtotal_gross_amount: toNumeric(subtotalGross),
        subtotal_net_amount: toNumeric(subtotalNet),
        subtotal_gross_amount: toNumeric(subtotalGross),
        undiscounted_shipping_net_amount: toNumeric(shippingNet),
        undiscounted_shipping_gross_amount: toNumeric(shippingGross),
        shipping_net_amount: toNumeric(shippingNet),
        shipping_gross_amount: toNumeric(shippingGross),
        shipping_tax_rate: entry.shipping_tax_rate,
        shipping_tax_amount: toNumeric(shippingGross - shippingNet),
        total_net_amount: toNumeric(totalNet),
        total_gross_amount: toNumeric(totalGross),
        total_tax_amount: toNumeric(totalGross - totalNet),
        undiscounted_total_net_amount: toNumeric(totalNet),
        undiscounted_total_gross_amount: toNumeric(totalGross),
        shipment_status: requiresShipping ? 'none' : 'not_applicable',
        delivery_type: entry.shipping_method_name ? 'shipping' : 'none',
        shipping_method_name: entry.shipping_method_name ?? null,
        lines_count: entry.lines.length,
        items_quantity: entry.lines.reduce((sum, line) => sum + line.quantity, 0),
        tags: [...new Set((entry.tags ?? []).map((tag) => tag.trim().toLowerCase()))],
        metadata: entry.metadata ?? {},
        external_reference: entry.external_reference ?? null,
        is_test: environment.kind !== 'production',
        placed_at: placedAt,
        confirmed_at: cancelled ? null : placedAt,
        fulfilled_at: fulfilledAll ? placedAt : null,
        cancelled_at: cancelled ? placedAt : null,
        cancel_reason: cancelled ? 'staff_other' : null,
        ...createdColumns(context),
      })
      .returning();
    if (!inserted) throw new ApiError({ code: 'INTERNAL' });

    // §8.3 figures from the imported paid amount (no F16 transaction behind it).
    const charged = parseAmount(entry.paid_amount);
    const figures = paymentFigures(inserted, { charged, authorized: 0n });
    const [order] = await db
      .update(schema.salesOrder)
      .set({
        total_charged_amount: toNumeric(charged),
        charge_basis_amount: toNumeric(figures.chargeBasis),
        amount_due: toNumeric(figures.amountDue),
        charge_status: figures.chargeStatus,
        authorize_status: figures.authorizeStatus,
        refund_status: figures.refundStatus,
        paid_at: figures.chargeStatus === 'full' ? placedAt : null,
      })
      .where(eq(schema.salesOrder.id, inserted.id))
      .returning();
    if (!order) throw new ApiError({ code: 'INTERNAL' });

    await db.insert(schema.orderLine).values(
      lines.map(({ line, unitGross, unitNet, gross, net }, sort) => ({
        environment_id: environment.id,
        order_id: order.id,
        sort,
        variant_id: line.variant_id ? (decodePublicId('var', line.variant_id) ?? null) : null,
        product_type_kind: 'standard' as const,
        product_name: line.product_name,
        variant_name: line.variant_name ?? '',
        sku: line.sku ?? null,
        is_shipping_required: line.is_shipping_required,
        quantity: line.quantity,
        quantity_fulfilled: line.quantity_fulfilled,
        quantity_cancelled: cancelled ? line.quantity - line.quantity_fulfilled : 0,
        base_unit_price_amount: toNumeric(unitGross),
        undiscounted_unit_price_net_amount: toNumeric(unitNet),
        undiscounted_unit_price_gross_amount: toNumeric(unitGross),
        undiscounted_total_price_net_amount: toNumeric(net),
        undiscounted_total_price_gross_amount: toNumeric(gross),
        unit_price_net_amount: toNumeric(unitNet),
        unit_price_gross_amount: toNumeric(unitGross),
        line_subtotal_net_amount: toNumeric(net),
        line_subtotal_gross_amount: toNumeric(gross),
        total_price_net_amount: toNumeric(net),
        total_price_gross_amount: toNumeric(gross),
        tax_rate: line.tax_rate,
        tax_amount: toNumeric(gross - net),
      })),
    );

    await recordEvent(context, order, 'imported', {
      data: { source: input.source, stock_policy: input.stock_policy },
      occurred_at: deps.now(),
    });
    await writeAudit(deps.audit, context, {
      operation: 'order.import',
      action: 'create',
      resource: { type: 'order', id: order.id },
      after: order,
      context: { source: input.source, stock_policy: input.stock_policy },
    });
    const view = eventData(await presentOrder(await loadView(order), new Set()));
    const options = { channelId: order.channel_id, isTest: order.is_test };
    await emitOrder(context, orderImported.type, order.id, view, options);
    if (input.emit_created) await emitOrder(context, orderCreated.type, order.id, view, options);
    return { id: ordId(order.id), number };
  }

  return {
    import: (async (input, context) => {
      const results = [];
      for (const [index, entry] of input.orders.entries()) {
        // Each order in its own savepoint: a refused order leaves the others in place.
        try {
          const done = await db.transaction(() => importOne(entry, index, input, context));
          results.push({ index, ok: true, id: done.id, number: done.number, error: null });
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          const item = error.items[0];
          results.push({
            index,
            ok: false,
            id: null,
            number: null,
            error: { code: item?.code ?? 'INTERNAL', field: item?.field ?? null },
          });
        }
      }
      return { results };
    }) satisfies OperationHandler<typeof orderImport>,
  };
}
