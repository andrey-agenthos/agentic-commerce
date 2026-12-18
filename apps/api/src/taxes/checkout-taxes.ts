import { ApiError, encodePublicId, type TaxResult as TaxCalculation } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type {
  CheckoutAddressSnapshot,
  PricingContext,
  TaxCalculator,
  TaxedAmount,
  TaxLineInput,
  TaxResult,
} from '../checkout/pricing/steps.js';
import { unitsOf } from '../checkout/pricing/steps.js';
import { CustomerGroupPricingContext } from '../customers/groups.js';
import { prepare } from './calculation.js';
import { exemptionMatcher, type CustomerGroupsOf } from './exemptions.js';
import { buyerVat, VatValidator, ViesRestRegistry, type VatRegistry } from './vat.js';
import { calculateFlatRates, type EngineLine } from './engine/engine.js';

// F12 §8.5 `tax.calculate` for the F15 pricing pipeline (step 6, F15 §8.1): the tax address
// (shipping for shippable carts, else billing, else the channel's default country as an estimate),
// flat rates, and the tax app path with its failure policy (BR-F15-25). F12.6 builds the
// `checkout.calculate_taxes` extension point; until then `CheckoutTaxApp` is the port it binds and
// no app is connected (a `tax_app` channel falls back to flat rates, as `tax.calculate` does).

/** A tax calculation request to the channel's tax app (F12 §8.5.1, reduced to what F15 sends). */
export type CheckoutTaxAppRequest = {
  channelId: string;
  checkoutId: string;
  currency: string;
  address: { country: string; country_area: string | null; postal_code: string | null };
  lines: { id: string; tax_class_id: string | null; quantity: number; total: string }[];
  shipping: { tax_class_id: string | null; total: string } | null;
};

/**
 * The `checkout.calculate_taxes` sync call (F12.6). `null`: no app is connected. A rejection
 * (timeout, HTTP error, invalid response) is a tax app failure (§8.5).
 */
export interface CheckoutTaxApp {
  calculate(request: CheckoutTaxAppRequest, timeoutMs: number): Promise<TaxCalculation | null>;
}

export class NoCheckoutTaxApp implements CheckoutTaxApp {
  calculate(): Promise<null> {
    return Promise.resolve(null);
  }
}

const decimal = (units: bigint): string => {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const text = `${(abs / 10_000n).toString()}.${(abs % 10_000n).toString().padStart(4, '0')}`;
  return negative ? `-${text}` : text;
};

/** `undiscounted` scaled like `amount` → `taxed` (exact when they are equal). */
function scale(value: bigint, amount: bigint, undiscounted: bigint): bigint {
  if (amount === 0n) return undiscounted;
  return (value * undiscounted) / amount;
}

function taxed(
  line: { total_net: string; total_gross: string; tax_amount: string; tax_rate: string },
  amount: bigint,
  undiscounted: bigint,
): TaxedAmount {
  const net = unitsOf(line.total_net);
  const gross = unitsOf(line.total_gross);
  return {
    net,
    gross,
    tax: unitsOf(line.tax_amount),
    rate: unitsOf(line.tax_rate),
    undiscountedNet: amount === undiscounted ? net : scale(net, amount, undiscounted),
    undiscountedGross: amount === undiscounted ? gross : scale(gross, amount, undiscounted),
  };
}

const untaxed = (amount: bigint, undiscounted: bigint): TaxedAmount => ({
  net: amount,
  gross: amount,
  tax: 0n,
  rate: 0n,
  undiscountedNet: undiscounted,
  undiscountedGross: undiscounted,
});

/**
 * F12 §8.5 `tax_address` (BR-F12-43): shipping for shippable carts, else billing, else the pickup
 * warehouse of click & collect, else an estimate.
 */
function taxAddress(
  ctx: PricingContext,
  lines: readonly TaxLineInput[],
): CheckoutAddressSnapshot | null {
  if (lines.some((line) => line.isShippingRequired) && ctx.shippingAddress) {
    return ctx.shippingAddress;
  }
  return ctx.billingAddress ?? ctx.delivery?.pickupAddress ?? null;
}

export class CheckoutTaxes implements TaxCalculator {
  constructor(
    private readonly app: CheckoutTaxApp = new NoCheckoutTaxApp(),
    private readonly groups: CustomerGroupsOf = new CustomerGroupPricingContext(),
    registry: VatRegistry = new ViesRestRegistry(),
  ) {
    this.#vat = new VatValidator(registry);
  }

  readonly #vat: VatValidator;

