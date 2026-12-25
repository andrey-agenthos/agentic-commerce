import {
  encodePublicId,
  type AdminCheckout,
  type Checkout,
  type CheckoutAddress,
  type CheckoutProblem,
} from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import { formatDecimal, formatRate, roundCurrency } from '../taxes/engine/money.js';
import { loadDelivery, presentDelivery, type DeliveryRow } from './delivery.js';
import { discountsOf, giftCardsOf } from './pricing/pipeline.js';
import { unitsOf } from './pricing/steps.js';
import { problemText, type StoredProblem } from './problems.js';
import type { CheckoutRow, LineRow } from './store.js';

// F15 §9.1 the checkout representation. Amounts are shown with the currency's places, rates with
// four; ids are public (`chk_`, `chl_`, `var_`, `prd_`, `chn_`, `cus_`).

type Presenter = {
  decimals: number;
  channelSlug: string;
  discounts: schema.CheckoutDiscountRow[];
  delivery: DeliveryRow | null;
  giftCards: schema.CheckoutGiftCardRow[];
};

/** Public id prefixes of a discount's source (§5.3 `source_id`). */
const SOURCE_PREFIX: Record<string, string | undefined> = {
  promotion: 'prm',
  voucher: 'vch',
  loyalty: 'lrd',
  price_list: 'prl',
};

async function presenterOf(row: CheckoutRow): Promise<Presenter> {
  const [channel] = await db
    .select({ slug: schema.channel.slug })
    .from(schema.channel)
    .where(eq(schema.channel.id, row.channel_id))
    .limit(1);
  const [currency] = await db
    .select({ decimals: schema.currency.decimals })
    .from(schema.currency)
    .where(eq(schema.currency.code, row.currency))
    .limit(1);
  return {
    decimals: currency?.decimals ?? 2,
    channelSlug: channel?.slug ?? '',
    discounts: await discountsOf(row.id),
    delivery: await loadDelivery(row.id),
    giftCards: await giftCardsOf(row.id),
  };
}

const iso = (value: Date) => value.toISOString();
const isoOrNull = (value: Date | null) => (value === null ? null : value.toISOString());
const pub = (prefix: string, id: string | null) =>
  id === null ? null : encodePublicId(prefix, id);

function presentProblem(problem: StoredProblem): CheckoutProblem {
  return {
    code: problem.code,
    severity: problem.severity,
    scope: problem.scope,
    line_id: pub('chl', problem.line_id ?? null),
    variant_id: pub('var', problem.variant_id ?? null),
    details: problem.details ?? {},
    message: problemText(problem.code),
    message_key: problem.message_key,
    since: problem.since,
  };
}

function presentAddress(address: schema.CheckoutAddress | null): CheckoutAddress | null {
  if (address === null) return null;
  return {
    first_name: address.first_name,
    last_name: address.last_name,
    company_name: address.company_name,
    street_address_1: address.street_address_1,
    street_address_2: address.street_address_2,
    city: address.city,
    city_area: address.city_area,
    postal_code: address.postal_code,
    country: address.country,
    country_area: address.country_area,
    phone: address.phone,
    vat_id: address.vat_id,
    validation_status: address.validation_status,
    is_partial: address.is_partial,
  };
}

/** Blocking problems or a checkout that is no longer active stop completion (§8.6). */
export const canComplete = (row: CheckoutRow) =>
  row.status === 'active' && !row.problems.some((p) => p.severity === 'blocking');

export type PresentOptions = {
  /** The stored prices are past `prices_expire_at` and were not recalculated (BR-F15-20). */
  stale?: boolean;
};

