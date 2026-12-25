// F15 §9 cart & checkout (slices F15.1–F15.4): the checkout representation (§9.1), the Storefront
// operations on lines, email, addresses and customer (§9.2), the Admin read (§9.4) and the events
// (§10.1). Handlers: apps/api/src/checkout.
//
// Naming: the Admin operations own the `checkout.*` names that both surfaces have (`create`,
// `get`, `metadata_update`, `complete`; MCP tools `checkout_get`, …), so their Storefront twins
// are `storefront_checkout.*` (the F07/F14 convention). Storefront-only operations keep the
// §9.2 names (`checkout.lines_add`, …).
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { DeliveryOptionSchema, FreeShippingProgressSchema } from './delivery-options.js';
import { NearMissHintSchema } from './discounts.js';
import { StorefrontLoyaltyRewardSchema } from './loyalty.js';
import { BundleSelectionSchema } from './merchandising-bundle.js';
import { registry } from './registry.js';

export const CHECKOUT_STATUS_VALUES = ['active', 'completing', 'completed', 'expired'] as const;
export const CHECKOUT_ORIGIN_VALUES = [
  'storefront',
  'admin',
  'api',
  'app',
  'express',
  'reorder',
  'recovery_copy',
  'wishlist',
  'merge',
] as const;
export const CHECKOUT_LINE_KIND_VALUES = [
  'standard',
  'gift',
  'gift_wrap',
  'bundle_parent',
  'bundle_component',
  'custom',
] as const;
export const CHECKOUT_PRICE_SOURCE_VALUES = [
  'listing',
  'price_list',
  'override',
  'app_override',
] as const;
export const CHECKOUT_TAX_STATUS_VALUES = [
  'not_calculated',
  'calculated',
  'estimated',
  'error',
] as const;
export const CHECKOUT_PROBLEM_SEVERITIES = ['blocking', 'warning', 'info'] as const;
export const CHECKOUT_DISCOUNT_SCOPES = ['line', 'order', 'shipping'] as const;
export const CHECKOUT_DISCOUNT_SOURCES = [
  'promotion',
  'voucher',
  'bundle_offer',
  'loyalty',
  'manual',
  'price_list',
] as const;
/** Where a shopper may say a line came from (§5.2 `added_from`; the rest are set by the platform). */
export const STOREFRONT_LINE_SOURCES = [
  'storefront',
  'recommendation',
  'wishlist',
  'reorder',
  'upsell',
] as const;

/** BR-F15-02, 01 §15: lines per checkout; §8.3: inputs per call. */
export const MAX_CHECKOUT_LINE_COUNT = 500;
export const MAX_LINES_PER_CALL = 100;
/** Platform ceiling of a line quantity (§5.6 `max_quantity_per_line`). */
export const MAX_LINE_QUANTITY = 100_000;
/** BR-F15-09. */
export const MAX_STOREFRONT_METADATA_KEYS = 20;

const Json = z.record(z.string(), z.unknown());
const Reference = z.string().min(1).max(300);
const Amount = z.string();
const Iso = z.iso.datetime();
/** ≤ 4 KB of JSON (§5.1 `attribution`, §5.2 line `metadata`). */
const SmallJson = Json.refine((value) => JSON.stringify(value).length <= 4096, {
  error: 'At most 4 KB.',
});

const NetGross = z.object({ net: Amount, gross: Amount });

// ---------------------------------------------------------------------------------------------
// Address (01 §5.1 + `is_partial`, BR-F15-15)

export const CheckoutAddressInputSchema = z.object({
  first_name: z.string().max(256).nullish(),
  last_name: z.string().max(256).nullish(),
  company_name: z.string().max(256).nullish(),
  street_address_1: z.string().max(256),
  street_address_2: z.string().max(256).nullish(),
  city: z.string().max(256),
  city_area: z.string().max(128).nullish(),
  postal_code: z.string().max(20).nullish(),
  country: z.string().length(2),
  country_area: z.string().max(128).nullish(),
  phone: z.string().max(32).nullish(),
  vat_id: z.string().max(32).nullish(),
});
export type CheckoutAddressInput = z.infer<typeof CheckoutAddressInputSchema>;

export const CheckoutAddressSchema = z.object({
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  company_name: z.string().nullable(),
  street_address_1: z.string().nullable(),
  street_address_2: z.string().nullable(),
  city: z.string().nullable(),
  city_area: z.string().nullable(),
  postal_code: z.string().nullable(),
  country: z.string(),
  country_area: z.string().nullable(),
  phone: z.string().nullable(),
  vat_id: z.string().nullable(),
  validation_status: z.enum(['unvalidated', 'valid', 'invalid', 'overridden']),
  is_partial: z.boolean(),
});
export type CheckoutAddress = z.infer<typeof CheckoutAddressSchema>;

// ---------------------------------------------------------------------------------------------
// Representation (§9.1)

/** §8.6: `message` is the default text of `message_key`; storefronts render by `code`. */
export const CheckoutProblemSchema = z.object({
  code: z.string(),
  severity: z.enum(CHECKOUT_PROBLEM_SEVERITIES),
  scope: z.enum(['checkout', 'line']),
  line_id: z.string().nullable(),
  variant_id: z.string().nullable(),
  details: Json,
  message: z.string(),
  message_key: z.string(),
  since: Iso,
});
export type CheckoutProblem = z.infer<typeof CheckoutProblemSchema>;

/** An AppliedDiscount as the checkout shows it (01 §6.3, §5.3). */
export const CheckoutDiscountSchema = z.object({
  id: z.string(),
  scope: z.enum(CHECKOUT_DISCOUNT_SCOPES),
  line_id: z.string().nullable(),
  source: z.enum(CHECKOUT_DISCOUNT_SOURCES),
  source_id: z.string().nullable(),
  name: z.string(),
  value_type: z.enum(['fixed', 'percentage', 'fixed_price']),
  value: Amount,
  amount: Amount,
  voucher_code: z.string().nullable(),
  allocations: z.array(z.object({ line_id: z.string(), amount: Amount })),
});
export type CheckoutDiscount = z.infer<typeof CheckoutDiscountSchema>;

export const CheckoutLineSchema = z.object({
  id: z.string(),
  line_kind: z.enum(CHECKOUT_LINE_KIND_VALUES),
  quantity: z.number().int(),
  variant: z
    .object({
      id: z.string(),
      sku: z.string().nullable(),
      name: z.string().nullable(),
      product: z.object({ id: z.string().nullable(), name: z.string().nullable() }),
      /** The picture of the variant or its product, for F09 `media.assets`; null without one. */
      thumbnail_asset_id: z.string().nullable(),
    })
    .nullable(),
  is_gift: z.boolean(),
  /** The promotion rule of a gift line (for `checkout.gift_decline` / `gift_select`); null otherwise. */
  gift_promotion_rule_id: z.string().nullable(),
  bundle_parent_line_id: z.string().nullable(),
  requires_shipping: z.boolean(),
  unit_price: z.object({ net: Amount, gross: Amount, tax: Amount, currency: z.string() }),
  undiscounted_unit_price: NetGross,
  compare_at_unit_price: Amount.nullable(),
  total: z.object({ net: Amount, gross: Amount, tax: Amount, tax_rate: Amount }),
  undiscounted_total: NetGross,
  line_discount: Amount,
  order_discount_allocated: Amount,
  discounts: z.array(z.object({ name: z.string(), amount: Amount, source: z.string() })),
  prior_unit_price: Amount.nullable(),
  metadata: Json,
  problems: z.array(CheckoutProblemSchema),
  added_at: Iso,
});
export type CheckoutLine = z.infer<typeof CheckoutLineSchema>;

export const CheckoutTotalsSchema = z.object({
  subtotal: NetGross,
  subtotal_undiscounted: NetGross,
  line_discount: Amount,
  order_discount: Amount,
  shipping: z.object({ net: Amount, gross: Amount, tax: Amount, tax_rate: Amount }),
  shipping_undiscounted: NetGross,
  shipping_discount: Amount,
  discount_total: Amount,
  tax_total: Amount,
  total: NetGross,
  total_undiscounted: NetGross,
  gift_card_applied: Amount,
  store_credit_applied: Amount,
  amount_due: Amount,
  display_gross_prices: z.boolean(),
  tax_status: z.enum(CHECKOUT_TAX_STATUS_VALUES),
});

/** §5.1.1 an attached promo code; `error_code` says why an `inactive` code does not apply (F13 §8.8.2). */
export const CheckoutPromoCodeSchema = z.object({
  code: z.string(),
  status: z.enum(['applied', 'inactive']),
  error_code: z.string().nullable(),
  discount_amount: Amount,
});

