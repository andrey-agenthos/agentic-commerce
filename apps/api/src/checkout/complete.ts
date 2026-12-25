import {
  ApiError,
  checkoutError,
  encodePublicId,
  type checkoutComplete,
  type storefrontCheckoutComplete,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { channelPricesEnteredWithTax } from '../taxes/channel-tax.js';
import { formatDecimal } from '../taxes/engine/money.js';
import { loadDelivery } from './delivery.js';
import type { CheckoutDependencies, CheckoutOrderSnapshot, CheckoutVariant } from './ports.js';
import {
  currencyDecimals,
  discountsOf,
  giftCardsOf,
  linesOf,
  recalculate,
  type PipelineDeps,
} from './pricing/pipeline.js';
import { unitsOf } from './pricing/steps.js';
import { presentAdminCheckout, presentCheckout } from './present.js';
import { loadCheckoutSettings } from './settings.js';
import {
  actorColumns,
  emitCheckoutEvent,
  loadAdminCheckout,
  loadStorefrontCheckout,
  selectCheckout,
  type CheckoutRow,
  type LineRow,
} from './store.js';

// F15 §8.8 completion (slice F15.8). The whole operation runs in the request's transaction: the
// checkout row is locked FOR UPDATE, so a concurrent completion waits and then finds the checkout
// completed (AC-F15-10); any failure rolls the order, redemptions and reassignment back together.

/** F13 failures between reserve and commit that mean "the price changed" (§8.8 catch). */
const PRICE_CHANGING = new Set([
  'DISCOUNT_NO_LONGER_AVAILABLE',
  'VOUCHER_NO_LONGER_AVAILABLE',
  'GIFT_CARD_INSUFFICIENT_BALANCE',
  'STORE_CREDIT_INSUFFICIENT',
]);

const money = (value: string, decimals: number) => formatDecimal(unitsOf(value), decimals);
const four = (value: string) => formatDecimal(unitsOf(value), 4);

/** The product kind of every line's variant (gift cards and digital lines, F13.13 / F18). */
async function productKindsOf(
  deps: CheckoutDependencies,
  row: CheckoutRow,
  lines: readonly LineRow[],
): Promise<Map<string, CheckoutVariant['productKind']>> {
  const ids = [...new Set(lines.flatMap((line) => (line.variant_id ? [line.variant_id] : [])))];
  if (ids.length === 0) return new Map();
  const variants = await deps.catalog.variants(row.channel_id, ids, deps.now(), row.customer_id);
  return new Map([...variants].map(([id, variant]) => [id, variant.productKind]));
}

/** §8.8.2 the order snapshot of a priced checkout. */
async function snapshotOf(
  row: CheckoutRow,
  lines: readonly LineRow[],
  kinds: ReadonlyMap<string, CheckoutVariant['productKind']>,
): Promise<CheckoutOrderSnapshot> {
  const delivery = await loadDelivery(row.id);
  // F18.2: the entered basis is the channel's tax setting (F12 `channel_tax_config`); a channel
  // without a tax configuration falls back to the lines (gross when the base is the gross).
  const sample = lines.find((line) => line.line_kind !== 'bundle_component');
  const inferred =
    !sample ||
    unitsOf(sample.base_unit_price_amount) === unitsOf(sample.undiscounted_unit_price_gross_amount);
  const pricesEnteredWithTax = (await channelPricesEnteredWithTax(row.channel_id)) ?? inferred;
  const discounts = await discountsOf(row.id);
  return {
    checkoutId: row.id,
    channelId: row.channel_id,
    currency: row.currency,
    locale: row.locale,
    customerId: row.customer_id,
    email: row.email,
    shippingAddress: row.shipping_address,
    billingAddress: row.billing_address,
    customerNote: row.customer_note,
    giftMessage: row.gift_message,
    purchaseOrderNumber: row.purchase_order_number,
    pricesEnteredWithTax,
    lines: lines.map((line) => ({
      checkoutLineId: line.id,
      lineKind: line.line_kind,
      variantId: line.variant_id,
      productId: line.product_id,
      productName: line.product_name ?? '',
      variantName: line.variant_name ?? '',
      productKind: line.variant_id ? (kinds.get(line.variant_id) ?? null) : null,
      metadata: line.metadata,
      sku: line.sku,
      quantity: line.quantity,
      isShippingRequired: line.is_shipping_required,
      parentLineId: line.bundle_parent_line_id,
      undiscountedUnitPriceNet: four(line.undiscounted_unit_price_net_amount),
      undiscountedUnitPriceGross: four(line.undiscounted_unit_price_gross_amount),
      unitPriceNet: four(line.unit_price_net_amount),
      unitPriceGross: four(line.unit_price_gross_amount),
      totalNet: four(line.total_net_amount),
      totalGross: four(line.total_gross_amount),
      taxRate: four(line.tax_rate),
    })),
    delivery: delivery
      ? {
          kind: delivery.kind,
          methodName: delivery.method_name,
          shippingMethodId: delivery.shipping_method_id,
          pickupWarehouseId: delivery.pickup_warehouse_id,
          priceNet: four(row.shipping_net_amount),
          priceGross: four(row.shipping_gross_amount),
          snapshot: delivery.snapshot,
        }
      : null,
    totals: {
      totalNet: four(row.total_net_amount),
      totalGross: four(row.total_gross_amount),
      amountDue: four(row.amount_due_amount),
    },
    discounts,
    storeCreditApplied: four(row.store_credit_applied_amount),
    giftCardApplied: four(row.gift_card_applied_amount),
    metadata: row.metadata,
  };
}

/** F13 redemption facts of a priced checkout (stored discounts, applied codes). */
export async function redemptionFactsOf(row: CheckoutRow, now: Date) {
  const applied = await discountsOf(row.id);
  return {
    checkoutId: row.id,
    channelId: row.channel_id,
    currency: row.currency,
    customerId: row.customer_id,
    email: row.email,
    applied: applied.map((d) => ({
      source: d.source,
      source_id: d.source_id,
      promotion_rule_id: d.promotion_rule_id,
      voucher_code_id: d.voucher_code_id,
      amount: unitsOf(d.amount),
      application_count: d.application_count,
    })),
    codeIds: row.promo_codes.flatMap((code) =>
      code.status === 'applied' && code.voucher_code_id ? [code.voucher_code_id] : [],
    ),
    now,
  };
}

export function completionHandler(deps: CheckoutDependencies, pipeline: PipelineDeps) {
  async function finished(row: CheckoutRow, alreadyCompleted: boolean) {
    const order = row.order_id ? await deps.orders.find(row.order_id) : null;
    if (!order) throw checkoutError('CHECKOUT_NOT_ACTIVE', 'id');
    return {
      order: { ...order, id: encodePublicId('ord', order.id) },
      checkout: await presentCheckout(row, await linesOf(row.id)),
      already_completed: alreadyCompleted,
    };
  }

  /** §8.8 step 5: the channel's requirement against F16's fresh summary. */
  async function assertPaid(row: CheckoutRow, decimals: number, override?: 'none') {
    const settings = await loadCheckoutSettings(row.channel_id);
    const due = unitsOf(row.amount_due_amount);
    const requirement = override ?? settings.completion_payment_requirement;
    if (due === 0n || requirement === 'none') return;
    const paid = await deps.payments.summary(row.id);
    const covered =
      requirement === 'full_charge' ? paid.charged >= due : paid.authorized + paid.charged >= due;
    if (covered || paid.offlinePending >= due) return;
    const amounts = {
      amount_due: formatDecimal(due, decimals),
      authorized: formatDecimal(paid.authorized, decimals),
      charged: formatDecimal(paid.charged, decimals),
      pending: formatDecimal(paid.pending, decimals),
    };
    if (paid.pending > 0n && paid.authorized + paid.charged + paid.pending >= due) {
      throw checkoutError('PAYMENT_PENDING', 'id', amounts);
    }
    throw checkoutError('CHECKOUT_NOT_FULLY_PAID', 'id', amounts);
  }

  async function complete(
    context: OperationContext,
    row: CheckoutRow,
    input: {
      expected_total_gross?: string | undefined;
      metadata?: Record<string, unknown> | undefined;
      accept_terms?: boolean | undefined;
      /** §8.8 step 5: staff with `checkouts:write` and `orders:write` only (checked by the caller). */
      payment_requirement_override?: 'none' | undefined;
    },
    completedBy: 'shopper' | 'staff' | 'auto',
  ) {
    if (row.status === 'completed') return finished(row, true);
    if (row.status === 'expired') throw checkoutError('CHECKOUT_EXPIRED', 'id');
    if (row.status !== 'active') throw checkoutError('CHECKOUT_NOT_ACTIVE', 'id');

    // 2. Static input, 3. forced recalculation (BR-F15-21).
    let current = row;
    if (input.accept_terms === true) {
      // §8.8 step 2: the shopper accepted the channel's current terms version.
      const settings = await loadCheckoutSettings(row.channel_id);
      const [accepted] = await db
        .update(schema.checkout)
        .set({ terms_accepted_at: deps.now(), terms_version: settings.terms_version })
        .where(eq(schema.checkout.id, row.id))
        .returning();
      current = accepted ?? current;
    }
    if (input.metadata) {
      const [updated] = await db
        .update(schema.checkout)
        .set({ metadata: { ...current.metadata, ...input.metadata } })
        .where(eq(schema.checkout.id, row.id))
        .returning();
      current = updated ?? current;
    }
    const priced = await recalculate(pipeline, current, { force: true });
    current = priced.row;
    const decimals = await currencyDecimals(current.currency);
    if (
      input.expected_total_gross !== undefined &&
      unitsOf(input.expected_total_gross) !== unitsOf(current.total_gross_amount)
    ) {
      throw checkoutError('CHECKOUT_PRICE_CHANGED', 'expected_total_gross', {
        old: formatDecimal(unitsOf(input.expected_total_gross), decimals),
        new: money(current.total_gross_amount, decimals),
      });
    }
    const blocking = current.problems.filter((problem) => problem.severity === 'blocking');
    if (blocking.length > 0) {
      throw checkoutError('CHECKOUT_HAS_PROBLEMS', 'id', {
        problems: blocking.map((problem) => problem.code),
      });
    }
    // 5. Payment sufficiency.
    await assertPaid(current, decimals, input.payment_requirement_override);

    // 6.–7. F13 reserve, F18 order, F13 commit, F16 reassignment, status.
    const facts = await redemptionFactsOf(current, deps.now());
    try {
      await deps.discounts.reserve(facts);
      const kinds = await productKindsOf(deps, current, priced.lines);
      const order = await deps.orders.create(
        context,
        await snapshotOf(current, priced.lines, kinds),
      );
      const credit = unitsOf(current.store_credit_applied_amount);
      const giftCards = (await giftCardsOf(current.id))
        .filter((card) => card.status === 'applied' && unitsOf(card.applied_amount) > 0n)
        .map((card) => ({ giftCardId: card.gift_card_id, amount: unitsOf(card.applied_amount) }));
      await deps.discounts.commit({
        ...facts,
        orderId: order.id,
        giftCards,
        storeCredit:
          credit > 0n && current.customer_id !== null
            ? { customerId: current.customer_id, amount: credit }
            : null,
      });
      await deps.payments.reassignToOrder(current.id, order.id);
      // F20 BR-F20-34: the held points are spent on the order.
      await deps.loyalty.commit(context, current.id, order.id);
      // 7. F14 address book (customer checkouts, the shopper's save flags).
      if (current.customer_id !== null) {
        await deps.customers.saveAddresses(
          current.customer_id,
          {
            shipping: current.save_shipping_address ? current.shipping_address : null,
            billing: current.save_billing_address ? current.billing_address : null,
          },
          context,
        );
      }
      const now = deps.now();
      const [completed] = await db
        .update(schema.checkout)
        .set({
          status: 'completed',
          completed_at: now,
          order_id: order.id,
          completion_attempt_id: null,
          completion_attempts: sql`${schema.checkout.completion_attempts} + 1`,
          auto_complete_at: null,
          version: sql`${schema.checkout.version} + 1`,
          ...actorColumns(context, 'updated'),
        })
        .where(eq(schema.checkout.id, current.id))
        .returning();
      const done = completed ?? current;
      const original =
        done.recovered_from_checkout_id === null
          ? undefined
          : await selectCheckout(done.recovered_from_checkout_id, false);
      const recoverySource = done.recovery_source ?? original?.recovery_source ?? null;
      await emitCheckoutEvent(context, 'checkout.completed', done, {
        checkout_id: encodePublicId('chk', done.id),
        order_id: encodePublicId('ord', order.id),
        channel_id: encodePublicId('chn', done.channel_id),
        customer_id: done.customer_id === null ? null : encodePublicId('cus', done.customer_id),
        email: done.email,
        total_gross: money(done.total_gross_amount, decimals),
        currency: done.currency,
        completed_by: completedBy,
        recovered: done.recovered_at !== null || done.recovered_from_checkout_id !== null,
        recovery_source: recoverySource,
        recovered_from_checkout_id:
          done.recovered_from_checkout_id === null
            ? null
            : encodePublicId('chk', done.recovered_from_checkout_id),
      });
      return {
        order: { ...order, id: encodePublicId('ord', order.id) },
        checkout: await presentCheckout(done, priced.lines),
        already_completed: false,
      };
    } catch (error) {
      const code = error instanceof ApiError ? error.items[0]?.code : undefined;
      if (code !== undefined && PRICE_CHANGING.has(code)) {
        throw checkoutError('CHECKOUT_PRICE_CHANGED', 'id', {
          reason: code,
          old: money(current.total_gross_amount, decimals),
        });
      }
      throw error;
    }
  }

  const storefrontComplete: OperationHandler<typeof storefrontCheckoutComplete> = async (
    input,
    context,
  ) => {
    const row = await loadStorefrontCheckout(context, input.id, { lock: true });
    context.cache?.private();
    return complete(context, row, input, 'shopper');
  };

  /** §9.4 `checkout.complete` (admin): staff complete for the shopper (`completed_by: staff`). */
  const adminComplete: OperationHandler<typeof checkoutComplete> = async (input, context) => {
    if (
      input.payment_requirement_override !== undefined &&
      !context.principal.permissions.has('orders:write')
    ) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        details: { missing_permissions: ['orders:write'], reason: 'missing_permissions' },
      });
    }
    const found = await loadAdminCheckout(context, input.id);
    const [row] = await db
      .select()
      .from(schema.checkout)
      .where(eq(schema.checkout.id, found.id))
      .for('update');
    const result = await complete(context, row ?? found, input, 'staff');
    const [done] = await db.select().from(schema.checkout).where(eq(schema.checkout.id, found.id));
    const final = done ?? found;
    return {
      order: result.order,
      checkout: await presentAdminCheckout(final, await linesOf(final.id)),
      already_completed: result.already_completed,
    };
  };

  return { complete, storefrontComplete, adminComplete };
}
