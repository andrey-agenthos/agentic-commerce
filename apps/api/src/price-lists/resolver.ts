// F12 §8.6 price resolution: loads what `engine.ts` needs (channel, listings, effective lists and
// their assignments, entries) and caches the effective lists per (environment, channel) for 60 s
// (§8.6.2, §14), invalidated on every price list write of this process.
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type PriceResolution,
} from '@commerce/contracts';
import { db, schema, sql, type SQL } from '@commerce/db';
import { findRateRow, type RateRow } from '../taxes/engine/engine.js';
import { formatDecimal, netToGross, parseDecimal } from '../taxes/engine/money.js';
import {
  effectiveState,
  entryPrice,
  matchAssignment,
  needsScopeFacts,
  resolvePrice,
  type AssignmentRow,
  type Candidate,
  type EntryRow,
  type ListRow,
  type ListingInput,
  type ResolveOutcome,
  type VariantEntries,
  type VariantInput,
} from './engine.js';
import type { CatalogListing, PriceListDependencies, ScopeFacts } from './ports.js';

export type PriceChannel = {
  id: string;
  currency: string;
  decimals: number;
  default_country: string;
  entered_gross: boolean;
};

type CachedLists = { loadedAt: number; lists: { list: ListRow; assignments: AssignmentRow[] }[] };

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, CachedLists>();

/** Drops the cached lists of an environment (after a price list write commits). */
export function invalidatePriceCache(environmentId: string): void {
  for (const key of cache.keys()) if (key.startsWith(`${environmentId}:`)) cache.delete(key);
}

const uuids = (ids: readonly string[]): SQL =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

export function toListRow(row: typeof schema.priceList.$inferSelect): ListRow {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    storefront_label: row.storefront_label,
    is_consumer_facing: row.is_consumer_facing,
    channel_id: row.channel_id,
    currency: row.currency,
    type: row.type,
    adjust_percent: row.adjust_percent,
    adjust_basis: row.adjust_basis,
    adjust_scope: row.adjust_scope,
    rounding: row.rounding,
    tier_quantity_basis: row.tier_quantity_basis,
    priority: row.priority,
    cap_at_base_price: row.cap_at_base_price,
    allow_catalogue_promotions: row.allow_catalogue_promotions,
    promotion_policy: row.promotion_policy,
    allow_order_discounts: row.allow_order_discounts,
    report_as_discount: row.report_as_discount,
    compare_at_mode: row.compare_at_mode,
    status: row.status,
    valid_from: row.valid_from,
    valid_until: row.valid_until,
  };
}

/** Priority DESC, then id ASC (§8.6: the oldest UUIDv7 wins a full tie). */
const byPriority = (a: { list: ListRow }, b: { list: ListRow }) =>
  b.list.priority - a.list.priority || (a.list.id < b.list.id ? -1 : a.list.id > b.list.id ? 1 : 0);

export type ResolveRequest = {
  environmentId: string;
  channel: PriceChannel;
  /** Raw variant uuids. */
  variantIds: readonly string[];
  customerId: string | null;
  quantity: number;
  /** Raw variant uuid → quantity, for product-basis tiers. */
  cartLines: readonly { variant_id: string; quantity: number }[];
  at: Date;
};

export type Explanation = {
  outcome: ResolveOutcome;
  considered: {
    list: ListRow;
    state: ReturnType<typeof effectiveState>;
    matched_by: Candidate['matched_by'] | null;
    candidate: Candidate | null;
    excluded_reason:
      | 'not_active'
      | 'out_of_validity'
      | 'different_currency'
      | 'other_channel'
      | 'not_assigned'
      | 'no_entry'
      | 'no_basis'
      | 'beyond_limit'
      | 'lower_priority'
      | 'higher_price'
      | null;
  }[];
};