/** §5.5 an attached gift card (tender); `inactive_reason` says why it pays nothing now. */
export const CheckoutGiftCardSchema = z.object({
  last4: z.string(),
  status: z.enum(['applied', 'inactive']),
  inactive_reason: z
    .enum([
      'expired',
      'deactivated',
      'zero_balance',
      'currency_mismatch',
      'channel_not_allowed',
      'cannot_pay_for_gift_card',
      'not_needed',
    ])
    .nullable(),
  applied_amount: Amount,
});
export type CheckoutGiftCard = z.infer<typeof CheckoutGiftCardSchema>;

/** §5.4 the selected delivery; `price` is the undiscounted quote (the taxed price is in `totals.shipping`). */
export const CheckoutDeliverySchema = z.object({
  kind: z.enum(['shipping', 'click_and_collect', 'pickup_point']),
  option_id: z.string(),
  name: z.string(),
  carrier: z.string().nullable(),
  price: Amount,
  estimated_delivery: z.object({ from: z.iso.date(), to: z.iso.date() }).nullable(),
  pickup_point: Json.nullable(),
  is_valid: z.boolean(),
  invalid_reason: z.string().nullable(),
});
export type CheckoutDelivery = z.infer<typeof CheckoutDeliverySchema>;

export const CheckoutSchema = z.object({
  id: z.string(),
  status: z.enum(CHECKOUT_STATUS_VALUES),
  channel: z.object({ id: z.string(), slug: z.string() }),
  currency: z.string(),
  email: z.string().nullable(),
  customer: z.object({ id: z.string() }).nullable(),
  locale: z.string().nullable(),
  lines: z.array(CheckoutLineSchema),
  shipping_address: CheckoutAddressSchema.nullable(),
  billing_address: CheckoutAddressSchema.nullable(),
  billing_same_as_shipping: z.boolean(),
  requires_shipping: z.boolean(),
  delivery: CheckoutDeliverySchema.nullable(),
  promo_codes: z.array(CheckoutPromoCodeSchema),
  gift_cards: z.array(CheckoutGiftCardSchema),
  store_credit: z.object({
    requested: z.boolean(),
    requested_amount: Amount.nullable(),
    applied: Amount,
  }),
  discounts: z.array(CheckoutDiscountSchema),
  totals: CheckoutTotalsSchema,
  payment: z.object({
    authorize_status: z.enum(['none', 'partial', 'full']),
    charge_status: z.enum(['none', 'partial', 'full', 'overcharged']),
    authorized: Amount,
    charged: Amount,
  }),
  customer_note: z.string().nullable(),
  purchase_order_number: z.string().nullable(),
  gift_message: z.string().nullable(),
  terms_accepted_at: Iso.nullable(),
  terms_version: z.string().nullable(),
  problems: z.array(CheckoutProblemSchema),
  can_complete: z.boolean(),
  prices_stale: z.boolean(),
  prices_expire_at: Iso.nullable(),
  metadata: Json,
  created_at: Iso,
  updated_at: Iso,
  last_activity_at: Iso,
  version: z.number().int(),
});
export type Checkout = z.infer<typeof CheckoutSchema>;

/** §9.1 "Admin representation adds". */
export const AdminCheckoutSchema = CheckoutSchema.extend({
  lines: z.array(
    CheckoutLineSchema.extend({
      price_source: z.enum(CHECKOUT_PRICE_SOURCE_VALUES),
      price_list_id: z.string().nullable(),
      price_override: Amount.nullable(),
      base_unit_price: Amount,
      catalogue_unit_price: Amount,
    }),
  ),
  private_metadata: Json,
  origin: z.enum(CHECKOUT_ORIGIN_VALUES),
  price_hash: z.string().nullable(),
  prices_calculated_at: Iso.nullable(),
  pricing_version: z.number().int(),
  tax_error: Json.nullable(),
  abandoned_at: Iso.nullable(),
  merged_into_checkout_id: z.string().nullable(),
  attribution: Json,
  order_id: z.string().nullable(),
  expires_at: Iso,
});
export type AdminCheckout = z.infer<typeof AdminCheckoutSchema>;

// ---------------------------------------------------------------------------------------------
// Inputs

const Metadata = Json.refine((value) => JSON.stringify(value).length <= 4096, {
  error: 'At most 4 KB.',
});

export const CheckoutLineAddSchema = z.object({
  variant_id: Reference,
  quantity: z.number().int().min(1).max(MAX_LINE_QUANTITY),
  metadata: Metadata.optional(),
  force_new_line: z.boolean().optional(),
  added_from: z.enum(STOREFRONT_LINE_SOURCES).optional(),
  recommendation_placement_id: Reference.optional(),
  /** BR-F15-06: the choices of a bundle variant (F11 §8.10.1); only for a bundle. */
  bundle_choices: z.array(BundleSelectionSchema).min(1).max(50).optional(),
});

const Id = { id: Reference };
const Version = { expected_version: ExpectedVersionSchema.optional() };

const STOREFRONT = {
  surface: 'storefront' as const,
  permissions: [] as string[],
  mcp: { exclude: true },
};

// ---------------------------------------------------------------------------------------------
// Storefront operations (§9.2)

export const storefrontCheckoutCreate = registry.define({
  ...STOREFRONT,
  name: 'storefront_checkout.create',
  kind: 'create',
  http: { method: 'POST', path: '/checkout' },
  title: 'Create a checkout',
  summary:
    'Starts a cart in a channel, optionally with lines, email, addresses and metadata. With an X-Customer-Token the checkout is attached to the shopper (their previous cart is merged per the channel settings). Errors: CHANNEL_INACTIVE, VARIANT_NOT_AVAILABLE, QUANTITY_INVALID, MAX_LINES_REACHED, INVALID_EMAIL, ADDRESS_INVALID.',
  input: z.object({
    channel: Reference.optional(),
    lines: z.array(CheckoutLineAddSchema).max(MAX_LINES_PER_CALL).optional(),
    email: z.string().max(254).optional(),
    locale: z.string().max(35).optional(),
    customer_note: z.string().max(2000).optional(),
    shipping_address: CheckoutAddressInputSchema.optional(),
    billing_address: CheckoutAddressInputSchema.optional(),
    billing_same_as_shipping: z.boolean().optional(),
    metadata: Json.optional(),
    attribution: SmallJson.optional(),
    visitor_id: z.uuid().optional(),
  }),
  output: CheckoutSchema,
});

export const storefrontCheckoutGet = registry.define({
  ...STOREFRONT,
  name: 'storefront_checkout.get',
  kind: 'get',
  http: { method: 'GET', path: '/checkout/{id}' },
  title: 'Get a checkout',
  summary:
    'The checkout with lines, totals and problems. Prices older than the channel TTL are recalculated first. A checkout of a customer needs that customer’s token, else NOT_FOUND.',
  input: z.object({ ...Id, locale: z.string().max(35).optional() }),
  output: CheckoutSchema,
});

export const checkoutTouch = registry.define({
  ...STOREFRONT,
  name: 'checkout.touch',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/touch' },
  title: 'Keep a checkout alive',
  summary:
    'Records shopper activity (cart or checkout page view, at most once a minute) so the cart does not expire or count as abandoned.',
  input: z.object(Id),
  output: z.object({ last_activity_at: Iso, reservation_expires_at: Iso.nullable() }),
});

export const checkoutLinesAdd = registry.define({
  ...STOREFRONT,
  name: 'checkout.lines_add',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/lines' },
  title: 'Add lines to a checkout',
  summary:
    'Adds up to 100 lines; a line equal to an existing one (same variant and metadata) adds to its quantity unless `force_new_line`. A bundle variant becomes a parent line with its component lines; `bundle_choices` picks the options of its choice groups (the same bundle with other choices is another line). All or nothing. Errors: VARIANT_NOT_AVAILABLE, QUANTITY_INVALID (details.max_quantity), MAX_LINES_REACHED, BUNDLE_COMPONENT_UNAVAILABLE, BUNDLE_CHOICES_REQUIRED, BUNDLE_CHOICES_INVALID.',
  input: z.object({
    ...Id,
    ...Version,
    lines: z.array(CheckoutLineAddSchema).min(1).max(MAX_LINES_PER_CALL),
  }),
  output: CheckoutSchema.extend({
    line_results: z.array(
      z.object({ input_index: z.number().int(), line_id: z.string(), quantity_added: z.number() }),
    ),
  }),
  supportsExpectedVersion: true,
});

