import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import type { StockAvailability } from '../../products/ports.js';
import type { CatalogueFactsSource } from '../facts.js';
import type { PredicateNode } from '../predicate.js';
import { identityOf } from '../identity.js';
import { loadSettings } from '../settings.js';
import { promotionUsage, voucherUsage } from '../usage.js';
import { canonicalJson, sha256 } from './engine.js';
import { CANDIDATE_STATUSES, loadPromotions } from './loader.js';
import type {
  DiscountConfig,
  EngineContext,
  GiftCandidate,
  PromotionConfig,
  VoucherConfig,
  VoucherLookup,
} from './types.js';

// §8.1.4 the configuration one evaluation reads: the rule cache of the channel, the catalogue
// facts of the cart's variants, the attached codes and the gift candidates. `version` changes
// whenever anything the engine reads from the discount tables changes, so a cached result keyed by
// (`input_hash`, `config_version`) never goes stale.

/** Gift variants as the engine sees them (F07 listing, F10 availability). */
export interface GiftCatalog {
  candidates(
    variantIds: readonly string[],
    channelId: string,
  ): Promise<Record<string, GiftCandidate>>;
}

/** Reads the listing (F07, read-only) and asks F10 for the units available to sell. */
export class DbGiftCatalog implements GiftCatalog {
  readonly availability: StockAvailability;

  constructor(availability: StockAvailability) {
    this.availability = availability;
  }

  async candidates(
    variantIds: readonly string[],
    channelId: string,
  ): Promise<Record<string, GiftCandidate>> {
    if (variantIds.length === 0) return {};
    const rows = await db.execute<{
      variant_id: string;
      product_id: string;
      price: string | null;
      purchasable: boolean;
    }>(sql`
      select v.id as variant_id, v.product_id, l.price_amount::text as price,
        (p.status = 'active' and pl.is_visible_cached and l.is_available_for_purchase
          and (pl.available_for_purchase_at is null or pl.available_for_purchase_at <= now())) as purchasable
      from product_variant v
      join product p on p.id = v.product_id and p.deleted_at is null
      join variant_channel_listing l on l.variant_id = v.id and l.channel_id = ${channelId}::uuid
      join product_channel_listing pl on pl.product_id = p.id and pl.channel_id = ${channelId}::uuid
      where v.id in (${sql.join(
        variantIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}) and v.deleted_at is null`);
    const quantities = await this.availability.quantities(
      rows.rows.map((row) => row.variant_id),
      channelId,
      undefined,
    );
    const out: Record<string, GiftCandidate> = {};
    for (const row of rows.rows) {
      out[row.variant_id] = {
        variant_id: row.variant_id,
        product_id: row.product_id,
        price: row.price,
        purchasable: row.purchasable,
        available: quantities.get(row.variant_id) ?? null,
      };
    }
    return out;
  }
}

const text = (value: string | number | null | undefined): string | null =>
  value === null || value === undefined ? null : String(value);

const ENTITY_FIELDS: Record<string, string> = {
  product: 'product',
  variant: 'variant',
  category: 'category',
  collection: 'collection',
  brand: 'brand',
  product_type: 'product_type',
  tag: 'tag',
};

/** The applicability rows of a voucher folded into one catalogue predicate (null: every item). */
export function applicabilityPredicate(
  rows: readonly {
    mode: 'include' | 'exclude';
    entity_type: string;
    entity_id: string;
    include_descendants: boolean;
  }[],
  stored: PredicateNode | null,
): PredicateNode | null {
  const leaf = (row: (typeof rows)[number]): PredicateNode => ({
    field: ENTITY_FIELDS[row.entity_type] ?? row.entity_type,
    op: row.entity_type === 'category' && row.include_descendants ? 'in_tree' : 'in',
    value: [row.entity_id],
  });
  const include = rows.filter((row) => row.mode === 'include').map(leaf);
  const exclude = rows.filter((row) => row.mode === 'exclude').map(leaf);
  const parts: PredicateNode[] = [];
  if (stored) parts.push(stored);
  if (include.length > 0) parts.push({ or: include });
  if (exclude.length > 0) parts.push({ not: { or: exclude } });
  if (parts.length === 0) return null;
  return parts.length === 1 ? (parts[0] as PredicateNode) : { and: parts };
}