  async calculate(
    ctx: PricingContext,
    doc: Parameters<TaxCalculator['calculate']>[1],
  ): Promise<TaxResult> {
    const shippingIn = doc.shipping;
    if (doc.lines.length === 0 && shippingIn === null) {
      return {
        status: 'not_calculated',
        displayGrossPrices: true,
        lines: new Map(),
        shipping: untaxed(0n, 0n),
        error: null,
        taxExemptionId: null,
      };
    }
    const address = taxAddress(ctx, doc.lines);
    const isEstimate = address === null;
    const prepared = await prepare(
      encodePublicId('chn', ctx.channelId),
      address === null ? {} : { country: address.country, country_area: address.country_area },
      ctx.now.toISOString().slice(0, 10),
      {
        lineRefs: doc.lines.map((line) => ({
          tax_class_id: line.taxClassId === null ? null : encodePublicId('txc', line.taxClassId),
        })),
        shippingRef:
          !shippingIn || shippingIn.taxClassId === null
            ? null
            : encodePublicId('txc', shippingIn.taxClassId),
      },
    );
    const displayGrossPrices = prepared.engine.config.display_gross;
    const failure = (code: string, message: string): TaxResult => ({
      status: 'error',
      displayGrossPrices,
      lines: new Map(doc.lines.map((l) => [l.lineId, untaxed(l.amount, l.undiscountedAmount)])),
      shipping: untaxed(shippingIn?.amount ?? 0n, shippingIn?.undiscounted ?? 0n),
      error: { code, message },
      taxExemptionId: null,
    });

    // F12.5 BR-F12-30: the shopper's (and its groups') exemptions for the tax address.
    const exemptions = await exemptionMatcher(
      ctx.customerId,
      this.groups,
      prepared.engine.address,
      ctx.now.toISOString().slice(0, 10),
    );
    // F12.4 BR-F12-21: the buyer's VAT ID (billing address) for reverse charge. An F18 document
    // (F15.15 draft order / order edit) prices under its order id.
    const isDocument = ctx.surface === 'draft_order' || ctx.surface === 'order_edit';
    const vat = await buyerVat(
      this.#vat,
      ctx.billingAddress?.vat_id ?? null,
      prepared.engine,
      isDocument
        ? { subject: 'order', subject_id: encodePublicId('ord', ctx.checkoutId) }
        : { subject: 'checkout', subject_id: encodePublicId('chk', ctx.checkoutId) },
    );
    let result: TaxCalculation | null = null;
    let fellBack = false;
    const usesApp =
      prepared.strategy === 'tax_app' && prepared.engine.config.charge_taxes && !isEstimate;
    if (usesApp) {
      try {
        result = await this.app.calculate(
          {
            channelId: ctx.channelId,
            checkoutId: ctx.checkoutId,
            currency: ctx.currency,
            address: {
              country: prepared.engine.address.country,
              country_area: prepared.engine.address.country_area,
              postal_code: address.postal_code,
            },
            lines: doc.lines.map((line) => ({
              id: line.lineId,
              tax_class_id: line.taxClassId,
              quantity: line.quantity,
              total: decimal(line.amount),
            })),
            shipping: shippingIn
              ? { tax_class_id: shippingIn.taxClassId, total: decimal(shippingIn.amount) }
              : null,
          },
          prepared.timeoutMs,
        );
      } catch (error) {
        // BR-F15-25: block (the default) fails closed; fallback_flat_rates estimates.
        if (prepared.failurePolicy !== 'fallback_flat_rates') {
          return failure(
            'TAX_APP_FAILED',
            error instanceof Error ? error.message : 'The tax app did not answer.',
          );
        }
        fellBack = true;
      }
    }
    if (result === null) {
      try {
        result = calculateFlatRates({
          ...prepared.engine,
          lines: doc.lines.map((line, index): EngineLine => ({
            id: line.lineId,
            quantity: line.quantity,
            total: line.amount,
            taxClass: prepared.classOf(index),
            isShippingRequired: line.isShippingRequired,
          })),
          shipping: shippingIn
            ? { total: shippingIn.amount, taxClass: prepared.shippingClass() }
            : null,
          exemptionFor: exemptions.exemptionFor,
          buyerVatValidFor: vat.validFor,
          buyerVatEvidence: vat.evidence,
          isEstimate: isEstimate || fellBack,
          source: fellBack || usesApp ? 'fallback_flat_rates' : 'flat_rates',
          trace: false,
          now: ctx.now,
        });
      } catch (error) {
        if (error instanceof ApiError) {
          return failure(error.items[0]?.code ?? 'TAX_CALCULATION_FAILED', error.message);
        }
        throw error;
      }
    }
    if (result.status === 'failed') return failure('TAX_CALCULATION_FAILED', 'Tax result failed.');
    const byId = new Map(result.lines.map((line) => [line.id, line]));
    const lines = new Map<string, TaxedAmount>();
    for (const line of doc.lines) {
      const found = byId.get(line.lineId);
      lines.set(
        line.lineId,
        found
          ? taxed(found, line.amount, line.undiscountedAmount)
          : untaxed(line.amount, line.undiscountedAmount),
      );
    }
    const shipping =
      shippingIn && result.shipping
        ? taxed(result.shipping, shippingIn.amount, shippingIn.undiscounted)
        : untaxed(shippingIn?.amount ?? 0n, shippingIn?.undiscounted ?? 0n);
    return {
      status: isEstimate || fellBack ? 'estimated' : 'calculated',
      displayGrossPrices,
      lines,
      shipping,
      error: null,
      taxExemptionId: exemptions.used(),
    };
  }

  /** §8.2 hash input: the channel's and environment's tax configuration and the rate table. */
  async version(ctx: PricingContext): Promise<string> {
    const rows = await db.execute<{ v: string | null }>(sql`
      select concat_ws(':',
        (select version::text from channel_tax_config where channel_id = ${ctx.channelId}),
        (select version::text from tax_configuration limit 1),
        (select max(updated_at)::text from ${schema.taxClassCountryRate}),
        (select max(updated_at)::text from ${schema.taxExemption}
          where customer_id = ${ctx.customerId} or subject_type = 'customer_group')) as v`);
    return rows.rows[0]?.v ?? 'none';
  }
}
