import {
  ApiError,
  decodePublicId,
  encodePublicId,
  promotionCreate,
  type BundleOfferAnchor,
  type BundleOfferGroup,
  type BundleOfferReward,
  type merchandisingBundleOfferPartners,
  type merchandisingBundleOfferPreview,
  type merchandisingCreateBundleOfferFromRelations,
  type RelationTypeValue,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import { environmentOf } from '../attributes/support.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { invoke } from '../gateway/invoke.js';
import { resolveStorefrontChannel } from '../storefront/channel.js';
import { decimal, savingsPercent } from './nudges.js';
import type { CatalogueVariant, MerchandisingDependencies } from './ports.js';

// F11.15 §8.10.7 / §12.5 the "Create bundle offer from relations" wizard: partners from the
// relation graph with co-purchase evidence (step 2), the reward preview table (step 3) and the
// submit, which creates the F13 `bundle` promotion through `promotion.create` (F13 validates,
// audits and emits `promotion.created`). Products, categories and collections are matched with
// the F13 catalogue predicates and facts (MerchandisingCatalogue), never F07 tables.

type RelationRow = schema.ProductRelationRow;
type Selector = Record<string, unknown>;

/** Products of an anchor or partner category / collection scanned at most. */
const SCAN_LIMIT = 20_000;
const SCAN_PAGE = 200;
/** Relations read from the anchors at most. */
const EDGE_LIMIT = 5_000;
/** `metadata.created_from.relation_ids` keeps at most this many. */
const RELATION_IDS_KEPT = 200;
const COMBINATIONS = 5;

const invalid = (field: string, reason: string) =>
  new ApiError({ code: 'INVALID', field, details: { reason } });

type ProductSet = {
  /** Raw product ids. */
  ids: string[];
  truncated: boolean;
  /** The F13 catalogue predicate with public ids, for the promotion group. */
  selector: Selector;
};

export function bundleOfferHandlers(handlers: OperationHandlers, deps: MerchandisingDependencies) {
  /** The live products matching a catalogue selector (category tree or collection), scanned. */
  async function scan(selector: Selector, field: string): Promise<ProductSet> {
    const checked = await deps.catalogue.validateSelector(selector, field);
    if (checked.normalized === null) {
      throw new ApiError({
        code: 'NOT_FOUND',
        field,
        details: { issues: checked.errors },
      });
    }
    const normalized = checked.normalized;
    const ids: string[] = [];
    let after: string | null = null;
    let scanned = 0;
    let truncated = false;
    for (;;) {
      const page = await deps.catalogue.productIds(after, SCAN_PAGE);
      if (page.length === 0) break;
      const matched = new Set<string>();
      for (const variant of await deps.catalogue.forProducts(page)) {
        if (deps.catalogue.evaluate(normalized, variant) === 'true')
          matched.add(variant.product_id);
      }
      ids.push(...page.filter((id) => matched.has(id)));
      scanned += page.length;
      after = page[page.length - 1] ?? null;
      if (page.length < SCAN_PAGE) break;
      if (scanned >= SCAN_LIMIT) {
        truncated = true;
        break;
      }
    }
    return { ids, truncated, selector };
  }

  async function productsOf(
    environmentId: string,
    refs: readonly string[],
    field: string,
  ): Promise<ProductSet> {
    const ids = refs.map((ref, index) => {
      const id = decodePublicId('prd', ref);
      if (id === undefined)
        throw new ApiError({ code: 'NOT_FOUND', field: `${field}[${String(index)}]` });
      return id;
    });
    const found = await deps.products.find(environmentId, ids);
    ids.forEach((id, index) => {
      if (!found.has(id))
        throw new ApiError({ code: 'NOT_FOUND', field: `${field}[${String(index)}]` });
    });
    const unique = [...new Set(ids)];
    return {
      ids: unique,
      truncated: false,
      selector: {
        field: 'product',
        op: 'in',
        value: unique.map((id) => encodePublicId('prd', id)),
      },
    };
  }

  /** Step 1: the anchor's products and its group selector. */
  function anchorProducts(environmentId: string, anchor: BundleOfferAnchor): Promise<ProductSet> {
    switch (anchor.kind) {
      case 'product':
        return productsOf(environmentId, [anchor.product_id], 'anchor.product_id');
      case 'category':
        return scan(
          { field: 'category', op: 'in_tree', value: [anchor.category_id] },
          'anchor.category_id',
        );
      case 'collection':
        return scan(
          { field: 'collection', op: 'in', value: [anchor.collection_id] },
          'anchor.collection_id',
        );
    }
  }

  function groupProducts(
    environmentId: string,
    group: BundleOfferGroup,
    index: number,
  ): Promise<ProductSet> {
    const at = `groups[${String(index)}]`;
    if (group.product_ids !== undefined) {
      return productsOf(environmentId, group.product_ids, `${at}.product_ids`);
    }
    return scan(
      { field: 'category', op: 'in_tree', value: [group.category_id] },
      `${at}.category_id`,
    );
  }

  /** Active relations of the given types from the anchors (BR-F11-07 suggested rows are not). */
  async function edgesFrom(
    environmentId: string,
    anchors: readonly string[],
    types: readonly RelationTypeValue[],
  ): Promise<RelationRow[]> {
    if (anchors.length === 0 || types.length === 0) return [];
    return db
      .select()
      .from(schema.productRelation)
      .where(
        sql`environment_id = ${environmentId} and status = 'active'
          and source_product_id = any(${`{${anchors.join(',')}}`}::uuid[])
          and relation_type in (${sql.join(
            types.map((type) => sql`${type}`),
            sql`, `,
          )})`,
      )
      .orderBy(sql`score desc`, sql`target_product_id`)
      .limit(EDGE_LIMIT);
  }

  type Stat = { pair: number; antecedent: number; orders: number; lift: number };

  /** F11.6 co-purchase evidence of anchor → target pairs (the widest window per pair). */
  async function evidenceOf(
    environmentId: string,
    anchors: readonly string[],
    targets: readonly string[],
  ): Promise<Map<string, Stat>> {
    const out = new Map<string, Stat>();
    if (anchors.length === 0 || targets.length === 0) return out;
    const found = await db.execute<{
      a: string;
      c: string;
      pair: string;
      antecedent: string;
      orders: number;
      lift: string;
    }>(sql`
      select distinct on (antecedent_id, consequent_id)
        antecedent_id::text as a, consequent_id::text as c, pair_count::text as pair,
        antecedent_count::text as antecedent, pair_count_raw as orders, lift::text as lift
      from copurchase_stat
      where environment_id = ${environmentId} and signal = 'co_purchase' and level = 'product'
        and channel_id is null
        and antecedent_id = any(${`{${anchors.join(',')}}`}::uuid[])
        and consequent_id = any(${`{${targets.join(',')}}`}::uuid[])
      order by antecedent_id, consequent_id, window_days desc`);
    for (const row of found.rows) {
      out.set(`${row.a}:${row.c}`, {
        pair: Number(row.pair),
        antecedent: Number(row.antecedent),
        orders: row.orders,
        lift: Number(row.lift),
      });
    }
    return out;
  }

  /** Evidence summed over pairs: attach rate Σ pairs / Σ anchor orders, the best lift. */
  function summarize(stats: readonly Stat[]) {
    if (stats.length === 0) return { attach_rate: null, lift: null, co_orders: null };
    const pair = stats.reduce((sum, stat) => sum + stat.pair, 0);
    const antecedent = stats.reduce((sum, stat) => sum + stat.antecedent, 0);
    return {
      attach_rate: antecedent > 0 ? Math.round((pair / antecedent) * 10_000) / 10_000 : null,
      lift: Math.max(...stats.map((stat) => stat.lift)),
      co_orders: stats.reduce((sum, stat) => sum + stat.orders, 0),
    };
  }

  /** The primary category of each product, from its first live variant's catalogue facts. */
  async function categoriesOf(ids: readonly string[]): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    if (ids.length === 0) return out;
    for (const variant of await deps.catalogue.forProducts(ids)) {
      if (!out.has(variant.product_id)) out.set(variant.product_id, variant.primary_category_id);
    }
    return out;
  }

  const partners = (async (input, context) => {
    const environmentId = environmentOf(context).id;
    const anchor = await anchorProducts(environmentId, input.anchor);
    const anchorIds = new Set(anchor.ids);
    const edges = (await edgesFrom(environmentId, anchor.ids, input.relation_types)).filter(
      (row) => !anchorIds.has(row.target_product_id),
    );
    const targets = [...new Set(edges.map((row) => row.target_product_id))];
    const [categories, names, stats] = await Promise.all([
      categoriesOf(targets),
      deps.products.find(environmentId, targets),
      evidenceOf(environmentId, anchor.ids, targets),
    ]);
    type Product = { id: string; rows: RelationRow[]; stats: Stat[] };
    const groups = new Map<
      string,
      { category: string | null; rows: number; products: Map<string, Product> }
    >();
    for (const row of edges) {
      const target = row.target_product_id;
      if (!names.has(target)) continue;
      const category = categories.get(target) ?? null;
      const key = category ?? '';
      const group = groups.get(key) ?? { category, rows: 0, products: new Map<string, Product>() };
      group.rows += 1;
      const product = group.products.get(target) ?? { id: target, rows: [], stats: [] };
      product.rows.push(row);
      const stat = stats.get(`${row.source_product_id}:${target}`);
      if (stat !== undefined && !product.stats.includes(stat)) product.stats.push(stat);
      group.products.set(target, product);
      groups.set(key, group);
    }
    const out = [...groups.values()].map((group) => {
      const products = [...group.products.values()]
        .map((product) => ({
          product_id: encodePublicId('prd', product.id),
          name: names.get(product.id)?.name ?? '',
          relation_ids: product.rows.map((row) => encodePublicId('rel', row.id)),
          relation_types: [...new Set(product.rows.map((row) => row.relation_type))],
          score: Math.max(...product.rows.map((row) => Number(row.score))),
          ...summarize(product.stats),
        }))
        .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
      return {
        category_id: group.category === null ? null : encodePublicId('cat', group.category),
        relation_count: group.rows,
        product_count: products.length,
        ...summarize([...group.products.values()].flatMap((product) => product.stats)),
        products: products.slice(0, input.products_per_group),
      };
    });
    out.sort(
      (a, b) =>
        b.relation_count - a.relation_count ||
        (b.attach_rate ?? -1) - (a.attach_rate ?? -1) ||
        (a.category_id ?? '').localeCompare(b.category_id ?? ''),
    );
    return {
      anchor_product_count: anchor.ids.length,
      truncated: anchor.truncated,
      groups: out,
    };
  }) satisfies OperationHandler<typeof merchandisingBundleOfferPartners>;

  /** The listing price (cents) of each product's default variant in the channel. */
  async function pricesOf(
    environmentId: string,
    ids: readonly string[],
    channelId: string,
  ): Promise<Map<string, { variantId: string; cents: number | null }>> {
    const out = new Map<string, { variantId: string; cents: number | null }>();
    if (ids.length === 0) return out;
    const variants = await deps.products.variantsOf(environmentId, ids);
    const facts = new Map<string, CatalogueVariant>();
    for (const fact of await deps.catalogue.forProducts(ids)) facts.set(fact.variant_id, fact);
    for (const [productId, list] of variants) {
      const first = list[0];
      if (first === undefined) continue;
      const price = facts.get(first)?.channels[channelId]?.price ?? null;
      out.set(productId, {
        variantId: first,
        cents: price === null ? null : Math.round(Number(price) * 100),
      });
    }
    return out;
  }

  /** §8.10.7 step 3 discount of one combination (cents); null without every price. */
  function discountOf(
    reward: BundleOfferReward,
    anchor: number,
    partners: number,
    fixed: number | null,
  ): number {
    const total = anchor + partners;
    switch (reward.kind) {
      case 'percent_all':
        return Math.round((total * reward.percent) / 100);
      case 'percent_partner':
        return Math.round((partners * reward.percent) / 100);
      case 'fixed_price':
        return fixed === null ? 0 : Math.max(0, total - fixed);
    }
  }

  const preview = (async (input, context) => {
    const environmentId = environmentOf(context).id;
    const channel = await resolveStorefrontChannel(context, {
      channel: input.channel_id,
      restriction: null,
    });
    let fixed: number | null = null;
    if (input.reward.kind === 'fixed_price') {
      const entry = input.reward.prices.find(
        (price) => decodePublicId('chn', price.channel_id) === channel.id,
      );
      if (entry === undefined) throw invalid('reward.prices', 'channel_missing');
      fixed = Math.round(Number(entry.amount) * 100);
    }
    const anchor = await anchorProducts(environmentId, input.anchor);
    const groups = await Promise.all(
      input.groups.map((group, index) => groupProducts(environmentId, group, index)),
    );
    const members = groups.map((group) => new Set(group.ids));
    const edges = await edgesFrom(environmentId, anchor.ids, input.relation_types);
    // Combinations: per anchor, the partners of each group ranked by relation score (an anchor
    // without relations into a group takes the group's first product); the k-th best partner of
    // the first group with the best of the others, ranked by summed score.
    type Combo = { anchor: string; partners: string[]; score: number };
    const combos: Combo[] = [];
    const anchorsWithEdges = [...new Set(edges.map((row) => row.source_product_id))];
    const anchorOrder = anchorsWithEdges.length > 0 ? anchorsWithEdges : anchor.ids.slice(0, 1);
    for (const anchorId of anchorOrder.slice(0, 50)) {
      const ranked = members.map((set) => {
        const scored = new Map<string, number>();
        for (const row of edges) {
          if (row.source_product_id !== anchorId || !set.has(row.target_product_id)) continue;
          if (row.target_product_id === anchorId) continue;
          scored.set(
            row.target_product_id,
            Math.max(scored.get(row.target_product_id) ?? 0, Number(row.score)),
          );
        }
        const list = [...scored.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
        if (list.length === 0) {
          const first = [...set].filter((id) => id !== anchorId).sort()[0];
          return first === undefined ? [] : [[first, 0] as [string, number]];
        }
        return list;
      });
      if (ranked.some((list) => list.length === 0)) continue;
      const [head = [], ...rest] = ranked;
      for (const [partner, score] of head.slice(0, COMBINATIONS)) {
        const others = rest.map((list) => list[0] as [string, number]);
        combos.push({
          anchor: anchorId,
          partners: [partner, ...others.map(([id]) => id)],
          score: score + others.reduce((sum, [, value]) => sum + value, 0),
        });
      }
    }
    combos.sort((a, b) => b.score - a.score || (a.anchor < b.anchor ? -1 : 1));
    const top = combos.slice(0, COMBINATIONS);
    const ids = [...new Set(top.flatMap((combo) => [combo.anchor, ...combo.partners]))];
    const [prices, names] = await Promise.all([
      pricesOf(environmentId, ids, channel.id),
      deps.products.find(environmentId, ids),
    ]);
    const money = (value: number) => ({ amount: decimal(value), currency: channel.currency });
    return {
      currency: channel.currency,
      combinations: top.map((combo) => {
        const row = (id: string, role: 'anchor' | 'partner') => {
          const price = prices.get(id);
          return {
            product_id: encodePublicId('prd', id),
            name: names.get(id)?.name ?? '',
            variant_id: price === undefined ? null : encodePublicId('var', price.variantId),
            role,
            unit_price: price === undefined || price.cents === null ? null : money(price.cents),
          };
        };
        const items = [
          row(combo.anchor, 'anchor'),
          ...combo.partners.map((id) => row(id, 'partner')),
        ];
        const anchorCents = prices.get(combo.anchor)?.cents ?? null;
        const partnerCents = combo.partners.map((id) => prices.get(id)?.cents ?? null);
        if (anchorCents === null || partnerCents.some((value) => value === null)) {
          return {
            items,
            items_total: null,
            discount: null,
            total: null,
            savings_percent: null,
            margin_after_discount: null,
            warnings: ['no_price' as const],
          };
        }
        const partnersTotal = partnerCents.reduce<number>((sum, value) => sum + (value ?? 0), 0);
        const total = anchorCents + partnersTotal;
        const discount = discountOf(input.reward, anchorCents, partnersTotal, fixed);
        return {
          items,
          items_total: money(total),
          discount: money(discount),
          total: money(total - discount),
          savings_percent: savingsPercent(discount, total),
          margin_after_discount: null,
          warnings: discount <= 0 ? ['no_discount' as const] : [],
        };
      }),
    };
  }) satisfies OperationHandler<typeof merchandisingBundleOfferPreview>;

  /** A group label from product names when none was given (products groups and anchors only). */
  async function labelOf(
    environmentId: string,
    given: string | undefined,
    productIds: readonly string[] | null,
    field: string,
  ): Promise<string> {
    if (given !== undefined) return given;
    if (productIds === null) throw new ApiError({ code: 'REQUIRED', field });
    const names = await deps.products.find(environmentId, productIds);
    const text = productIds
      .map((id) => names.get(id)?.name)
      .filter((name): name is string => name !== undefined)
      .join(', ');
    if (text === '') throw new ApiError({ code: 'REQUIRED', field });
    return text.length > 80 ? `${text.slice(0, 79)}…` : text;
  }

  type CreateInput = z.output<(typeof merchandisingCreateBundleOfferFromRelations)['input']>;

  async function create(input: CreateInput, context: OperationContext) {
    const environmentId = environmentOf(context).id;
    const { reward } = input;
    if (reward.kind !== 'fixed_price' && input.channel_ids.length === 0 && input.activate) {
      throw new ApiError({ code: 'REQUIRED', field: 'channel_ids' });
    }
    const anchor = await anchorProducts(environmentId, input.anchor);
    const groups = await Promise.all(
      input.groups.map((group, index) => groupProducts(environmentId, group, index)),
    );
    groups.forEach((group, index) => {
      if (group.ids.length === 0) throw invalid(`groups[${String(index)}]`, 'no_products');
    });
    const anchorLabel = await labelOf(
      environmentId,
      input.anchor_label,
      input.anchor.kind === 'product' ? anchor.ids : null,
      'anchor_label',
    );
    const labels = await Promise.all(
      input.groups.map((group, index) =>
        labelOf(
          environmentId,
          group.label,
          group.product_ids === undefined ? null : (groups[index]?.ids ?? []),
          `groups[${String(index)}].label`,
        ),
      ),
    );
    // The relations the offer is made from: active edges from the anchors into a partner group.
    const members = new Set(groups.flatMap((group) => group.ids));
    const relationIds = (await edgesFrom(environmentId, anchor.ids, input.relation_types))
      .filter((row) => members.has(row.target_product_id))
      .slice(0, RELATION_IDS_KEPT)
      .map((row) => encodePublicId('rel', row.id));
    const partnerRole: 'reward' | 'both' = reward.kind === 'percent_partner' ? 'reward' : 'both';
    const anchorRole: 'qualifier' | 'both' =
      reward.kind === 'percent_partner' ? 'qualifier' : 'both';
    const promotion = await invoke(
      handlers,
      promotionCreate,
      {
        name: input.name,
        type: 'bundle',
        template_key: reward.kind === 'fixed_price' ? 'bundle_fixed_price' : 'bundle_percent',
        ...(input.storefront_label === undefined
          ? {}
          : { storefront_label: input.storefront_label }),
        ...(input.starts_at === undefined ? {} : { starts_at: input.starts_at }),
        ...(input.ends_at === undefined ? {} : { ends_at: input.ends_at }),
        ...(input.max_applications_per_order === undefined
          ? {}
          : { max_applications_per_order: input.max_applications_per_order }),
        ...(input.budget_amounts === undefined ? {} : { budget_amounts: input.budget_amounts }),
        combines_with_catalogue: input.combines_with_catalogue,
        show_on_storefront: true,
        metadata: {
          created_from: {
            module: 'F11',
            anchor: input.anchor,
            relation_ids: relationIds,
            placements: input.placements,
          },
        },
        rules: [
          {
            reward_type: 'item_discount',
            ...(reward.kind === 'fixed_price'
              ? {
                  reward_value_type: 'fixed_price' as const,
                  bundle_reward_mode: 'fixed_instance_price' as const,
                  channels: reward.prices.map((price) => ({
                    channel_id: price.channel_id,
                    bundle_price_amount: price.amount,
                  })),
                }
              : {
                  reward_value_type: 'percentage' as const,
                  reward_value: reward.percent,
                  channels: input.channel_ids.map((channelId) => ({ channel_id: channelId })),
                }),
            groups: [
              { label: anchorLabel, role: anchorRole, quantity: 1, selector: anchor.selector },
              ...groups.map((group, index) => ({
                label: labels[index] ?? '',
                role: partnerRole,
                quantity: 1,
                selector: group.selector,
              })),
            ],
          },
        ],
        activate: input.activate,
      },
      context,
    );
    return { promotion, relation_ids: relationIds };
  }

  const createFromRelations = (async (input, context) =>
    create(input, context)) satisfies OperationHandler<
    typeof merchandisingCreateBundleOfferFromRelations
  >;

  return { partners, preview, createFromRelations };
}