export function priceResolver(deps: PriceListDependencies) {
  async function channel(ref: string, field: string): Promise<PriceChannel> {
    const id = decodePublicId('chn', ref);
    const rows = await db.execute<{
      id: string;
      currency: string;
      decimals: number | null;
      default_country: string;
      entered_gross: boolean | null;
    }>(sql`
      select c.id, c.currency_code as currency, cur.decimals, c.default_country,
             t.prices_entered_with_tax as entered_gross
      from channel c
      left join currency cur on cur.code = c.currency_code
      left join channel_tax_config t on t.channel_id = c.id
      where ${id === undefined ? sql`c.slug = ${ref}` : sql`c.id = ${id}::uuid`}
      limit 1`);
    const row = rows.rows[0];
    if (!row) throw new ApiError({ code: 'NOT_FOUND', field, details: { resource: 'channel' } });
    return {
      id: row.id,
      currency: row.currency,
      decimals: row.decimals ?? 2,
      default_country: row.default_country,
      entered_gross: row.entered_gross ?? false,
    };
  }

  async function decimalsOf(currency: string): Promise<number> {
    const [row] = await db
      .select({ decimals: schema.currency.decimals })
      .from(schema.currency)
      .where(sql`${schema.currency.code} = ${currency}`)
      .limit(1);
    return row?.decimals ?? 2;
  }

  /** Active lists of the channel's currency bound to it or to no channel, with their assignments. */
  async function candidateLists(
    environmentId: string,
    target: PriceChannel,
  ): Promise<CachedLists['lists']> {
    const key = `${environmentId}:${target.id}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.loadedAt < CACHE_TTL_MS) return hit.lists;
    const rows = await db
      .select()
      .from(schema.priceList)
      .where(
        sql`${schema.priceList.status} = 'active' and ${schema.priceList.currency} = ${target.currency}
          and (${schema.priceList.channel_id} is null or ${schema.priceList.channel_id} = ${target.id})`,
      );
    const assignments = await assignmentsOf(rows.map((row) => row.id));
    const lists = rows
      .map((row) => ({ list: toListRow(row), assignments: assignments.get(row.id) ?? [] }))
      .sort(byPriority);
    cache.set(key, { loadedAt: Date.now(), lists });
    return lists;
  }

  async function assignmentsOf(listIds: readonly string[]): Promise<Map<string, AssignmentRow[]>> {
    const out = new Map<string, AssignmentRow[]>();
    if (listIds.length === 0) return out;
    const rows = await db
      .select()
      .from(schema.priceListAssignment)
      .where(sql`${schema.priceListAssignment.price_list_id} in (${uuids(listIds)})`);
    for (const row of rows) {
      const list = out.get(row.price_list_id) ?? [];
      list.push(row);
      out.set(row.price_list_id, list);
    }
    return out;
  }

  /** Entries of `listIds` for the variants and their products, by list then target. */
  async function entriesFor(
    listIds: readonly string[],
    variants: readonly VariantInput[],
  ): Promise<Map<string, Map<string, VariantEntries>>> {
    const out = new Map<string, Map<string, VariantEntries>>();
    if (listIds.length === 0 || variants.length === 0) return out;
    const variantIds = variants.map((variant) => variant.variant_id);
    const productIds = [...new Set(variants.map((variant) => variant.product_id))];
    const rows: EntryRow[] = await db
      .select({
        id: schema.priceListEntry.id,
        price_list_id: schema.priceListEntry.price_list_id,
        variant_id: schema.priceListEntry.variant_id,
        product_id: schema.priceListEntry.product_id,
        min_quantity: schema.priceListEntry.min_quantity,
        price_amount: schema.priceListEntry.price_amount,
        adjust_percent: schema.priceListEntry.adjust_percent,
        compare_at_amount: schema.priceListEntry.compare_at_amount,
      })
      .from(schema.priceListEntry)
      .where(
        sql`${schema.priceListEntry.price_list_id} in (${uuids(listIds)}) and (
          ${schema.priceListEntry.variant_id} in (${uuids(variantIds)})
          or ${schema.priceListEntry.product_id} in (${uuids(productIds)}))`,
      );
    for (const variant of variants) {
      for (const row of rows) {
        const forVariant = row.variant_id === variant.variant_id;
        const forProduct = row.product_id === variant.product_id;
        if (!forVariant && !forProduct) continue;
        const perList = out.get(row.price_list_id) ?? new Map<string, VariantEntries>();
        const slot = perList.get(variant.variant_id) ?? { variant: [], product: [] };
        (forVariant ? slot.variant : slot.product).push(row);
        perList.set(variant.variant_id, slot);
        out.set(row.price_list_id, perList);
      }
    }
    return out;
  }

  /** Cost (net) in the channel's entered basis: × (1 + rate) in gross channels (§8.6 `basis`). */
  async function costConverter(
    target: PriceChannel,
    variantIds: readonly string[],
    at: Date,
  ): Promise<(variantId: string, cost: string | null) => string | null> {
    if (!target.entered_gross) return (_variant, cost) => cost;
    const config = (await db.select().from(schema.taxConfiguration).limit(1))[0];
    const classes = await deps.taxClasses.forVariants(variantIds);
    const rates: RateRow[] = (
      await db
        .select()
        .from(schema.taxClassCountryRate)
        .where(sql`${schema.taxClassCountryRate.country_code} = ${target.default_country}`)
    ).map((row) => ({
      tax_class_id: row.tax_class_id,
      country_code: row.country_code,
      subdivision_code: row.subdivision_code,
      rate: row.rate,
      label: row.label,
      valid_from: row.valid_from,
      valid_until: row.valid_until,
    }));
    const day = at.toISOString().slice(0, 10);
    return (variantId, cost) => {
      if (cost === null) return null;
      const classId = classes.get(variantId) ?? config?.default_tax_class_id ?? null;
      const row = findRateRow(rates, day, classId, target.default_country, null);
      const rate = row ? parseDecimal(row.rate) : 0n;
      return formatDecimal(netToGross(parseDecimal(cost), rate, 4), 4);
    };
  }

  type Loaded = {
    variants: Map<string, VariantInput>;
    listings: Map<string, ListingInput>;
    productQuantity: Map<string, number>;
  };

  async function loadVariants(request: ResolveRequest, lists: readonly ListRow[]): Promise<Loaded> {
    const catalog = await deps.catalog.variants(request.variantIds);
    const needScope = lists.some(needsScopeFacts);
    const facts = needScope
      ? await deps.catalog.scopeFacts([...catalog.keys()])
      : new Map<string, ScopeFacts>();
    const variants = new Map<string, VariantInput>();
    for (const [id, row] of catalog) {
      variants.set(id, {
        variant_id: id,
        product_id: row.product_id,
        is_gift_card: row.is_gift_card,
        product_type_id: row.product_type_id,
        brand_id: row.brand_id,
        scope: facts.get(id),
      });
    }
    const raw: Map<string, CatalogListing> = await deps.catalog.listings(request.channel.id, [
      ...variants.keys(),
    ]);
    const usesCost = lists.some((list) => list.adjust_basis === 'cost');
    const convert = usesCost
      ? await costConverter(request.channel, [...variants.keys()], request.at)
      : (_variant: string, cost: string | null) => cost;
    const listings = new Map<string, ListingInput>();
    for (const [id, listing] of raw) {
      listings.set(id, {
        price: listing.price,
        compare_at: listing.compare_at,
        cost: convert(id, listing.cost),
      });
    }
    // Product-basis tiers count the units of every variant of the product in the cart.
    const productQuantity = new Map<string, number>();
    if (request.cartLines.length > 0) {
      const cartVariants = await deps.catalog.variants(
        request.cartLines.map((line) => line.variant_id),
      );
      for (const line of request.cartLines) {
        const product = cartVariants.get(line.variant_id)?.product_id;
        if (product)
          productQuantity.set(product, (productQuantity.get(product) ?? 0) + line.quantity);
      }
    }
    return { variants, listings, productQuantity };
  }

  function shopperOf(customerId: string | null, groupIds: readonly string[]) {
    return { customer_id: customerId, group_ids: groupIds };
  }

  async function groupsOf(customerId: string | null): Promise<string[]> {
    return customerId === null ? [] : deps.customers.groupsOf(customerId);
  }

  /** `price.resolve` for a batch of variants (§8.6). */
  async function resolve(request: ResolveRequest): Promise<PriceResolution[]> {
    const shopper = shopperOf(request.customerId, await groupsOf(request.customerId));
    const all = await candidateLists(request.environmentId, request.channel);
    const matching = all
      .filter(({ list }) => effectiveState(list, request.at) === 'live')
      .flatMap(({ list, assignments }) => {
        const matched_by = matchAssignment(assignments, shopper);
        return matched_by ? [{ list, matched_by }] : [];
      })
      .slice(0, 50);
    const loaded = await loadVariants(
      request,
      matching.map((item) => item.list),
    );
    const entries = await entriesFor(
      matching.map((item) => item.list.id),
      [...loaded.variants.values()],
    );
    return request.variantIds.map((variantId) => {
      const variant = loaded.variants.get(variantId);
      if (!variant) {
        throw new ApiError({
          code: 'NOT_FOUND',
          field: 'variant_ids',
          details: { resource: 'variant', id: encodePublicId('var', variantId) },
        });
      }
      return outcomeFor(request, variant, loaded, matching, entries).resolution;
    });
  }

  function outcomeFor(
    request: ResolveRequest,
    variant: VariantInput,
    loaded: Loaded,
    lists: readonly { list: ListRow; matched_by: Candidate['matched_by'] }[],
    entries: Map<string, Map<string, VariantEntries>>,
  ): ResolveOutcome {
    const perList = new Map<string, VariantEntries>();
    for (const { list } of lists) {
      const found = entries.get(list.id)?.get(variant.variant_id);
      if (found) perList.set(list.id, found);
    }
    return resolvePrice({
      variant,
      listing: loaded.listings.get(variant.variant_id) ?? null,
      currency: request.channel.currency,
      decimals: request.channel.decimals,
      lists,
      entries: perList,
      quantity: request.quantity,
      productQuantity: loaded.productQuantity.get(variant.product_id) ?? null,
    });
  }

  /** `price.explain` (§9.5): the resolution and every non-archived list with its reason. */
  async function explain(request: ResolveRequest): Promise<Explanation> {
    const shopper = shopperOf(request.customerId, await groupsOf(request.customerId));
    const rows = await db
      .select()
      .from(schema.priceList)
      .where(sql`${schema.priceList.status} <> 'archived'`);
    const assignments = await assignmentsOf(rows.map((row) => row.id));
    const all = rows
      .map((row) => ({ list: toListRow(row), assignments: assignments.get(row.id) ?? [] }))
      .sort(byPriority);
    const considered: Explanation['considered'] = all.map(({ list, assignments: own }) => {
      const state = effectiveState(list, request.at);
      const matched_by = matchAssignment(own, shopper);
      let excluded_reason: Explanation['considered'][number]['excluded_reason'] = null;
      if (list.status !== 'active') excluded_reason = 'not_active';
      else if (state !== 'live') excluded_reason = 'out_of_validity';
      else if (list.currency !== request.channel.currency) excluded_reason = 'different_currency';
      else if (list.channel_id !== null && list.channel_id !== request.channel.id)
        excluded_reason = 'other_channel';
      else if (matched_by === null) excluded_reason = 'not_assigned';
      return { list, state, matched_by, candidate: null, excluded_reason };
    });
    const eligible = considered.filter((item) => item.excluded_reason === null);
    eligible.slice(50).forEach((item) => (item.excluded_reason = 'beyond_limit'));
    const matching = eligible.slice(0, 50).map((item) => ({
      list: item.list,
      matched_by: item.matched_by as Candidate['matched_by'],
    }));
    const loaded = await loadVariants(
      request,
      matching.map((item) => item.list),
    );
    const variantId = request.variantIds[0] as string;
    const variant = loaded.variants.get(variantId);
    if (!variant) {
      throw new ApiError({
        code: 'NOT_FOUND',
        field: 'variant_id',
        details: { resource: 'variant' },
      });
    }
    const entries = await entriesFor(
      matching.map((item) => item.list.id),
      [variant],
    );
    const outcome = outcomeFor(request, variant, loaded, matching, entries);
    const byList = new Map(outcome.candidates.map((candidate) => [candidate.list.id, candidate]));
    const topPriority = outcome.candidates[0]?.list.priority;
    for (const item of eligible.slice(0, 50)) {
      const candidate = byList.get(item.list.id) ?? null;
      item.candidate = candidate;
      if (!outcome.resolution.available) continue;
      if (!candidate) {
        const hasEntries = entries.get(item.list.id)?.get(variantId) ?? {
          variant: [],
          product: [],
        };
        const any = hasEntries.variant.length + hasEntries.product.length > 0;
        item.excluded_reason = item.list.type === 'percent_adjust' || any ? 'no_basis' : 'no_entry';
        if (item.list.type === 'percent_adjust' && !any) item.excluded_reason = 'no_entry';
        continue;
      }
      if (outcome.winner?.list.id === item.list.id) continue;
      item.excluded_reason =
        candidate.list.priority === topPriority ? 'higher_price' : 'lower_priority';
    }
    return { outcome, considered };
  }

  /**
   * §8.6.1 the tier table of one variant (`storefront_price.tiers`, F12.9): the tiers of the
   * winning list at quantity 1 and of every matching list of the same priority, merged by taking
   * the lowest unit price per threshold; capped like resolution. `base` is the listing price.
   */
  async function tiers(
    request: ResolveRequest,
  ): Promise<{ base: bigint | null; tiers: { min_quantity: number; amount: bigint }[] }> {
    const variantId = request.variantIds[0] as string;
    const shopper = shopperOf(request.customerId, await groupsOf(request.customerId));
    const matching = (await candidateLists(request.environmentId, request.channel))
      .filter(({ list }) => effectiveState(list, request.at) === 'live')
      .flatMap(({ list, assignments }) => {
        const matched_by = matchAssignment(assignments, shopper);
        return matched_by ? [{ list, matched_by }] : [];
      })
      .slice(0, 50);
    const loaded = await loadVariants(
      { ...request, quantity: 1 },
      matching.map((item) => item.list),
    );
    const variant = loaded.variants.get(variantId);
    const listing = loaded.listings.get(variantId);
    if (!variant || !listing?.price || variant.is_gift_card) return { base: null, tiers: [] };
    const base = parseDecimal(listing.price);
    const entries = await entriesFor(
      matching.map((item) => item.list.id),
      [variant],
    );
    const outcome = outcomeFor({ ...request, quantity: 1 }, variant, loaded, matching, entries);
    const withEntries = matching.filter(({ list }) => {
      const own = entries.get(list.id)?.get(variantId);
      return own !== undefined && own.variant.length + own.product.length > 0;
    });
    const top = outcome.winner?.list.priority ?? withEntries[0]?.list.priority;
    if (top === undefined) return { base, tiers: [] };
    const merged = new Map<number, bigint>();
    const keep = (quantity: number, amount: bigint) => {
      const held = merged.get(quantity);
      if (held === undefined || amount < held) merged.set(quantity, amount);
    };
    for (const { list } of withEntries) {
      if (list.priority !== top) continue;
      const own = entries.get(list.id)?.get(variantId) ?? { variant: [], product: [] };
      for (const entry of own.variant.length > 0 ? own.variant : own.product) {
        let amount = entryPrice(list, entry, listing, request.channel.decimals);
        if (amount === null) continue;
        if (list.cap_at_base_price && amount > base) amount = base;
        keep(entry.min_quantity, amount);
      }
    }
    if (outcome.winner && outcome.winner.list.priority === top && !merged.has(1))
      keep(1, outcome.winner.price.amount);
    return {
      base,
      tiers: [...merged.entries()]
        .sort(([a], [b]) => a - b)
        .map(([min_quantity, amount]) => ({ min_quantity, amount })),
    };
  }

  return { channel, decimalsOf, resolve, explain, entriesFor, loadVariants, candidateLists, tiers };
}

export type PriceResolver = ReturnType<typeof priceResolver>;
