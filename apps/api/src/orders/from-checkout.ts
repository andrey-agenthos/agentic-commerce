import { db, eq, schema } from '@commerce/db';
import type { CheckoutOrderRef, CheckoutOrderSnapshot, CheckoutOrders } from '../checkout/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import { allocationService } from '../inventory/allocations.js';
import { resolveInventoryDependencies } from '../inventory/ports.js';
import { loadPolicy } from '../inventory/stock-locks.js';
import { insertOrder } from './create.js';
import { autoIssueInvoice } from './invoices.js';
import type { OrderDependencies } from './ports.js';
import { eventData, loadView, presentOrder } from './present.js';
import { emitOrder, type OrderRow } from './support.js';

// F18.2 creation from a completed checkout (F18 §8.2, F15 §8.8 step 7), in F15's completion
// transaction: the placed order from F15's §8.8.2 snapshot (lines copied, never re-priced), F10
// allocation of the checkout's reservations (or a hold until payment when the channel allocates on
// payment), and `order.created`. F13 redemptions and F16 reassignment stay with F15.

const DELIVERY_TYPE: Record<
  NonNullable<CheckoutOrderSnapshot['delivery']>['kind'],
  schema.OrderDeliveryType
> = {
  shipping: 'shipping',
  click_and_collect: 'collection_point',
  pickup_point: 'pickup_point',
};

/** A checkout address as the order keeps it (street and city are required there). */
function orderAddress(address: schema.CheckoutAddress | null): schema.OrderAddress | null {
  if (!address) return null;
  return {
    first_name: address.first_name,
    last_name: address.last_name,
    company_name: address.company_name,
    street_address_1: address.street_address_1 ?? '',
    street_address_2: address.street_address_2,
    city: address.city ?? '',
    city_area: address.city_area,
    postal_code: address.postal_code,
    country: address.country,
    country_area: address.country_area,
    phone: address.phone,
    vat_id: address.vat_id,
    validation_status: address.validation_status,
  };
}

/**
 * Copies the checkout's discounts to `order_discount` (F18 §5.3): checkout line ids become order
 * line ids; a discount of a line that is not an order line (bundle components) keeps the order
 * scope without a line. Immutable facts of the placed order.
 */
async function copyDiscounts(
  order: OrderRow,
  lines: readonly { id: string; checkout_line_id: string | null }[],
  discounts: CheckoutOrderSnapshot['discounts'],
): Promise<void> {
  if (discounts.length === 0) return;
  const byCheckoutLine = new Map(
    lines.flatMap((line) => (line.checkout_line_id ? [[line.checkout_line_id, line.id]] : [])),
  );
  const orderLine = (lineId: string | null) =>
    lineId === null ? null : (byCheckoutLine.get(lineId) ?? null);
  await db.insert(schema.orderDiscount).values(
    discounts.map((discount) => {
      const lineId = orderLine(discount.line_id);
      return {
        environment_id: order.environment_id,
        order_id: order.id,
        scope: discount.scope === 'line' && lineId === null ? 'order' : discount.scope,
        order_line_id: discount.scope === 'line' ? lineId : null,
        source: discount.source,
        source_id: discount.source_id,
        promotion_rule_id: discount.promotion_rule_id,
        voucher_code: discount.voucher_code,
        voucher_code_id: discount.voucher_code_id,
        discount_class:
          discount.discount_class ?? (discount.scope === 'shipping' ? 'shipping' : discount.scope),
        promotion_type: discount.promotion_type,
        name: discount.name,
        reason: discount.reason,
        value_type: discount.value_type,
        value: discount.value,
        amount: discount.amount,
        currency: discount.currency,
        allocations: discount.allocations.flatMap((entry) => {
          const id = orderLine(entry.line_id);
          return id === null ? [] : [{ order_line_id: id, amount: entry.amount }];
        }),
        unit_amounts:
          discount.unit_amounts?.flatMap((entry) => {
            const id = orderLine(entry.line_id);
            return id === null
              ? []
              : [{ order_line_id: id, units: entry.units, unit_discount: entry.unit_discount }];
          }) ?? null,
        quantity_affected: discount.quantity_affected,
        application_count: discount.application_count,
        is_gift_reward: discount.is_gift_reward,
      };
    }),
  );
}

const ref = (order: OrderRow): CheckoutOrderRef => ({
  id: order.id,
  number: order.number ?? '',
  token: order.public_token,
  status: order.status,
});

export class OrderFromCheckout implements CheckoutOrders {
  #allocations: ReturnType<typeof allocationService> | undefined;

  constructor(private readonly deps: Pick<OrderDependencies, 'numbering' | 'now'>) {}

