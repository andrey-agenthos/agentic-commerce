import {
  decodePublicId,
  encodePublicId,
  type MerchActions,
  type MerchSelector,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { FilterNode, FilterValue } from './engine/contract.js';
import { valuesAt } from './engine/postgres-engine.js';
import { databaseFacetLabels } from './storefront-labels.js';

// F22 §8.6 merchandising (slice F22.7): which rules are live for a request (BR-F22-016: status,
// schedule, channel, locale, segments, trigger), their selectors as filter nodes, the same filter
// AST evaluated on a stored document (for `search.preview` explain and `boost_tags`), and the
// `boost_tags` that category-triggered boosts and buries materialize for engines without
// query-time boosts (§8.6, `query_time_boosts = false`).

export type RuleRow = Pick<
  schema.SearchMerchandisingRuleRow,
  | 'id'
  | 'name'
  | 'status'
  | 'priority'
  | 'trigger_type'
  | 'query_match'
  | 'queries'
  | 'category_id'
  | 'include_subcategories'
  | 'collection_id'
  | 'brand_id'
  | 'channel_ids'
  | 'locales'
  | 'segment_ids'
  | 'starts_at'
  | 'ends_at'
  | 'actions'
  | 'stop_processing'
  | 'created_at'
>;

/** Raw id of an unsaved `search.preview` rule without an id. */
export const DRAFT_RULE_ID = '00000000-0000-0000-0000-000000000000';

/** A rule that applies to a request, in evaluation order. `id` is the raw id. */
export type LiveRule = {
  id: string;
  name: string;
  trigger: RuleRow['trigger_type'];
  actions: MerchActions;
  stop: boolean;
  /** The unsaved rule of `search.preview`. */
  draft: boolean;
};

export type Trigger =
  | { kind: 'search'; query: string }
  | {
      kind: 'browse';
      category: { id: string; ancestors: string[] } | null;
      collection: string | null;
      brand: string | null;
    };

/** The phrase form of a normalized query for `phrase` matches: whole words in order. */
export const containsPhrase = (query: string, phrase: string) =>
  ` ${query} `.includes(` ${phrase} `);

export const localeMatches = (locales: readonly string[], locale: string) =>
  locales.length === 0 ||
  locales.some(
    (entry) =>
      entry.toLowerCase() === locale.toLowerCase() ||
      entry.toLowerCase() === locale.toLowerCase().split('-')[0],
  );

/** BR-F22-016 "live": active (a draft under preview counts) and inside its schedule at `at`. */
export function isLive(row: Pick<RuleRow, 'status' | 'starts_at' | 'ends_at'>, at: Date): boolean {
  return (
    row.status === 'active' &&
    (row.starts_at === null || row.starts_at.getTime() <= at.getTime()) &&
    (row.ends_at === null || row.ends_at.getTime() > at.getTime())
  );
}

/** Whether a rule's trigger matches the request (query match types, browse contexts). */
export function triggerMatches(row: RuleRow, trigger: Trigger): boolean {
  if (trigger.kind === 'search') {
    if (row.trigger_type === 'all_searches') return true;
    if (row.trigger_type !== 'query' || trigger.query.length === 0) return false;
    const queries = row.queries;
    if (row.query_match === 'phrase') {
      return queries.some((query) => containsPhrase(trigger.query, query));
    }
    if (row.query_match === 'contains_any') {
      const words = new Set(trigger.query.split(' '));
      return queries.some((query) => query.split(' ').every((word) => words.has(word)));
    }
    return queries.includes(trigger.query);
  }
  if (row.trigger_type === 'all_browse') return true;
  if (row.trigger_type === 'category' && trigger.category && row.category_id) {
    return (
      row.category_id === trigger.category.id ||
      (row.include_subcategories && trigger.category.ancestors.includes(row.category_id))
    );
  }
  if (row.trigger_type === 'collection') return row.collection_id === trigger.collection;
  if (row.trigger_type === 'brand') return row.brand_id === trigger.brand;
  return false;
}

export type RuleRequest = {
  channelId: string;
  locale: string;
  trigger: Trigger;
  at: Date;
  /** Raw ids of the person's F19 segments (empty: anonymous, or no segment port yet). */
  segments: ReadonlySet<string>;
  /** `search.preview`: an unsaved rule, replacing the saved one with its id if any. */
  draft?: RuleRow | null;
};

/**
 * BR-F22-016: the live rules of a request in ascending priority then creation, up to and including
 * the first with `stop_processing`. A rule with `segment_ids` applies only to a person in one of
 * them (§5.1.4).
 */
export async function liveRules(request: RuleRequest): Promise<LiveRule[]> {
  const t = schema.searchMerchandisingRule;
  const saved = await db
    .select()
    .from(t)
    .where(
      sql`${t.status} = 'active'
        and (${t.starts_at} is null or ${t.starts_at} <= ${request.at})
        and (${t.ends_at} is null or ${t.ends_at} > ${request.at})`,
    );
  let rows: RuleRow[] = saved;
  if (request.draft) {
    const draft = request.draft;
    rows = [...rows.filter((row) => row.id !== draft.id), draft];
  }
  rows.sort(
    (a, b) =>
      a.priority - b.priority ||
      a.created_at.getTime() - b.created_at.getTime() ||
      a.id.localeCompare(b.id),
  );
  const out: LiveRule[] = [];
  for (const row of rows) {
    if (!isLive(row, request.at)) continue;
    if (row.channel_ids.length > 0 && !row.channel_ids.includes(request.channelId)) continue;
    if (!localeMatches(row.locales, request.locale)) continue;
    if (row.segment_ids.length > 0 && !row.segment_ids.some((id) => request.segments.has(id))) {
      continue;
    }
    if (!triggerMatches(row, request.trigger)) continue;
    out.push({
      id: row.id,
      name: row.name,
      trigger: row.trigger_type,
      actions: row.actions,
      stop: row.stop_processing,
      draft: request.draft?.id === row.id,
    });
    if (row.stop_processing) break;
  }
  return out;
}

/** The raw id of a public id with this prefix, or null. */
export function rawOf(prefix: string, ref: string): string | null {
  try {
    return decodePublicId(prefix, ref) ?? null;
  } catch {
    return null;
  }
}

/** A decimal amount (≤ the currency's decimals) in minor units; null when it is not one. */
function minorUnits(value: string, decimals: number): number | null {
  if (!/^\d{1,15}(\.\d+)?$/.test(value)) return null;
  const [whole = '0', fraction = ''] = value.split('.');
  if (fraction.length > decimals) return null;
  return Number(whole) * 10 ** decimals + Number(fraction.padEnd(decimals, '0') || '0');
}

const and = (nodes: FilterNode[]): FilterNode | undefined =>
  nodes.length === 0 ? undefined : nodes.length === 1 ? nodes[0] : { and: nodes };

/**
 * §5.1.4 selector (public ids, as the documents hold them) as one filter node; conditions AND-ed.
 * `slugs` maps attribute ids (raw and public) to the slug the documents key attributes by.
 */
export function selectorNode(
  selector: MerchSelector,
  slugs: ReadonlyMap<string, string>,
  decimals: number,
  now: Date,
): FilterNode {
  const parts: FilterNode[] = [];
  const terms = (path: string, values: readonly string[] | undefined) => {
    if (values && values.length > 0) parts.push({ terms: { path, values: [...values] } });
  };
  terms('id', selector.product_ids);
  terms('brand.id', selector.brand_ids);
  terms('categories.path_ids', selector.category_ids);
  terms('collections.id', selector.collection_ids);
  terms('tags.id', selector.tag_ids);
  if (selector.attribute) {
    const slug = slugs.get(selector.attribute.attribute_id);
    parts.push(
      slug
        ? { terms: { path: `attributes.${slug}.ids`, values: selector.attribute.value_ids } }
        : { term: { path: 'id', value: '' } },
    );
  }
  if (selector.price) {
    const range: { path: string; gte?: number; lte?: number } = { path: 'discounted_price_min' };
    const min = selector.price.min ? minorUnits(selector.price.min, decimals) : null;
    const max = selector.price.max ? minorUnits(selector.price.max, decimals) : null;
    if (min !== null) range.gte = min;
    if (max !== null) range.lte = max;
    parts.push({ range });
  }
  if (selector.on_sale !== undefined) {
    parts.push({ term: { path: 'on_sale', value: selector.on_sale } });
  }
  if (selector.in_stock !== undefined) {
    parts.push({ term: { path: 'in_stock', value: selector.in_stock } });
  }
  if (selector.published_within_days !== undefined) {
    const since = new Date(now.getTime() - selector.published_within_days * 86_400_000);
    parts.push({ range: { path: 'published_at', gte: since.toISOString() } });
  }
  return and(parts) ?? { exists: { path: 'id' } };
}

/** The attribute ids (raw) the selectors of these actions name. */
export function selectorAttributes(actions: readonly MerchActions[]): string[] {
  const out = new Set<string>();
  for (const action of actions) {
    for (const entry of [
      ...(action.boosts ?? []),
      ...(action.buries ?? []),
      ...(action.hides ?? []),
    ]) {
      const raw = entry.selector.attribute
        ? rawOf('atr', entry.selector.attribute.attribute_id)
        : null;
      if (raw) out.add(raw);
    }
  }
  return [...out];
}

/** Attribute id (raw and public) → slug, through the attributes' owner. */
export async function attributeSlugs(
  ids: readonly string[],
  locale: string,
): Promise<Map<string, string>> {
  const slugs = new Map<string, string>();
  if (ids.length === 0) return slugs;
  const found = await databaseFacetLabels.attributes(ids, locale);
  for (const [id, info] of found) {
    slugs.set(id, info.slug);
    slugs.set(encodePublicId('atr', id), info.slug);
  }
  return slugs;
}

// ---------------------------------------------------------------------------------------------
// The filter AST on one document (the engines' lax semantics: arrays along a path are unwrapped)

function compare(value: unknown, bound: number | string): number | null {
  if (typeof bound === 'number' && typeof value === 'number') return value - bound;
  if (typeof bound === 'string' && typeof value === 'string') {
    return value < bound ? -1 : value > bound ? 1 : 0;
  }
  return null;
}

/** Whether a document matches a filter node, as the engine's `jsonb_path_exists` decides it. */
export function matchesFilter(node: FilterNode, doc: unknown): boolean {
  if ('and' in node) return node.and.every((child) => matchesFilter(child, doc));
  if ('or' in node) return node.or.some((child) => matchesFilter(child, doc));
  if ('not' in node) return !matchesFilter(node.not, doc);
  if ('term' in node) {
    const wanted: FilterValue = node.term.value;
    return valuesAt(doc, node.term.path).some((value) => value === wanted);
  }
  if ('terms' in node) {
    const wanted = new Set<unknown>(node.terms.values);
    return valuesAt(doc, node.terms.path).some((value) => wanted.has(value));
  }
  if ('range' in node) {
    const { path, gte, gt, lte, lt } = node.range;
    return valuesAt(doc, path).some((value) => {
      const checks: [number | string | undefined, (diff: number) => boolean][] = [
        [gte, (diff) => diff >= 0],
        [gt, (diff) => diff > 0],
        [lte, (diff) => diff <= 0],
        [lt, (diff) => diff < 0],
      ];
      return checks.every(([bound, ok]) => {
        if (bound === undefined) return true;
        const diff = compare(value, bound);
        return diff !== null && ok(diff);
      });
    });
  }
  if ('exists' in node) return valuesAt(doc, node.exists.path).length > 0;
  return valuesAt(doc, node.nested.path).some((element) =>
    matchesFilter(node.nested.filter, element),
  );
}

// ---------------------------------------------------------------------------------------------
// boost_tags (§5.1.1, §8.6)

export type BoostKind = 'boost' | 'bury';

/** The tag a product carries when it matches boost (or bury) `index` of a rule. */
export const boostTag = (ruleId: string, kind: BoostKind, index: number) =>
  `${encodePublicId('smr', ruleId)}:${kind}:${String(index)}`;

export type BoostTagRule = { tag: string; filter: FilterNode };

/**
 * The boosts and buries that category-triggered rules materialize into `boost_tags` for a channel:
 * active rules that have not ended (scheduled ones too, so a start needs no rebuild; whether a
 * rule is live is still decided per query).
 */
export async function boostTagRules(
  channelId: string,
  locale: string,
  decimals: number,
  now: Date,
): Promise<BoostTagRule[]> {
  const t = schema.searchMerchandisingRule;
  const rows = await db
    .select()
    .from(t)
    .where(
      sql`${t.status} = 'active' and ${t.trigger_type} = 'category'
        and (${t.ends_at} is null or ${t.ends_at} > ${now})`,
    )
    .orderBy(t.id);
  const relevant = rows.filter(
    (row) =>
      (row.channel_ids.length === 0 || row.channel_ids.includes(channelId)) &&
      localeMatches(row.locales, locale),
  );
  const actions = relevant.map((row) => row.actions as MerchActions);
  const slugs = await attributeSlugs(selectorAttributes(actions), locale);
  const out: BoostTagRule[] = [];
  relevant.forEach((row, position) => {
    const action = actions[position] ?? {};
    (action.boosts ?? []).forEach((boost, index) => {
      out.push({
        tag: boostTag(row.id, 'boost', index),
        filter: selectorNode(boost.selector, slugs, decimals, now),
      });
    });
    (action.buries ?? []).forEach((bury, index) => {
      out.push({
        tag: boostTag(row.id, 'bury', index),
        filter: selectorNode(bury.selector, slugs, decimals, now),
      });
    });
  });
  return out;
}

/** The tags of the rules whose selector the document matches. */
export function boostTagsOf(
  doc: Record<string, unknown>,
  rules: readonly BoostTagRule[],
): string[] {
  return rules.filter((rule) => matchesFilter(rule.filter, doc)).map((rule) => rule.tag);
}

/** Category rules with boosts or buries that were active after `since`, or changed since then. */
export async function hasBoostTagRules(since: Date): Promise<boolean> {
  const t = schema.searchMerchandisingRule;
  const found = await db.execute(sql`
    select 1 from ${t}
    where ${t.trigger_type} = 'category'
      and ((${t.status} = 'active' and (${t.ends_at} is null or ${t.ends_at} > ${since})
          and (jsonb_array_length(coalesce(${t.actions} -> 'boosts', '[]'::jsonb)) > 0
            or jsonb_array_length(coalesce(${t.actions} -> 'buries', '[]'::jsonb)) > 0))
        or ${t.updated_at} >= ${since})
    limit 1`);
  return found.rows.length > 0;
}