/**
 * The codes as attached: the voucher each resolves to in the channel, or why it does not resolve.
 * Full code validation (usage limits, customer limits, assignment) comes with F13.10.
 */
export async function lookupVouchers(
  codes: readonly string[],
  channelId: string,
  now: Date,
  customer: { id: string | null; email: string | null } | null = null,
): Promise<VoucherLookup[]> {
  const identity = identityOf(customer);
  const out: VoucherLookup[] = [];
  for (const code of codes) {
    const [found] = await db
      .select({ code: schema.voucherCode, voucher: schema.voucher })
      .from(schema.voucherCode)
      .innerJoin(schema.voucher, eq(schema.voucher.id, schema.voucherCode.voucher_id))
      .where(sql`${schema.voucherCode.code} = ${code}`)
      .limit(1);
    if (!found) {
      out.push({ code, voucher: null, error: 'VOUCHER_NOT_FOUND' });
      continue;
    }
    const { voucher: v, code: c } = found;
    const started = (at: Date | null) => at === null || at.getTime() <= now.getTime();
    const notEnded = (at: Date | null) => at === null || now.getTime() < at.getTime();
    const live =
      (v.status === 'active' || (v.status === 'scheduled' && v.starts_at !== null)) &&
      started(v.starts_at) &&
      notEnded(v.ends_at);
    if (!live || !c.is_active || !started(c.starts_at) || !notEnded(c.expires_at)) {
      out.push({ code: c.code, voucher: null, error: 'VOUCHER_NOT_ACTIVE' });
      continue;
    }
    // AC-F13-28: a personal code is usable only by its customer (id or normalized email).
    if (c.assigned_customer_id !== null || c.assigned_email !== null) {
      const mine =
        identity !== null &&
        ((c.assigned_customer_id !== null && c.assigned_customer_id === identity.customerId) ||
          (c.assigned_email !== null &&
            identity.email !== null &&
            c.assigned_email.toLowerCase() === identity.email));
      if (!mine) {
        out.push({
          code: c.code,
          voucher: null,
          error:
            identity === null ? 'VOUCHER_REQUIRES_LOGIN' : 'VOUCHER_ASSIGNED_TO_OTHER_CUSTOMER',
        });
        continue;
      }
    }
    const [listing] = await db
      .select()
      .from(schema.voucherChannelListing)
      .where(
        and(
          eq(schema.voucherChannelListing.voucher_id, v.id),
          eq(schema.voucherChannelListing.channel_id, channelId),
        ),
      )
      .limit(1);
    if (!listing) {
      out.push({ code: c.code, voucher: null, error: 'VOUCHER_NOT_IN_CHANNEL' });
      continue;
    }
    const applicability = await db
      .select()
      .from(schema.voucherApplicability)
      .where(eq(schema.voucherApplicability.voucher_id, v.id))
      .orderBy(schema.voucherApplicability.id);
    const config: VoucherConfig = {
      id: v.id,
      code_id: c.id,
      code: c.code,
      name: v.name,
      type: v.type,
      version: v.version,
      updated_at: new Date(v.updated_at),
      priority: v.priority,
      reward_value_type: v.reward_value_type ?? null,
      reward_value: text(listing.reward_value) ?? text(v.reward_value),
      max_discount_amount: text(listing.max_discount_amount),
      min_spent_amount: text(listing.min_spent_amount),
      min_quantity: v.min_quantity,
      item_application: v.item_application,
      max_discounted_units: v.max_discounted_units,
      applicability: applicabilityPredicate(applicability, v.applicability_predicate ?? null),
      combines_with_catalogue: v.combines_with_catalogue,
      combines_with_line: v.combines_with_line,
      combines_with_order_promotions: v.combines_with_order_promotions,
      combines_with_other_vouchers: v.combines_with_other_vouchers,
      combines_with_shipping: v.combines_with_shipping,
      exclude_discounted_items: v.exclude_discounted_items,
      exclude_price_list_items: v.exclude_price_list_items,
      shipping_country_codes: v.shipping_country_codes,
      shipping_method_ids: v.shipping_method_ids,
      gift_variant_ids: v.gift_variant_ids,
      gift_quantity: v.gift_quantity,
      promotion_id: v.promotion_id,
      budget_amounts: v.budget_amounts,
      budget_overflow: v.budget_overflow,
      discount_totals: v.discount_totals,
    };
    out.push({ code: c.code, voucher: config, error: null });
  }
  return out;
}