function build(
  p: Presenter,
  row: CheckoutRow,
  lines: readonly LineRow[],
  options: PresentOptions,
  admin: boolean,
) {
  const m = (value: string | null) =>
    formatDecimal(roundCurrency(unitsOf(value ?? '0'), 1n, p.decimals), p.decimals);
  const mOrNull = (value: string | null) => (value === null ? null : m(value));
  const rate = (value: string) => formatRate(unitsOf(value));
  const presentLine = (line: LineRow) => {
    const base = {
      id: encodePublicId('chl', line.id),
      line_kind: line.line_kind,
      quantity: line.quantity,
      variant:
        line.variant_id === null
          ? null
          : {
              id: encodePublicId('var', line.variant_id),
              sku: line.sku,
              name: line.variant_name,
              product: { id: pub('prd', line.product_id), name: line.product_name },
              thumbnail_asset_id: pub('ast', line.thumbnail_asset_id),
            },
      is_gift: line.is_gift,
      gift_promotion_rule_id: pub('prr', line.gift_promotion_rule_id),
      bundle_parent_line_id: pub('chl', line.bundle_parent_line_id),
      requires_shipping: line.is_shipping_required,
      unit_price: {
        net: m(line.unit_price_net_amount),
        gross: m(line.unit_price_gross_amount),
        tax: m(
          formatDecimal(
            unitsOf(line.unit_price_gross_amount) - unitsOf(line.unit_price_net_amount),
            4,
          ),
        ),
        currency: row.currency,
      },
      undiscounted_unit_price: {
        net: m(line.undiscounted_unit_price_net_amount),
        gross: m(line.undiscounted_unit_price_gross_amount),
      },
      compare_at_unit_price: mOrNull(line.compare_at_unit_price_amount),
      total: {
        net: m(line.total_net_amount),
        gross: m(line.total_gross_amount),
        tax: m(line.tax_amount),
        tax_rate: rate(line.tax_rate),
      },
      undiscounted_total: {
        net: m(line.undiscounted_total_net_amount),
        gross: m(line.undiscounted_total_gross_amount),
      },
      line_discount: m(line.line_discount_amount),
      order_discount_allocated: m(line.order_discount_allocated_amount),
      discounts: p.discounts.flatMap((d) => {
        if (d.scope === 'line') {
          return d.line_id === line.id
            ? [{ name: d.name, amount: m(d.amount), source: d.source }]
            : [];
        }
        const share = d.allocations.find((a) => a.line_id === line.id);
        return share ? [{ name: d.name, amount: m(share.amount), source: d.source }] : [];
      }),
      prior_unit_price: mOrNull(line.prior_unit_price_amount),
      metadata: line.metadata,
      problems: row.problems.filter((x) => x.line_id === line.id).map(presentProblem),
      added_at: iso(line.added_at),
    };
    return admin
      ? {
          ...base,
          price_source: line.price_source,
          price_list_id: pub('prl', line.price_list_id),
          price_override: mOrNull(line.price_override_amount),
          base_unit_price: m(line.base_unit_price_amount),
          catalogue_unit_price: m(line.catalogue_unit_price_amount),
        }
      : base;
  };

  const checkout: Checkout = {
    id: encodePublicId('chk', row.id),
    status: row.status,
    channel: { id: encodePublicId('chn', row.channel_id), slug: p.channelSlug },
    currency: row.currency,
    email: row.email,
    customer: row.customer_id === null ? null : { id: encodePublicId('cus', row.customer_id) },
    locale: row.locale,
    lines: lines.map(presentLine),
    shipping_address: presentAddress(row.shipping_address),
    billing_address: presentAddress(row.billing_address),
    billing_same_as_shipping: row.billing_same_as_shipping,
    requires_shipping: row.requires_shipping,
    delivery: presentDelivery(p.delivery, m),
    promo_codes: row.promo_codes.map((code) => ({
      code: code.code,
      status: code.status,
      error_code: code.error_code,
      discount_amount: m(code.discount_amount),
    })),
    gift_cards: p.giftCards.map((card) => ({
      last4: card.last4,
      status: card.status,
      inactive_reason: card.inactive_reason,
      applied_amount: m(card.applied_amount),
    })),
    store_credit: {
      requested: row.store_credit_requested,
      requested_amount: mOrNull(row.store_credit_requested_amount),
      applied: m(row.store_credit_applied_amount),
    },
    // `checkout_discount` has no public prefix in the entity registry (02): its id is the engine reference.
    discounts: p.discounts.map((d) => {
      const prefix = SOURCE_PREFIX[d.source];
      return {
        id: d.engine_ref,
        scope: d.scope,
        line_id: pub('chl', d.line_id),
        source: d.source,
        source_id:
          d.source_id === null || prefix === undefined
            ? d.source_id
            : encodePublicId(prefix, d.source_id),
        name: d.name,
        value_type: d.value_type,
        value: d.value_type === 'percentage' ? rate(d.value) : m(d.value),
        amount: m(d.amount),
        voucher_code: d.voucher_code,
        allocations: d.allocations.map((a) => ({
          line_id: encodePublicId('chl', a.line_id),
          amount: m(a.amount),
        })),
      };
    }),
    totals: {
      subtotal: { net: m(row.subtotal_net_amount), gross: m(row.subtotal_gross_amount) },
      subtotal_undiscounted: {
        net: m(row.subtotal_undiscounted_net_amount),
        gross: m(row.subtotal_undiscounted_gross_amount),
      },
      line_discount: m(row.line_discount_amount),
      order_discount: m(row.order_discount_amount),
      shipping: {
        net: m(row.shipping_net_amount),
        gross: m(row.shipping_gross_amount),
        tax: m(row.shipping_tax_amount),
        tax_rate: rate(row.shipping_tax_rate),
      },
      shipping_undiscounted: {
        net: m(row.shipping_undiscounted_net_amount),
        gross: m(row.shipping_undiscounted_gross_amount),
      },
      shipping_discount: m(row.shipping_discount_amount),
      discount_total: m(row.discount_total_amount),
      tax_total: m(row.tax_total_amount),
      total: { net: m(row.total_net_amount), gross: m(row.total_gross_amount) },
      total_undiscounted: {
        net: m(row.undiscounted_total_net_amount),
        gross: m(row.undiscounted_total_gross_amount),
      },
      gift_card_applied: m(row.gift_card_applied_amount),
      store_credit_applied: m(row.store_credit_applied_amount),
      amount_due: m(row.amount_due_amount),
      display_gross_prices: true,
      tax_status: row.tax_status,
    },
    payment: {
      authorize_status: row.authorize_status,
      charge_status: row.charge_status,
      authorized: m(row.authorized_amount),
      charged: m(row.charged_amount),
    },
    customer_note: row.customer_note,
    purchase_order_number: row.purchase_order_number,
    gift_message: row.gift_message,
    terms_accepted_at: isoOrNull(row.terms_accepted_at),
    terms_version: row.terms_version,
    problems: row.problems.map(presentProblem),
    can_complete: canComplete(row),
    prices_stale: options.stale ?? false,
    prices_expire_at: isoOrNull(row.prices_expire_at),
    metadata: row.metadata,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    last_activity_at: iso(row.last_activity_at),
    version: row.version,
  };
  return checkout;
}

export async function presentCheckout(
  row: CheckoutRow,
  lines: readonly LineRow[],
  options: PresentOptions = {},
): Promise<Checkout> {
  return build(await presenterOf(row), row, lines, options, false);
}

export async function presentAdminCheckout(
  row: CheckoutRow,
  lines: readonly LineRow[],
  options: PresentOptions = {},
): Promise<AdminCheckout> {
  const base = build(await presenterOf(row), row, lines, options, true) as AdminCheckout;
  return {
    ...base,
    private_metadata: row.private_metadata,
    origin: row.origin,
    price_hash: row.price_hash,
    prices_calculated_at: isoOrNull(row.prices_calculated_at),
    pricing_version: row.pricing_version,
    tax_error: row.tax_error ?? null,
    abandoned_at: isoOrNull(row.abandoned_at),
    merged_into_checkout_id: pub('chk', row.merged_into_checkout_id),
    attribution: row.attribution,
    order_id: pub('ord', row.order_id),
    expires_at: iso(row.expires_at),
  };
}