export const checkoutLinesUpdate = registry.define({
  ...STOREFRONT,
  name: 'checkout.lines_update',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/lines/update' },
  title: 'Change lines of a checkout',
  summary:
    'Sets the quantity (0 removes the line), the metadata or the variant (of the same product) of lines. Gift and bundle component lines are LINE_NOT_EDITABLE.',
  input: z.object({
    ...Id,
    ...Version,
    lines: z
      .array(
        z.object({
          line_id: Reference,
          quantity: z.number().int().min(0).max(MAX_LINE_QUANTITY).optional(),
          metadata: Metadata.optional(),
          variant_id: Reference.optional(),
        }),
      )
      .min(1)
      .max(MAX_LINES_PER_CALL),
  }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const checkoutLinesDelete = registry.define({
  ...STOREFRONT,
  name: 'checkout.lines_delete',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/lines/delete' },
  title: 'Remove lines from a checkout',
  summary:
    'Removes lines by id. Removing a gift line declines its promotion rule (`checkout.gift_restore` takes it back); the gift of a voucher goes with its code. Errors: LINE_NOT_FOUND, LINE_NOT_EDITABLE.',
  input: z.object({
    ...Id,
    ...Version,
    line_ids: z.array(Reference).min(1).max(MAX_LINES_PER_CALL),
  }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const checkoutAcknowledgePriceChanges = registry.define({
  ...STOREFRONT,
  name: 'checkout.acknowledge_price_changes',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/acknowledge-price-changes' },
  title: 'Acknowledge price changes in a checkout',
  summary:
    'The shopper has seen the new prices: the `PRICE_CHANGED` problems of the given lines (all lines when `line_ids` is omitted) are cleared and their current unit price becomes the price they last saw (`prior_unit_price`). An order promotion or code is not a price change (BR-F15-26). Errors: LINE_NOT_FOUND.',
  input: z.object({
    ...Id,
    ...Version,
    line_ids: z.array(Reference).min(1).max(MAX_LINES_PER_CALL).optional(),
  }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const checkoutDiscountHints = registry.define({
  ...STOREFRONT,
  name: 'checkout.discount_hints',
  kind: 'get',
  http: { method: 'GET', path: '/checkout/{id}/discount-hints' },
  title: 'Get the discount hints of a checkout',
  summary:
    'The near-miss hints of the cart (F13 §8.13): offers and attached codes the cart is close to, such as "Add 30,00 KM more to get 20 KM off", ordered and capped by the discount settings, in the cart locale. Read-only; computed from the stored cart (lines at their base prices, codes, customer, delivery).',
  input: z.object({ ...Id, locale: z.string().max(35).optional() }),
  output: z.object({ hints: z.array(NearMissHintSchema) }),
});

export const checkoutEmailUpdate = registry.define({
  ...STOREFRONT,
  name: 'checkout.email_update',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/email' },
  title: 'Set the email of a checkout',
  summary:
    'Sets the contact email (normalized). The first email emits `checkout.email_captured`. With `accepts_marketing: true` (the shopper ticked the box) email consent is recorded with `marketing_consent_text` as proof; false or absent changes nothing. Errors: INVALID_EMAIL, CHECKOUT_OWNED_BY_CUSTOMER.',
  input: z.object({
    ...Id,
    ...Version,
    email: z.string().max(254),
    accepts_marketing: z.boolean().optional(),
    /** The words next to the ticked box, kept as the proof of consent (03 C-28). */
    marketing_consent_text: z.string().min(1).max(2000).optional(),
  }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const checkoutDetailsUpdate = registry.define({
  ...STOREFRONT,
  name: 'checkout.details_update',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/details' },
  title: 'Set the note, purchase order number and gift message of a checkout',
  summary:
    'Sets the order note, the purchase order number (when the channel asks for one) and the gift message (when the channel offers it); null clears a field. `accept_terms: true` records acceptance of the channel’s current terms version (also possible on completion). Errors: PO_NUMBER_INVALID (field shown as hidden by the channel or longer than 64 characters), GIFT_MESSAGE_DISABLED, TOO_LONG.',
  input: z.object({
    ...Id,
    ...Version,
    customer_note: z.string().max(2000).nullable().optional(),
    purchase_order_number: z.string().max(200).nullable().optional(),
    gift_message: z.string().max(5000).nullable().optional(),
    accept_terms: z.literal(true).optional(),
  }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const storefrontCheckoutMetadataUpdate = registry.define({
  ...STOREFRONT,
  name: 'storefront_checkout.metadata_update',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/metadata' },
  title: 'Change the public metadata of a checkout or line',
  summary:
    'Merges the patch into the public metadata of the checkout, or of one line with `line_id`; a null value removes the key. At most 20 keys, none starting with `_` or `app.` (METADATA_LIMIT).',
  input: z.object({ ...Id, ...Version, metadata: Json, line_id: Reference.optional() }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

const ADDRESS_VALIDATION = ['strict', 'lenient'] as const;

export const checkoutShippingAddressUpdate = registry.define({
  ...STOREFRONT,
  name: 'checkout.shipping_address_update',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/shipping-address' },
  title: 'Set the shipping address of a checkout',
  summary:
    'Validates the address for its country (strict: field errors reject it; lenient, when the channel allows it: stored with a warning) and sets it. A country the channel does not serve is accepted and reported as the problem COUNTRY_NOT_SERVED. With `billing_same_as_shipping` the billing address follows. Errors: ADDRESS_INVALID (field errors).',
  input: z.object({
    ...Id,
    ...Version,
    address: CheckoutAddressInputSchema,
    save_to_account: z.boolean().optional(),
    validation: z.enum(ADDRESS_VALIDATION).optional(),
    billing_same_as_shipping: z.boolean().optional(),
  }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const checkoutBillingAddressUpdate = registry.define({
  ...STOREFRONT,
  name: 'checkout.billing_address_update',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/billing-address' },
  title: 'Set the billing address of a checkout',
  summary:
    'Validates and sets the billing address; it no longer follows the shipping address. Errors: ADDRESS_INVALID (field errors).',
  input: z.object({
    ...Id,
    ...Version,
    address: CheckoutAddressInputSchema,
    save_to_account: z.boolean().optional(),
    validation: z.enum(ADDRESS_VALIDATION).optional(),
  }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const checkoutAddressFromAccount = registry.define({
  ...STOREFRONT,
  name: 'checkout.address_from_account',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/address-from-account' },
  title: 'Use an address of my account',
  summary:
    'Copies an address of the signed-in shopper’s address book into the checkout as its shipping or billing address. Needs the X-Customer-Token of the checkout’s customer. Errors: NOT_FOUND (address_id), ADDRESS_INVALID.',
  input: z.object({
    ...Id,
    ...Version,
    address_id: Reference,
    type: z.enum(['shipping', 'billing']),
  }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const CheckoutMergeResultSchema = z.object({
  merged_checkout_id: z.string().nullable(),
  lines_merged: z.number().int(),
  lines_skipped: z.number().int(),
});

export const checkoutCustomerAttach = registry.define({
  ...STOREFRONT,
  name: 'checkout.customer_attach',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/customer' },
  title: 'Attach the signed-in shopper to a checkout',
  summary:
    'Attaches the shopper of the X-Customer-Token (on sign-in). Takes the account email and default addresses per the channel settings and merges the shopper’s previous cart in this channel (strategy `merge`; it then expires). Errors: CUSTOMER_TOKEN_INVALID, CHECKOUT_OWNED_BY_OTHER_CUSTOMER, ACCOUNT_DISABLED.',
  input: z.object({ ...Id, ...Version }),
  output: CheckoutSchema.extend({ merge_result: CheckoutMergeResultSchema }),
  supportsExpectedVersion: true,
});

export const checkoutCustomerDetach = registry.define({
  ...STOREFRONT,
  name: 'checkout.customer_detach',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/customer/detach' },
  title: 'Detach the shopper from a checkout',
  summary:
    'On sign-out: the checkout becomes a guest checkout again. The email is kept; store credit is removed and outstanding recovery links stop working. Needs the X-Customer-Token of the checkout’s customer.',
  input: z.object({ ...Id, ...Version }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

// ---------------------------------------------------------------------------------------------
// Codes and store credit (§9.2, §8.7, slice F15.5)

export const checkoutPromoCodeAdd = registry.define({
  ...STOREFRONT,
  name: 'checkout.promo_code_add',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/promo-codes' },
  title: 'Add a promo code to a checkout',
  summary:
    'Validates the code with the cart (F13 `discount.validate_code`): a code that applies is attached `applied`; a valid code waiting for a cart condition (minimum spend, delivery, eligible items) is attached `inactive` with its `error_code`. A static failure rejects the request with the F13 code (VOUCHER_NOT_FOUND, VOUCHER_EXPIRED, VOUCHER_USAGE_LIMIT_REACHED, VOUCHER_MAX_CODES_REACHED, VOUCHER_REQUIRES_LOGIN, …); VOUCHER_RATE_LIMITED after too many attempts.',
  input: z.object({ ...Id, ...Version, code: z.string().min(1).max(100) }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const checkoutPromoCodeRemove = registry.define({
  ...STOREFRONT,
  name: 'checkout.promo_code_remove',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/promo-codes/remove' },
  title: 'Remove a promo code from a checkout',
  summary:
    'Detaches an attached code and releases what it held. Errors: NOT_FOUND (the code is not attached).',
  input: z.object({ ...Id, ...Version, code: z.string().min(1).max(100) }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const checkoutGiftCardAdd = registry.define({
  ...STOREFRONT,
  name: 'checkout.gift_card_add',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/gift-cards' },
  title: 'Add a gift card to a checkout',
  summary:
    'Attaches a gift card (code and, when the card has one, its PIN) as a tender: gift cards pay in the order they were added, before store credit, and lower `amount_due`; the balance is debited when the order is placed. Errors: GIFT_CARD_INVALID (the same answer for every code that cannot be used), GIFT_CARD_RATE_LIMITED, MAX_GIFT_CARDS_REACHED.',
  input: z.object({
    ...Id,
    ...Version,
    code: z.string().min(1).max(100),
    pin: z.string().min(1).max(20).optional(),
  }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const checkoutGiftCardRemove = registry.define({
  ...STOREFRONT,
  name: 'checkout.gift_card_remove',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/gift-cards/remove' },
  title: 'Remove a gift card from a checkout',
  summary:
    'Detaches an attached gift card by its last four characters. Errors: NOT_FOUND (no attached card ends with `last4`).',
  input: z.object({ ...Id, ...Version, last4: z.string().length(4) }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const checkoutStoreCreditSet = registry.define({
  ...STOREFRONT,
  name: 'checkout.store_credit_set',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/store-credit' },
  title: 'Use store credit on a checkout',
  summary:
    'Turns paying with the signed-in shopper’s store credit on or off, optionally up to `amount` (default: as much as possible, never more than the total). Store credit is applied after gift cards and lowers `amount_due`; it is debited when the order is placed. Errors: UNAUTHENTICATED (no X-Customer-Token), STORE_CREDIT_UNAVAILABLE (store credit off in the channel or the environment).',
  input: z.object({
    ...Id,
    ...Version,
    use: z.boolean(),
    amount: z
      .string()
      .regex(/^\d{1,15}(\.\d{1,4})?$/)
      .optional(),
  }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

// F20 §9 points at checkout (F20.9): defined by F20, served by the checkout.

export const CheckoutLoyaltyQuoteSchema = z
  .object({
    eligible: z.boolean(),
    reason: z
      .enum([
        'not_signed_in',
        'not_member',
        'program_inactive',
        'channel_disabled',
        'member_suspended',
        'points_debt',
        'below_minimum_order',
        'not_enough_points',
      ])
      .nullable(),
    min_points: z.number().int(),
    max_points: z.number().int(),
    step: z.number().int(),
    point_value: z.string(),
    currency: z.string().length(3),
    spendable_points: z.number().int(),
    applied_points: z.number().int(),
    discount_amount: z.string(),
    /**
     * The points this checkout would bring if it were paid now, also for a shopper who is not
     * signed in or not a member (then those of a member without a tier); null when the program
     * does not earn here.
     */
    earn_points: z.number().int().nullable(),
    /** BR-F20-32: the rewards that can be used on a checkout, with the ones on it now. */
    rewards: z.array(
      StorefrontLoyaltyRewardSchema.extend({
        applied: z.boolean(),
        selected_variant_id: z.string().nullable(),
        eligible: z.boolean(),
        ineligible_reason: z
          .enum([
            'tier',
            'limit',
            'stock',
            'not_in_checkout',
            'program',
            'member',
            'below_minimum_order',
            'one_per_type',
            'not_enough_points',
          ])
          .nullable(),
        points_missing: z.number().int(),
      }),
    ),
  })
  .meta({ id: 'CheckoutLoyaltyQuote' });
export type CheckoutLoyaltyQuote = z.infer<typeof CheckoutLoyaltyQuoteSchema>;

export const checkoutLoyaltyQuote = registry.define({
  ...STOREFRONT,
  name: 'checkout.loyalty_quote',
  kind: 'get',
  http: { method: 'GET', path: '/checkout/{id}/loyalty' },
  title: 'Points a shopper can use on a checkout',
  summary:
    'For the signed-in shopper: whether loyalty points can pay part of this checkout, the slider bounds (`min_points`, `max_points`, `step`: a multiple of the step, at most the spendable points and the program’s maximum share of the order after other discounts), the value of a point, the points applied now and the rewards that can be used on it. Not signed in: `eligible: false` with `not_signed_in`.',
  input: z.object({ ...Id }),
  output: CheckoutLoyaltyQuoteSchema,
});

export const checkoutLoyaltyPointsApply = registry.define({
  ...STOREFRONT,
  name: 'checkout.loyalty_points_apply',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/loyalty/points' },
  title: 'Pay part of a checkout with points',
  summary:
    'Holds `points` of the signed-in shopper for this checkout (replacing a hold already there) and applies them as an order discount (`source: loyalty`), after all other discounts; the points are spent when the order is placed and come back when the checkout expires or the hold is removed. Errors: UNAUTHENTICATED, LOYALTY_NOT_MEMBER, LOYALTY_INSUFFICIENT_POINTS, LOYALTY_REDEMPTION_LIMIT (below the minimum, not a multiple of the step, or over the maximum share of the order).',
  input: z.object({ ...Id, ...Version, points: z.number().int().min(1).max(100_000_000) }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const checkoutLoyaltyPointsRemove = registry.define({
  ...STOREFRONT,
  name: 'checkout.loyalty_points_remove',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/loyalty/points/remove' },
  title: 'Stop paying with points',
  summary:
    'Removes the points discount and releases the held points. Removing when none are applied is a no-op. Errors: UNAUTHENTICATED.',
  input: z.object({ ...Id, ...Version }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const checkoutLoyaltyRewardApply = registry.define({
  ...STOREFRONT,
  name: 'checkout.loyalty_reward_apply',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/loyalty/rewards' },
  title: 'Use a loyalty reward on a checkout',
  summary:
    'Holds the points of a reward (`redeem_in` checkout or both) for this checkout and applies it: an amount or percentage off, free delivery, or a free product (`selected_variant_id` when the reward has more than one). One reward of a type per checkout, together with points. The points are spent when the order is placed. Using the same reward again only changes the chosen product. Errors: UNAUTHENTICATED, LOYALTY_NOT_MEMBER, LOYALTY_INSUFFICIENT_POINTS, LOYALTY_REWARD_UNAVAILABLE (`details.reason`), LOYALTY_REDEMPTION_LIMIT.',
  input: z.object({
    ...Id,
    ...Version,
    reward_id: z.string().min(1).max(64),
    selected_variant_id: z.string().min(1).max(64).nullable().optional(),
  }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const checkoutLoyaltyRewardRemove = registry.define({
  ...STOREFRONT,
  name: 'checkout.loyalty_reward_remove',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/loyalty/rewards/remove' },
  title: 'Take a loyalty reward off a checkout',
  summary:
    'Removes the reward and releases its points. Removing one that is not applied is a no-op. Errors: UNAUTHENTICATED.',
  input: z.object({ ...Id, ...Version, reward_id: z.string().min(1).max(64) }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

const GiftRule = { promotion_rule_id: z.string().min(1).max(64) };

export const checkoutGiftDecline = registry.define({
  ...STOREFRONT,
  name: 'checkout.gift_decline',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/gifts/decline' },
  title: 'Decline a free gift',
  summary:
    'Removes the gift line of a promotion rule and keeps that gift out of the checkout until `checkout.gift_restore` (BR-F15-05). Declining a rule that gives no gift is a no-op. Errors: NOT_FOUND (unknown `promotion_rule_id`).',
  input: z.object({ ...Id, ...Version, ...GiftRule }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const checkoutGiftRestore = registry.define({
  ...STOREFRONT,
  name: 'checkout.gift_restore',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/gifts/restore' },
  title: 'Restore a declined gift',
  summary:
    'Takes back a decline: the gift of the promotion rule returns when the cart still qualifies. Restoring a rule that was not declined is a no-op. Errors: NOT_FOUND (unknown `promotion_rule_id`).',
  input: z.object({ ...Id, ...Version, ...GiftRule }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const checkoutGiftSelect = registry.define({
  ...STOREFRONT,
  name: 'checkout.gift_select',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/gifts/select' },
  title: 'Choose a free gift',
  summary:
    'Chooses the variant of a `customer_choice` gift rule (and takes back a decline of that rule). GIFT_NOT_SELECTABLE when the rule gives no gift in this cart or the variant is not one of its gifts.',
  input: z.object({ ...Id, ...Version, ...GiftRule, variant_id: z.string().min(1).max(64) }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const checkoutGiftOptions = registry.define({
  ...STOREFRONT,
  name: 'checkout.gift_options',
  kind: 'get',
  http: { method: 'GET', path: '/checkout/{id}/gift-options' },
  title: 'Get the gift options of a checkout',
  summary:
    'What the shopper can decide about gifts: for each `customer_choice` gift rule the cart meets, the gifts available now and the selected one (`checkout.gift_select` changes it), and whether the channel offers a gift message (`checkout.details_update` `gift_message`) with its maximum length. A declined gift is not listed.',
  input: z.object({ ...Id }),
  output: z.object({
    gifts: z.array(
      z.object({
        promotion_rule_id: z.string(),
        selected_variant_id: z.string(),
        options: z.array(
          z.object({
            variant_id: z.string(),
            product_name: z.string(),
            variant_name: z.string().nullable(),
          }),
        ),
      }),
    ),
    message: z.object({ enabled: z.boolean(), max_length: z.number().int() }),
  }),
});

export const checkoutDeliveryOptions = registry.define({
  ...STOREFRONT,
  name: 'checkout.delivery_options',
  kind: 'get',
  http: { method: 'GET', path: '/checkout/{id}/delivery-options' },
  title: 'List delivery options of a checkout',
  summary:
    'The delivery options available for the checkout now (F17 resolver, unavailable options left out): click & collect points of the channel, then the methods of the zones covering the shipping address with price, promised delivery range and free-shipping state, plus the nearest free-shipping threshold. Without a shipping address only collection points are listed (`needs_address`). `is_selected` marks the current choice.',
  input: z.object({ ...Id, locale: z.string().max(35).optional() }),
  output: z.object({
    requires_shipping: z.boolean(),
    needs_address: z.boolean(),
    currency: z.string(),
    options: z.array(DeliveryOptionSchema.extend({ is_selected: z.boolean() })),
    free_shipping: FreeShippingProgressSchema.nullable(),
  }),
});

export const checkoutSetDelivery = registry.define({
  ...STOREFRONT,
  name: 'checkout.set_delivery',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/delivery' },
  title: 'Choose a delivery option',
  summary:
    'Selects a delivery option from `checkout.delivery_options` (`shm_…` method, `wh_…` collection point for click & collect, `app:…` app method); a pickup-point method needs `pickup_point_id`, a method that requires a phone `phone`. The option is re-quoted and its price, carrier and estimate stored; the checkout is recalculated. Errors: SHIPPING_NOT_REQUIRED, OPTION_NO_LONGER_AVAILABLE, PICKUP_POINT_REQUIRED, PICKUP_POINT_INCOMPATIBLE, PHONE_REQUIRED.',
  input: z.object({
    ...Id,
    ...Version,
    option_id: Reference,
    pickup_point_id: Reference.optional(),
    phone: z.string().min(1).max(40).optional(),
  }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const checkoutDeliveryClear = registry.define({
  ...STOREFRONT,
  name: 'checkout.delivery_clear',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/delivery/clear' },
  title: 'Clear the delivery option',
  summary: 'Removes the selected delivery option; the checkout is recalculated without shipping.',
  input: z.object({ ...Id, ...Version }),
  output: CheckoutSchema,
  supportsExpectedVersion: true,
});

export const CheckoutOrderSchema = z.object({
  id: z.string(),
  number: z.string(),
  token: z.string(),
  status: z.string(),
});

export const storefrontCheckoutComplete = registry.define({
  ...STOREFRONT,
  name: 'storefront_checkout.complete',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/complete' },
  title: 'Place the order',
  summary:
    'Completes the checkout: recalculates it, checks the expected total, the blocking problems and the payments against the channel’s completion requirement, then creates the order, redeems discounts and store credit and moves the payments to the order. Completing a completed checkout returns its order with `already_completed: true`. Errors: CHECKOUT_PRICE_CHANGED {old, new}, CHECKOUT_HAS_PROBLEMS {problems}, CHECKOUT_NOT_FULLY_PAID {amount_due, authorized, charged, pending}, PAYMENT_PENDING, CHECKOUT_EXPIRED.',
  input: z.object({
    ...Id,
    expected_total_gross: z
      .string()
      .regex(/^\d{1,15}(\.\d{1,4})?$/)
      .optional(),
    accept_terms: z.boolean().optional(),
    metadata: Metadata.optional(),
  }),
  output: z.object({
    order: CheckoutOrderSchema,
    checkout: CheckoutSchema,
    already_completed: z.boolean(),
  }),
});

export const checkoutRecover = registry.define({
  ...STOREFRONT,
  name: 'checkout.recover',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/recover' },
  title: 'Restore a cart from a recovery link',
  summary:
    'Opens the checkout of a cart recovery link (`rcv1.` token). A guest checkout, or one of the signed-in shopper, is returned as it is. A checkout of another customer is either refused until sign-in (`requires_sign_in` with a masked `email_hint`) or copied into a new guest cart with the same lines (`requires_sign_in_for_full_restore`), per the channel setting; an expired checkout is copied. `voucher_code` (the `voucher` parameter of the link) is applied to the returned cart: `applied`, `rejected` with its error code (never blocks the cart), or `pending` when the cart needs an email or a signed-in customer first, and then applied as soon as one is set. Errors: INVALID_TOKEN, TOKEN_EXPIRED, ALREADY_COMPLETED.',
  input: z.object({
    token: z.string().min(1).max(2048),
    voucher_code: z.string().trim().min(1).max(64).optional(),
  }),
  output: z.object({
    checkout: CheckoutSchema.nullable(),
    requires_sign_in: z.boolean(),
    requires_sign_in_for_full_restore: z.boolean(),
    email_hint: z.string().nullable(),
    voucher: z
      .object({
        code: z.string(),
        status: z.enum(['applied', 'pending', 'rejected']),
        error_code: z.string().nullable(),
      })
      .nullable(),
  }),
});

// ---------------------------------------------------------------------------------------------
// Admin operations (§9.4; the rest arrive with F15.13)

export const checkoutGet = registry.define({
  name: 'checkout.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a checkout',
  summary:
    'A checkout with lines, totals, discounts, problems and the admin fields (origin, price hash, private metadata). Does not recalculate prices.',
  input: z.object(Id),
  output: AdminCheckoutSchema,
  permissions: ['checkouts:read'],
});

export const checkoutComplete = registry.define({
  name: 'checkout.complete',
  surface: 'admin',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/complete' },
  title: 'Complete a checkout for the shopper',
  summary:
    'Staff complete a checkout the shopper left (phone orders, a payment taken outside the storefront): the same recalculation and checks as the storefront completion, recorded as `completed_by: staff`. `payment_requirement_override: none` completes without a sufficient payment and needs `orders:write` as well; the order then waits for its payment. Errors as the storefront completion, and PERMISSION_DENIED for the override without `orders:write`.',
  input: z.object({
    ...Id,
    expected_total_gross: z
      .string()
      .regex(/^\d{1,15}(\.\d{1,4})?$/)
      .optional(),
    payment_requirement_override: z.enum(['none']).optional(),
    accept_terms: z.boolean().optional(),
    metadata: Metadata.optional(),
  }),
  output: z.object({
    order: CheckoutOrderSchema,
    checkout: AdminCheckoutSchema,
    already_completed: z.boolean(),
  }),
  permissions: ['checkouts:write'],
});

export const CheckoutSummarySchema = z.object({
  id: z.string(),
  status: z.enum(CHECKOUT_STATUS_VALUES),
  origin: z.enum(CHECKOUT_ORIGIN_VALUES),
  channel_id: z.string(),
  currency: z.string(),
  email: z.string().nullable(),
  customer_id: z.string().nullable(),
  line_count: z.number().int(),
  quantity_total: z.number().int(),
  total_gross: Amount,
  authorize_status: z.string(),
  charge_status: z.string(),
  has_blocking_problems: z.boolean(),
  abandoned_at: Iso.nullable(),
  recovery_sent_count: z.number().int(),
  recovered_at: Iso.nullable(),
  order_id: z.string().nullable(),
  last_activity_at: Iso,
  created_at: Iso,
});
export type CheckoutSummary = z.infer<typeof CheckoutSummarySchema>;

const queryList = <T extends z.ZodType>(items: T, max: number) =>
  z.preprocess(
    (value) => (typeof value === 'string' ? value.split(',') : value),
    z.array(items).max(max),
  );

export const checkoutList = registry.define({
  name: 'checkout.list',
  surface: 'admin',
  kind: 'list',
  title: 'List checkouts',
  summary:
    'Checkouts, most recently active first by default. `search` matches the email, the `chk_…` id and the name on the shipping or billing address. Filter (predicate) by status, origin, channel_id, customer_id, email, currency, charge_status, authorize_status, has_blocking_problems, total_gross, line_count, recovery_sent_count, last_activity_at, created_at, abandoned_at and recovered_at (`is_null` for “never recovered”); `status` and `channel_ids` are separate arguments too. Channel-restricted callers see only their channels. Sort by last_activity_at, created_at, total_gross, abandoned_at or line_count.',
  input: listInput({
    status: queryList(z.enum(CHECKOUT_STATUS_VALUES), CHECKOUT_STATUS_VALUES.length).optional(),
    channel_ids: queryList(Reference, 50).optional(),
  }),
  output: listOutput(CheckoutSummarySchema),
  permissions: ['checkouts:read'],
  channelScoped: true,
});

export const checkoutRecalculate = registry.define({
  name: 'checkout.recalculate',
  surface: 'admin',
  kind: 'action',
  title: 'Recalculate a checkout',
  summary:
    'Runs the pricing pipeline for an active checkout now (prices, discounts, taxes, shipping, problems). Without `force` the stored prices stay when nothing that affects them changed; `force: true` always recalculates. Emits `checkout.updated` when the result changed. CHECKOUT_NOT_ACTIVE for completed or expired checkouts.',
  input: z.object({ ...Id, force: z.boolean().optional() }),
  output: AdminCheckoutSchema,
  permissions: ['checkouts:write'],
});

export const checkoutMetadataUpdate = registry.define({
  name: 'checkout.metadata_update',
  surface: 'admin',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/metadata' },
  title: 'Change the metadata of a checkout or line',
  summary:
    'Merges the patches into the public and private metadata of the checkout, or into the public metadata of one line with `line_id` (`private_metadata` is then INVALID); a null value removes the key. Staff may use any key. Works on checkouts in every status and does not recalculate prices. Emits `checkout.metadata_updated`.',
  input: z.object({
    ...Id,
    metadata: Metadata.optional(),
    private_metadata: Metadata.optional(),
    line_id: Reference.optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: AdminCheckoutSchema,
  permissions: ['checkouts:write'],
  supportsExpectedVersion: true,
});

export const checkoutStats = registry.define({
  name: 'checkout.stats',
  surface: 'admin',
  kind: 'read_action',
  http: { method: 'GET', path: '/checkout/stats' },
  title: 'Checkout statistics of a channel',
  summary:
    'For one channel and period (default: the last 30 days), in the channel currency: checkouts active now and their value; checkouts abandoned in the period; abandoned checkouts recovered into an order in the period; `recovery_rate` = recovered ÷ abandoned and `conversion_rate` = checkouts created in the period that became orders ÷ checkouts created in the period (null when there is nothing to divide by).',
  input: z.object({
    channel_id: Reference,
    from: Iso.optional(),
    to: Iso.optional(),
  }),
  output: z.object({
    channel_id: z.string(),
    currency: z.string(),
    from: Iso,
    to: Iso,
    active_count: z.number().int(),
    active_value: Amount,
    abandoned_count: z.number().int(),
    abandoned_value: Amount,
    recovered_count: z.number().int(),
    recovered_value: Amount,
    recovery_rate: z.number().nullable(),
    conversion_rate: z.number().nullable(),
  }),
  permissions: ['checkouts:read'],
  channelScoped: true,
});

export const checkoutRecoveryLink = registry.define({
  name: 'checkout.recovery_link',
  surface: 'admin',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/recovery-link' },
  title: 'Create a recovery link for a checkout',
  summary:
    'A fresh recovery link (source `staff_link`) to send a shopper in a support chat; it restores the checkout through `checkout.recover` until `expires_at` (the channel’s `recovery_token_ttl_days`). `url` is null when the channel has no `cart_recovery` link template; `token` then goes to the storefront’s own recovery page. Only for active checkouts (CHECKOUT_NOT_ACTIVE).',
  input: z.object(Id),
  output: z.object({ url: z.string().nullable(), token: z.string(), expires_at: Iso }),
  permissions: ['checkouts:recover'],
});

export const checkoutRecoveryLinksRevoke = registry.define({
  name: 'checkout.recovery_links_revoke',
  surface: 'admin',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/{id}/recovery-links/revoke' },
  title: 'Revoke the recovery links of a checkout',
  summary:
    'Every recovery link sent for this checkout so far stops working (INVALID_TOKEN); links created afterwards work again.',
  input: z.object(Id),
  output: AdminCheckoutSchema,
  permissions: ['checkouts:recover'],
});

export const checkoutExpire = registry.define({
  name: 'checkout.expire',
  surface: 'admin',
  kind: 'action',
  http: { method: 'POST', path: '/checkout/expire' },
  title: 'Expire checkouts',
  summary:
    'Expires up to 100 active checkouts now: stock reservations and discount reservations are released and `checkout.expired` is emitted with reason `admin`. Checkouts that are not active, unknown or outside the key’s channels are skipped and listed.',
  input: z.object({
    ids: z.array(Reference).min(1).max(100),
    reason: z.string().trim().min(1).max(500),
  }),
  output: z.object({
    expired: z.number().int(),
    skipped: z.array(z.object({ id: z.string(), reason: z.enum(['not_found', 'not_active']) })),
  }),
  permissions: ['checkouts:delete'],
});

// ---------------------------------------------------------------------------------------------
// Channel checkout settings (§5.6, §9.4)

const Money = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/);
const FieldMode = z.enum(['hidden', 'optional', 'required']);

const CheckoutSettingsWritable = {
  allow_guest_checkout: z.boolean(),
  block_disabled_customer_emails: z.boolean(),
  cart_merge_strategy: z.enum(['merge', 'keep_both']),
  prefill_addresses_from_account: z.boolean(),
  use_account_email: z.boolean(),
  require_phone: FieldMode,
  company_field: FieldMode,
  vat_id_field: z.enum(['hidden', 'optional', 'required_for_company']),
  require_billing_address: z.enum(['always', 'when_payment_requires', 'never']),
  address_validation_mode: z.enum(['strict', 'lenient', 'external']),
  customer_note_enabled: z.boolean(),
  gift_message_enabled: z.boolean(),
  gift_message_max_length: z.number().int().min(50).max(1000),
  po_number_mode: z.enum(['hidden', 'optional', 'required', 'required_for_groups']),
  terms_mode: z.enum(['none', 'implicit', 'checkbox_required']),
  terms_url: z
    .url({ protocol: /^https$/ })
    .max(2048)
    .nullable(),
  terms_version: z.string().min(1).max(64).nullable(),
  max_lines: z.number().int().min(1).max(500),
  max_quantity_per_line: z.number().int().min(1).max(100_000).nullable(),
  max_promo_codes: z.number().int().min(0).max(5),
  max_gift_cards: z.number().int().min(0).max(10),
  allow_store_credit: z.boolean(),
  minimum_order_amount: Money.nullable(),
  minimum_order_basis: z.enum(['subtotal_before_discounts', 'subtotal_after_discounts']),
  maximum_order_amount: Money.nullable(),
  price_ttl_minutes: z.number().int().min(5).max(1440),
  price_change_policy: z.enum(['silent', 'warn', 'require_acknowledgement']),
  price_change_threshold_percent: z.string().regex(/^\d{1,3}(\.\d{1,4})?$/),
  expire_empty_after_hours: z.number().int().min(1).max(720),
  expire_anonymous_after_days: z.number().int().min(1).max(365),
  expire_with_email_after_days: z.number().int().min(1).max(365),
  expire_customer_after_days: z.number().int().min(1).max(730),
  purge_expired_after_days: z.number().int().min(1).max(365),
  purge_completed_after_days: z.number().int().min(1).max(365),
  abandonment_enabled: z.boolean(),
  abandonment_threshold_minutes: z.number().int().min(15).max(10_080),
  abandonment_min_value_amount: Money,
  abandonment_reemit_cooldown_hours: z.number().int().min(1).max(720),
  abandonment_max_episodes: z.number().int().min(1).max(10),
  recovery_token_ttl_days: z.number().int().min(1).max(90),
  recovery_restores_customer_checkout: z.enum(['copy_lines', 'require_sign_in']),
  completion_payment_requirement: z.enum(['full_authorization', 'full_charge', 'none']),
  auto_complete_enabled: z.boolean(),
  auto_complete_delay_minutes: z.number().int().min(0).max(1440),
  auto_complete_cutoff_at: Iso.nullable(),
  captcha_mode: z.enum(['off', 'risk_based', 'on_complete', 'always']),
  captcha_risk_failed_payments: z.number().int().min(1).max(20),
  captcha_risk_promo_attempts: z.number().int().min(1).max(50),
};
export const CHANNEL_CHECKOUT_SETTINGS_FIELDS = Object.keys(
  CheckoutSettingsWritable,
) as (keyof typeof CheckoutSettingsWritable)[];

export const ChannelCheckoutSettingsSchema = z.object({
  channel_id: z.string(),
  ...CheckoutSettingsWritable,
  version: z.number().int(),
  updated_at: Iso,
});
export type ChannelCheckoutSettings = z.infer<typeof ChannelCheckoutSettingsSchema>;

export const channelCheckoutSettingsGet = registry.define({
  name: 'channel_checkout_settings.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get the checkout settings of a channel',
  summary:
    'Access, fields, limits, pricing, lifecycle, abandonment and recovery, completion and abuse settings of one channel’s checkout (§5.6).',
  input: z.object({ channel_id: Reference }),
  output: ChannelCheckoutSettingsSchema,
  permissions: ['checkouts:read'],
  http: { method: 'GET', path: '/channel-checkout-settings/{channel_id}' },
});

export const channelCheckoutSettingsUpdate = registry.define({
  name: 'channel_checkout_settings.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update the checkout settings of a channel',
  summary:
    'Changes any of the checkout settings; omitted fields stay. The maximum order amount must exceed the minimum; `checkbox_required` terms need a `terms_version` (bump it to ask shoppers again). Changes apply to each checkout at its next recalculation. `expected_version` guards against concurrent edits. Gift wrap and the purchase order customer groups are not configurable yet.',
  input: z.object({
    channel_id: Reference,
    expected_version: ExpectedVersionSchema.optional(),
    ...Object.fromEntries(
      Object.entries(CheckoutSettingsWritable).map(([key, schema]) => [key, schema.optional()]),
    ),
  } as {
    channel_id: typeof Reference;
    expected_version: z.ZodOptional<typeof ExpectedVersionSchema>;
  } & {
    [K in keyof typeof CheckoutSettingsWritable]: z.ZodOptional<
      (typeof CheckoutSettingsWritable)[K]
    >;
  }),
  output: ChannelCheckoutSettingsSchema,
  permissions: ['checkouts:configure'],
  http: { method: 'PATCH', path: '/channel-checkout-settings/{channel_id}' },
  supportsExpectedVersion: true,
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

const EVENT = {
  emitterModule: 'F15',
  requiredPermission: 'checkouts:read',
  containsPii: true,
  channelScoped: true,
};

const sampleProblem: CheckoutProblem = {
  code: 'EMAIL_REQUIRED',
  severity: 'blocking',
  scope: 'checkout',
  line_id: null,
  variant_id: null,
  details: {},
  message: 'Enter an email address to continue.',
  message_key: 'checkout.problem.EMAIL_REQUIRED',
  since: '2026-12-02T10:00:00.000Z',
};

const zero = { net: '0.00', gross: '0.00' };

const sampleCheckout: AdminCheckout = {
  id: 'chk_0F1x7nA2b3C4d5E6f7G8h9',
  status: 'active',
  channel: { id: 'chn_0F1x7nA2b3C4d5E6f7G8h9', slug: 'pl' },
  currency: 'PLN',
  email: null,
  customer: null,
  locale: 'pl-PL',
  lines: [
    {
      id: 'chl_0F1x7nA2b3C4d5E6f7G8h9',
      line_kind: 'standard',
      quantity: 2,
      variant: {
        id: 'var_0F1x7nA2b3C4d5E6f7G8h9',
        sku: 'TEE-NV-M',
        name: 'Navy / M',
        product: { id: 'prd_0F1x7nA2b3C4d5E6f7G8h9', name: 'Classic Tee' },
        thumbnail_asset_id: null,
      },
      is_gift: false,
      gift_promotion_rule_id: null,
      bundle_parent_line_id: null,
      requires_shipping: true,
      unit_price: { net: '80.49', gross: '99.00', tax: '18.51', currency: 'PLN' },
      undiscounted_unit_price: { net: '80.49', gross: '99.00' },
      compare_at_unit_price: null,
      total: { net: '160.98', gross: '198.00', tax: '37.02', tax_rate: '23.0000' },
      undiscounted_total: { net: '160.98', gross: '198.00' },
      line_discount: '0.00',
      order_discount_allocated: '0.00',
      discounts: [],
      prior_unit_price: '99.00',
      metadata: {},
      problems: [],
      added_at: '2026-12-02T10:00:00.000Z',
      price_source: 'listing',
      price_list_id: null,
      price_override: null,
      base_unit_price: '99.00',
      catalogue_unit_price: '99.00',
    },
  ],
  shipping_address: null,
  billing_address: null,
  billing_same_as_shipping: false,
  requires_shipping: true,
  delivery: null,
  promo_codes: [],
  gift_cards: [],
  store_credit: { requested: false, requested_amount: null, applied: '0.00' },
  discounts: [],
  totals: {
    subtotal: { net: '160.98', gross: '198.00' },
    subtotal_undiscounted: { net: '160.98', gross: '198.00' },
    line_discount: '0.00',
    order_discount: '0.00',
    shipping: { net: '0.00', gross: '0.00', tax: '0.00', tax_rate: '0.0000' },
    shipping_undiscounted: zero,
    shipping_discount: '0.00',
    discount_total: '0.00',
    tax_total: '37.02',
    total: { net: '160.98', gross: '198.00' },
    total_undiscounted: { net: '160.98', gross: '198.00' },
    gift_card_applied: '0.00',
    store_credit_applied: '0.00',
    amount_due: '198.00',
    display_gross_prices: true,
    tax_status: 'estimated',
  },
  payment: { authorize_status: 'none', charge_status: 'none', authorized: '0.00', charged: '0.00' },
  customer_note: null,
  purchase_order_number: null,
  gift_message: null,
  terms_accepted_at: null,
  terms_version: null,
  problems: [sampleProblem],
  can_complete: false,
  prices_stale: false,
  prices_expire_at: '2026-12-02T11:00:00.000Z',
  metadata: {},
  created_at: '2026-12-02T10:00:00.000Z',
  updated_at: '2026-12-02T10:00:00.000Z',
  last_activity_at: '2026-12-02T10:00:00.000Z',
  version: 1,
  private_metadata: {},
  origin: 'storefront',
  price_hash: null,
  prices_calculated_at: '2026-12-02T10:00:00.000Z',
  pricing_version: 1,
  tax_error: null,
  abandoned_at: null,
  merged_into_checkout_id: null,
  attribution: {},
  order_id: null,
  expires_at: '2027-01-01T10:00:00.000Z',
};

const CheckoutEventData = z.object({ checkout: AdminCheckoutSchema, channel_id: z.string() });

export const checkoutCreatedEvent = eventRegistry.define({
  type: 'checkout.created',
  ...EVENT,
  subjectType: 'checkout',
  description: 'A checkout was created (any origin: storefront, admin, merge, recovery copy).',
  data: CheckoutEventData,
  sample: { checkout: sampleCheckout, channel_id: sampleCheckout.channel.id },
});

export const checkoutUpdatedEvent = eventRegistry.define({
  type: 'checkout.updated',
  ...EVENT,
  subjectType: 'checkout',
  description:
    'Lines, email, addresses or customer of a checkout changed, or a recalculation changed its prices. `changes` lists the top-level scalar fields; `lines_changed` the added, removed and re-quantified lines.',
  data: CheckoutEventData.extend({
    lines_changed: z.object({
      added: z.array(z.string()),
      removed: z.array(z.string()),
      quantity_changed: z.array(z.string()),
    }),
  }),
  sample: {
    checkout: sampleCheckout,
    channel_id: sampleCheckout.channel.id,
    lines_changed: { added: [], removed: [], quantity_changed: [] },
  },
});

export const checkoutEmailCapturedEvent = eventRegistry.define({
  type: 'checkout.email_captured',
  ...EVENT,
  subjectType: 'checkout',
  description: 'The first valid email was set on a checkout (once per checkout).',
  data: z.object({
    checkout_id: z.string(),
    email: z.string(),
    customer_id: z.string().nullable(),
    channel_id: z.string(),
    line_count: z.number().int(),
    total_gross: Amount,
    currency: z.string(),
  }),
  sample: {
    checkout_id: sampleCheckout.id,
    email: 'anna@example.com',
    customer_id: null,
    channel_id: sampleCheckout.channel.id,
    line_count: 1,
    total_gross: '198.00',
    currency: 'PLN',
  },
});

export const checkoutCustomerAttachedEvent = eventRegistry.define({
  type: 'checkout.customer_attached',
  ...EVENT,
  subjectType: 'checkout',
  description:
    'A customer was attached to a checkout (sign-in or explicit attach); `merged_checkout_id` is their previous cart when it was merged in.',
  data: z.object({
    checkout_id: z.string(),
    customer_id: z.string(),
    channel_id: z.string(),
    merged_checkout_id: z.string().nullable(),
    lines_merged: z.number().int(),
    lines_skipped: z.number().int(),
  }),
  sample: {
    checkout_id: sampleCheckout.id,
    customer_id: 'cus_0F1x7nA2b3C4d5E6f7G8h9',
    channel_id: sampleCheckout.channel.id,
    merged_checkout_id: null,
    lines_merged: 0,
    lines_skipped: 0,
  },
});

export const checkoutExpiredEvent = eventRegistry.define({
  type: 'checkout.expired',
  ...EVENT,
  subjectType: 'checkout',
  description:
    'A checkout expired: inactivity, merged into another checkout of the same customer, or by staff.',
  data: z.object({
    checkout_id: z.string(),
    channel_id: z.string(),
    reason: z.enum(['inactivity', 'merged', 'admin']),
    merged_into: z.string().nullable(),
  }),
  sample: {
    checkout_id: sampleCheckout.id,
    channel_id: sampleCheckout.channel.id,
    reason: 'merged',
    merged_into: 'chk_0F1x7nA2b3C4d5E6f7G8h8',
  },
});

const AbandonedLineSchema = z.object({
  line_id: z.string(),
  variant_id: z.string().nullable(),
  product_name: z.string().nullable(),
  variant_name: z.string().nullable(),
  sku: z.string().nullable(),
  quantity: z.number().int(),
  unit_price: z.string(),
  total: z.string(),
});

export const checkoutAbandonedEvent = eventRegistry.define({
  type: 'checkout.abandoned',
  ...EVENT,
  subjectType: 'checkout',
  description:
    'A checkout with an email or customer was left inactive past the channel threshold (one event per abandonment episode). Carries the lines and a recovery link for F19 flows; `recovery_url` is null when the channel has no `cart_recovery` URL template.',
  data: z.object({
    checkout_id: z.string(),
    channel_id: z.string(),
    customer_id: z.string().nullable(),
    email: z.string().nullable(),
    locale: z.string().nullable(),
    currency: z.string(),
    lines: z.array(AbandonedLineSchema),
    subtotal: z.string(),
    total_gross: z.string(),
    recovery_url: z.string().nullable(),
    episode: z.number().int(),
    inactive_minutes: z.number().int(),
  }),
  sample: {
    checkout_id: sampleCheckout.id,
    channel_id: sampleCheckout.channel.id,
    customer_id: null,
    email: 'anna@example.com',
    locale: 'bs',
    currency: 'BAM',
    lines: [
      {
        line_id: 'chl_0F1x7nA2b3C4d5E6f7G8h9',
        variant_id: 'var_0F1x7nA2b3C4d5E6f7G8h9',
        product_name: 'Tee',
        variant_name: 'M',
        sku: 'TEE-M',
        quantity: 2,
        unit_price: '49.00',
        total: '98.00',
      },
    ],
    subtotal: '98.00',
    total_gross: '105.00',
    recovery_url: 'https://shop.example.ba/cart/recover?token=rcv1.x.y',
    episode: 1,
    inactive_minutes: 61,
  },
});

export const checkoutReactivatedEvent = eventRegistry.define({
  type: 'checkout.reactivated',
  ...EVENT,
  subjectType: 'checkout',
  description: 'An abandoned checkout saw activity again (F19 stops its recovery flow).',
  data: z.object({
    checkout_id: z.string(),
    abandoned_at: z.string(),
    reactivated_at: z.string(),
  }),
  sample: {
    checkout_id: sampleCheckout.id,
    abandoned_at: '2026-12-02T10:00:00.000Z',
    reactivated_at: '2026-12-02T12:30:00.000Z',
  },
});

export const checkoutRecoveredEvent = eventRegistry.define({
  type: 'checkout.recovered',
  ...EVENT,
  subjectType: 'checkout',
  description:
    'A cart recovery link was used for the first time (`copy_checkout_id`: the new cart when the lines were copied).',
  data: z.object({
    checkout_id: z.string(),
    source: z.string(),
    copy_checkout_id: z.string().nullable(),
  }),
  sample: { checkout_id: sampleCheckout.id, source: 'email', copy_checkout_id: null },
});

export const channelCheckoutSettingsUpdatedEvent = eventRegistry.define({
  type: 'channel_checkout_settings.updated',
  emitterModule: 'F15',
  requiredPermission: 'checkouts:read',
  subjectType: 'channel',
  description: 'The checkout settings of a channel changed (`changes` lists the fields).',
  data: z.object({ channel_id: z.string(), version: z.number().int() }),
  sample: { channel_id: sampleCheckout.channel.id, version: 2 },
});

export const checkoutFullyAuthorizedEvent = eventRegistry.define({
  type: 'checkout.fully_authorized',
  ...EVENT,
  subjectType: 'checkout',
  description:
    'The authorizations of a checkout now cover its amount due (F16 recompute; once per crossing).',
  data: z.object({ checkout_id: z.string(), amount_due: z.string(), authorized: z.string() }),
  sample: { checkout_id: sampleCheckout.id, amount_due: '198.00', authorized: '198.00' },
});

export const checkoutFullyPaidEvent = eventRegistry.define({
  type: 'checkout.fully_paid',
  ...EVENT,
  subjectType: 'checkout',
  description:
    'The charges of a checkout now cover its amount due (F16 recompute; once per crossing).',
  data: z.object({ checkout_id: z.string(), amount_due: z.string(), charged: z.string() }),
  sample: { checkout_id: sampleCheckout.id, amount_due: '198.00', charged: '198.00' },
});

export const checkoutCompletionFailedEvent = eventRegistry.define({
  type: 'checkout.completion_failed',
  ...EVENT,
  subjectType: 'checkout',
  description:
    'An automatic completion of a paid checkout failed (`code`: the completion error); staff should look at it, F16 releases the funds after the channel’s grace period.',
  data: z.object({
    checkout_id: z.string(),
    channel_id: z.string(),
    auto: z.boolean(),
    code: z.string(),
    amount_due: z.string(),
  }),
  sample: {
    checkout_id: sampleCheckout.id,
    channel_id: sampleCheckout.channel.id,
    auto: true,
    code: 'CHECKOUT_HAS_PROBLEMS',
    amount_due: '198.00',
  },
});

export const checkoutCompletedEvent = eventRegistry.define({
  type: 'checkout.completed',
  ...EVENT,
  subjectType: 'checkout',
  description:
    'A checkout became an order (`completed_by`: the shopper, staff, or the auto-complete job after a payment). `recovered` is true when the checkout was restored from a recovery link, or is a copy of one (`recovered_from_checkout_id`, so revenue is attributed to the original journey); `recovery_source` is the link’s source.',
  data: z.object({
    checkout_id: z.string(),
    order_id: z.string(),
    channel_id: z.string(),
    customer_id: z.string().nullable(),
    email: z.string().nullable(),
    total_gross: z.string(),
    currency: z.string(),
    completed_by: z.enum(['shopper', 'staff', 'auto']),
    recovered: z.boolean(),
    recovery_source: z.string().nullable(),
    recovered_from_checkout_id: z.string().nullable(),
  }),
  sample: {
    checkout_id: sampleCheckout.id,
    order_id: 'ord_0F1x7nA2b3C4d5E6f7G8h9',
    channel_id: sampleCheckout.channel.id,
    customer_id: null,
    email: 'anna@example.com',
    total_gross: '198.00',
    currency: 'PLN',
    completed_by: 'shopper',
    recovered: false,
    recovery_source: null,
    recovered_from_checkout_id: null,
  },
});

export const checkoutMetadataUpdatedEvent = eventRegistry.define({
  type: 'checkout.metadata_updated',
  ...EVENT,
  subjectType: 'checkout',
  description: 'Only the metadata of a checkout or of one of its lines changed.',
  data: z.object({
    checkout_id: z.string(),
    channel_id: z.string(),
    line_id: z.string().nullable(),
    metadata: Json,
  }),
  sample: {
    checkout_id: sampleCheckout.id,
    channel_id: sampleCheckout.channel.id,
    line_id: null,
    metadata: { gift: 'yes' },
  },
});