  get #allocator() {
    this.#allocations ??= allocationService(resolveInventoryDependencies());
    return this.#allocations;
  }

  async find(orderId: string): Promise<CheckoutOrderRef | null> {
    const [order] = await db
      .select()
      .from(schema.salesOrder)
      .where(eq(schema.salesOrder.id, orderId))
      .limit(1);
    return order ? ref(order) : null;
  }

  async create(
    context: OperationContext,
    snapshot: CheckoutOrderSnapshot,
  ): Promise<CheckoutOrderRef> {
    const environment = context.environment;
    if (!environment) throw new Error('order creation needs an environment');
    const [channel] = await db
      .select({ code: schema.channel.code })
      .from(schema.channel)
      .where(eq(schema.channel.id, snapshot.channelId))
      .limit(1);
    const delivery = snapshot.delivery;
    const eventContext = {
      requestId: context.requestId,
      principal: context.principal,
      ...(context.via ? { via: context.via } : {}),
      environmentId: environment.id,
      environmentKind: environment.kind,
    };
    const order = await insertOrder(this.deps, eventContext, {
      channelId: snapshot.channelId,
      channelCode: channel?.code ?? '',
      currency: snapshot.currency,
      origin: 'checkout',
      checkoutId: snapshot.checkoutId,
      customerId: snapshot.customerId,
      customerEmail: snapshot.email,
      customerPhone: snapshot.billingAddress?.phone ?? snapshot.shippingAddress?.phone ?? null,
      customerNote: snapshot.customerNote,
      giftMessage: snapshot.giftMessage,
      purchaseOrderNumber: snapshot.purchaseOrderNumber,
      ...(snapshot.locale ? { customerLocale: snapshot.locale } : {}),
      billingAddress: orderAddress(snapshot.billingAddress),
      shippingAddress: orderAddress(snapshot.shippingAddress),
      pricesEnteredWithTax: snapshot.pricesEnteredWithTax,
      shippingNet: delivery?.priceNet ?? '0',
      shippingGross: delivery?.priceGross ?? '0',
      shippingMethodName: delivery?.methodName ?? null,
      deliveryType: delivery ? DELIVERY_TYPE[delivery.kind] : 'none',
      // A bundle is its parent line and its component lines (F15 BR-F15-06, 03 C-01).
      lines: snapshot.lines.map((line) => ({
        variantId: line.variantId,
        productId: line.productId,
        ...(line.lineKind === 'bundle_parent'
          ? { productTypeKind: 'bundle' as const }
          : line.productKind && line.productKind !== 'bundle'
            ? { productTypeKind: line.productKind }
            : {}),
        metadata: line.metadata,
        parentCheckoutLineId: line.parentLineId,
        productName: line.productName,
        variantName: line.variantName,
        sku: line.sku,
        quantity: line.quantity,
        isShippingRequired: line.isShippingRequired,
        unitPriceNet: line.unitPriceNet,
        unitPriceGross: line.unitPriceGross,
        undiscountedUnitPriceNet: line.undiscountedUnitPriceNet,
        undiscountedUnitPriceGross: line.undiscountedUnitPriceGross,
        taxRate: line.taxRate,
        checkoutLineId: line.checkoutLineId,
        totalNet: line.totalNet,
        totalGross: line.totalGross,
      })),
      ...(Number(snapshot.storeCreditApplied) > 0
        ? { storeCreditTender: snapshot.storeCreditApplied }
        : {}),
      ...(Number(snapshot.giftCardApplied ?? '0') > 0
        ? { giftCardTender: snapshot.giftCardApplied }
        : {}),
    });

    // F18 §5.3: the checkout's AppliedDiscounts as order discounts, lines mapped to order lines.
    const orderLines = await db
      .select({
        id: schema.orderLine.id,
        variant_id: schema.orderLine.variant_id,
        quantity: schema.orderLine.quantity,
        checkout_line_id: schema.orderLine.checkout_line_id,
        bundle_parent_line_id: schema.orderLine.bundle_parent_line_id,
      })
      .from(schema.orderLine)
      .where(eq(schema.orderLine.order_id, order.id));
    await copyDiscounts(order, orderLines, snapshot.discounts);

    // F10 §8.7: the checkout's reservations become allocations (or wait for the payment).
    const policy = await loadPolicy(snapshot.channelId);
    if (policy.allocateOn === 'payment') {
      await this.#allocator.holdForPayment(
        snapshot.checkoutId,
        new Date(this.deps.now().getTime() + 24 * 3_600_000),
      );
    } else {
      const lines = orderLines;
      const ship = snapshot.shippingAddress;
      await this.#allocator.allocate(
        eventContext,
        {
          id: order.id,
          ...(order.number ? { number: order.number } : {}),
          channelId: snapshot.channelId,
          origin: 'checkout',
          checkoutId: snapshot.checkoutId,
          ...(ship
            ? {
                destination: {
                  country: ship.country,
                  ...(ship.country_area ? { country_area: ship.country_area } : {}),
                  ...(ship.postal_code ? { postal_code: ship.postal_code } : {}),
                },
              }
            : {}),
          ...(delivery?.pickupWarehouseId ? { pickupWarehouseId: delivery.pickupWarehouseId } : {}),
          lines: lines.flatMap((line) =>
            line.variant_id
              ? [
                  {
                    id: line.id,
                    variantId: line.variant_id,
                    quantity: line.quantity,
                    ...(line.checkout_line_id ? { checkoutLineId: line.checkout_line_id } : {}),
                    ...(line.bundle_parent_line_id
                      ? { parentLineId: line.bundle_parent_line_id }
                      : {}),
                  },
                ]
              : [],
          ),
        },
        { source: 'order_created' },
      );
    }

    const view = eventData(await presentOrder(await loadView(order), new Set()));
    await emitOrder(eventContext, 'order.created', order.id, view, {
      channelId: order.channel_id,
      isTest: order.is_test,
    });
    // §5.14 `auto_issue_invoice_on = order_placed` (F18.13).
    await autoIssueInvoice(this.deps, order, 'order_placed', eventContext);
    return ref(order);
  }
}