/** §8.1.4 `config_version`: a hash of everything read from the discount tables. */
export function configVersion(
  promotions: readonly PromotionConfig[],
  vouchers: readonly VoucherLookup[],
  settings: DiscountConfig['settings'],
  usage: DiscountConfig['usage'] = {},
): string {
  const stamp = {
    promotions: promotions.map((p) => [p.id, p.version, p.updated_at.toISOString(), p.status]),
    vouchers: vouchers.map((lookup) =>
      lookup.voucher
        ? [lookup.code, lookup.voucher.id, lookup.voucher.version, lookup.voucher.updated_at]
        : [lookup.code, lookup.error],
    ),
    settings,
    usage,
  };
  return `dcv_${sha256(canonicalJson(stamp)).slice(0, 32)}`;
}

const limited = (p: PromotionConfig) =>
  p.max_redemptions !== null ||
  p.max_redemptions_per_customer !== null ||
  Object.keys(p.budget_amounts).length > 0;

/** Live usage of the limited promotions and the attached vouchers (BR-F13-18, §8.6.6). */
async function loadUsage(
  ctx: EngineContext,
  promotions: readonly PromotionConfig[],
  vouchers: readonly VoucherLookup[],
): Promise<DiscountConfig['usage']> {
  const identity = identityOf(ctx.customer);
  const out: DiscountConfig['usage'] = {};
  const promotionIds = promotions.filter(limited).map((p) => p.id);
  for (const [id, usage] of await promotionUsage(promotionIds, ctx.now, ctx.checkout_id, identity))
    out[`p:${id}`] = usage;
  const voucherIds = [
    ...new Set(
      vouchers.flatMap((lookup) =>
        lookup.voucher && Object.keys(lookup.voucher.budget_amounts).length > 0
          ? [lookup.voucher.id]
          : [],
      ),
    ),
  ];
  for (const [id, usage] of await voucherUsage(voucherIds, ctx.now, ctx.checkout_id, identity))
    out[`v:${id}`] = usage;
  return out;
}

export type ConfigSources = {
  facts: CatalogueFactsSource;
  gifts: GiftCatalog;
};

/** Everything one evaluation of `ctx` reads, loaded in the environment in scope. */
export async function loadDiscountConfig(
  environmentId: string,
  ctx: EngineContext,
  sources: ConfigSources,
): Promise<DiscountConfig> {
  const promotions = await loadPromotions(
    and(
      inArray(schema.promotion.status, [...CANDIDATE_STATUSES]),
      eq(schema.promotion.environment_id, environmentId),
    ),
    { channelId: ctx.channel.id },
  );
  const vouchers = await lookupVouchers(ctx.voucher_codes, ctx.channel.id, ctx.now, ctx.customer);
  const settingsRow = await loadSettings(environmentId);
  const settings = {
    gift_cards_discountable: settingsRow.gift_cards_discountable,
    exclusive_scenario_limit: settingsRow.exclusive_scenario_limit,
  };
  const usage = await loadUsage(ctx, promotions, vouchers);
  const variantIds = [...new Set(ctx.lines.map((line) => line.variant_id))];
  const facts = await sources.facts.forVariants(variantIds);
  const giftIds = new Set<string>();
  for (const p of promotions) {
    for (const rule of p.rules) {
      for (const id of rule.gift_variant_ids) giftIds.add(id);
      for (const tier of rule.channels[ctx.channel.id]?.tiers ?? []) {
        for (const id of tier.gift_variant_ids ?? []) giftIds.add(id);
      }
    }
  }
  for (const lookup of vouchers)
    for (const id of lookup.voucher?.gift_variant_ids ?? []) giftIds.add(id);
  const gifts = await sources.gifts.candidates([...giftIds].sort(), ctx.channel.id);
  return {
    environment_id: environmentId,
    channel_id: ctx.channel.id,
    currency: ctx.channel.currency,
    decimals: ctx.channel.decimals,
    version: configVersion(promotions, vouchers, settings, usage),
    settings,
    usage,
    promotions,
    vouchers,
    gifts,
    facts: Object.fromEntries([...facts].sort(([a], [b]) => a.localeCompare(b))),
  };
}
