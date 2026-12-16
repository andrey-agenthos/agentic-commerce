// F12 §9.7 (slice F12.9): the shopper's price on the Storefront API. Handlers:
// apps/api/src/price-lists/storefront.handlers.ts. Never exposes other price lists, priorities,
// entries, cost, margins or price list names (only `storefront_label`).
import { z } from 'zod';
import { registry } from './registry.js';

const STOREFRONT = { permissions: [] as const, mcp: { exclude: true } };
const ChannelInput = z.string().min(1).max(100).optional();
const Country = z.string().regex(/^[A-Z]{2}$/);

/** One amount in both tax bases and the one the channel displays (F12 §8.10). */
export const StorefrontPriceAmountSchema = z.object({
  gross: z.string(),
  net: z.string(),
  display: z.string(),
  currency: z.string(),
});
export type StorefrontPriceAmount = z.infer<typeof StorefrontPriceAmountSchema>;

export const StorefrontVariantPriceSchema = z.object({
  variant_id: z.string(),
  /** What one unit costs the shopper at `quantity`: the price list (step 1) and catalogue promotions (step 2). */
  price: StorefrontPriceAmountSchema,
  /** The step-1 base: the shopper's list price, else the channel price. */
  base_price: StorefrontPriceAmountSchema,
  /** The struck-through price; only when above `price`. */
  compare_at: StorefrontPriceAmountSchema.nullable(),
  /** EU Omnibus: the lowest price of the previous 30 days while a reduction is shown. */
  prior_price: StorefrontPriceAmountSchema.nullable(),
  /** `list` when a price list priced the unit, `channel` for the channel price. */
  source: z.enum(['list', 'channel']),
  /** The list's `storefront_label` ("Wholesale price"). */
  label: z.string().nullable(),
  /** A catalogue promotion is in force on `price`. */
  promotion_name: z.string().nullable(),
  /** The list has quantity tiers for the variant (`storefront_price.tiers`). */
  tiers_available: z.boolean(),
  /** The next cheaper tier ("buy N to pay less"). */
  next_tier: z
    .object({ min_quantity: z.number().int(), unit_price: StorefrontPriceAmountSchema })
    .nullable(),
  tax_rate: z.string(),
  is_estimate: z.boolean(),
});
export type StorefrontVariantPrice = z.infer<typeof StorefrontVariantPriceSchema>;

export const storefrontPriceForVariants = registry.define({
  name: 'storefront_price.for_variants',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Prices for variants',
  summary:
    "The shopper's unit price of up to 100 variants in a channel at `quantity` (default 1): price lists for the signed-in customer (X-Customer-Token) or lists open to everyone, then catalogue promotions as the list allows. Gross, net and the displayed amount follow the channel's tax settings for `country` (default: the channel's country) and are estimates. Variants not shown in the channel are left out.",
  input: z.object({
    channel: ChannelInput,
    variant_ids: z.array(z.string().min(1).max(300)).min(1).max(100),
    quantity: z.number().int().min(1).max(1_000_000).optional(),
    country: Country.optional(),
  }),
  output: z.object({ items: z.array(StorefrontVariantPriceSchema) }),
  http: { method: 'POST', path: '/price/for-variants' },
  channelScoped: true,
  ...STOREFRONT,
});

export const StorefrontPriceTierSchema = z.object({
  min_quantity: z.number().int(),
  unit_price: StorefrontPriceAmountSchema,
  /** Saving against the channel price, in percent with two decimals. */
  savings_percent: z.string(),
});

export const storefrontPriceTiers = registry.define({
  name: 'storefront_price.tiers',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Quantity price tiers',
  summary:
    'The quantity tiers of the shopper\'s price list for a variant ("10+: 8.50"), merged across lists of equal top priority. Empty for guests unless a list is open to everyone in the channel, and for variants priced by the channel only.',
  input: z.object({
    variant_id: z.string().min(1).max(300),
    channel: ChannelInput,
    country: Country.optional(),
  }),
  output: z.object({ items: z.array(StorefrontPriceTierSchema) }),
  http: { method: 'GET', path: '/price/tiers/{variant_id}' },
  channelScoped: true,
  ...STOREFRONT,
});
