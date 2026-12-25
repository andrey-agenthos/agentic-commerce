import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  ApiError,
  encodePublicId,
  SEARCH_ERRORS,
  searchError,
  storefrontBrandGet,
  storefrontBrandProducts,
  storefrontCategoryGet,
  storefrontCategoryProducts,
  storefrontCategoryTree,
  storefrontCollectionGet,
  storefrontCollectionProducts,
  storefrontPageGet,
  storefrontProductGet,
  storefrontProductList,
  type BrowseResults,
  type EffectiveSearchSettings,
  type Facet,
  type productsFacets,
  type productsList,
  type productsSearch,
  type SearchHit as SearchHitOutput,
  type SearchPreviewDraftRule,
  type SearchPreviewOutput,
  type searchPreview,
  type SearchResults,
  type StorefrontProductSummary,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import { invoke } from '../gateway/invoke.js';
import { channelUrls, type EntityKind } from '../content/entity-urls.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { resolveStorefrontChannel, type StorefrontChannel } from '../storefront/channel.js';
import { fold } from './engine/analyzers.js';
import type {
  FacetRequest,
  FacetResult,
  FilterNode,
  FilterValue,
  QueryToken,
  SearchEngine,
  SearchHit as EngineHit,
  SearchRequest,
  SortClause,
} from './engine/contract.js';
import { effectiveSearchSettings } from './index-builder.js';
import { aliasOf } from './indexes.js';
import {
  boostTag,
  containsPhrase,
  DRAFT_RULE_ID,
  liveRules,
  localeMatches,
  matchesFilter,
  rawOf,
  selectorAttributes,
  selectorNode,
  type LiveRule,
  type RuleRow,
  type Trigger,
} from './merchandising.js';
import type { SearchSegments } from './ports.js';
import {
  isBotAgent,
  maskQuery,
  popularCandidates,
  truncateIp,
  userAgentFamily,
  type QueryLogWriter,
} from './query-log.js';
import { stopWordsFor } from './stop-words.js';
import { flattenCategories, type CategoryTreeNode } from './suggest.js';
import { normalizeQuery, rawId } from './support.js';

// F22 §8.3–§8.6 and §9.1.1/§9.1.2 (slice F22.5): `products.search` and `products.list` over the
// channel's live index. The pipeline: redirects (BR-F22-020), live merchandising rules
// (BR-F22-016), exact identifier lookup (BR-F22-013), stop words and synonyms (BR-F22-021/022),
// shopper filters and facets (§8.5, disjunctive for multi-select), ranking (§8.4: availability,
// merch boosts and buries), pins and the identifier hit (§8.6), then the page (BR-F22-014).
// `products.list` without a live index falls back to the owners' database listings (§8.12, E-03).
// F22.7: segment rules for the signed-in customer, and `search.preview` (the same pipeline at a
// chosen time, channel, locale, segments and with an unsaved rule, each hit with its §8.4 score).

export const MAX_QUERY_LENGTH = 512;
export const MAX_QUERY_TOKENS = 32;
export const MAX_SYNONYM_EXPANSIONS = 50;
/** §5.1.2: a synonym term has at most this many words. */
const MAX_SYNONYM_WORDS = 5;
/** BR-F22-017: pins apply to page positions up to this one. */
export const MAX_PIN_POSITION = 100;

/** Categories counted for a hierarchical category facet (the built-in engine's own cap). */
const MAX_TREE_CATEGORIES = 200;
const isTree = (facet: Facet) =>
  facet.source === 'category' && facet.type === 'term' && facet.hierarchical === true;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Filters sent as JSON text in a GET query; unreadable text is not logged. */
function safeJson(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}
const RETRY_AFTER_SECONDS = '5';

/** Labels of facet values, from the modules that own them (raw ids in, raw ids as keys). */
export interface SearchFacetLabels {
  brands(ids: readonly string[], locale: string): Promise<Map<string, string>>;
  /** Visible categories only; `path` holds the raw ids from the root to the category itself. */
  categories(
    ids: readonly string[],
    locale: string,
  ): Promise<Map<string, { name: string; path: string[] }>>;
  collections(ids: readonly string[], locale: string): Promise<Map<string, string>>;
  tags(ids: readonly string[]): Promise<Map<string, string>>;
  attributes(
    ids: readonly string[],
    locale: string,
  ): Promise<Map<string, { slug: string; name: string; display: string }>>;
  values(
    ids: readonly string[],
    locale: string,
  ): Promise<Map<string, { label: string; swatch: string | null; slug: string }>>;
  /** The raw ids of an attribute's values by slug (current or previous); unknown slugs are left out. */
  valueIdsBySlug(
    environmentId: string,
    attributeSlug: string,
    slugs: readonly string[],
    at: Date,
  ): Promise<string[]>;
}

export type StorefrontSearchPorts = {
  engine: () => SearchEngine;
  labels: SearchFacetLabels;
  now: () => Date;
  /** F22.7: F19 segment membership of the signed-in customer. */
  segments: Pick<SearchSegments, 'membershipOf'>;
  /** F22.7 `search.preview`: an unsaved rule validated as a rule (merch-rule.handlers.ts). */
  draftRule: (environmentId: string, input: SearchPreviewDraftRule, at: Date) => Promise<RuleRow>;
  /** F22.10: the query log; none, nothing is logged. */
  queryLog?: QueryLogWriter;
};

/** What a storefront answer leaves for its query log row (F22.10). */
type SearchTrace = {
  channel?: StorefrontChannel;
  /** The first answer had no hits (before the §8.7 fallbacks). */
  zero?: boolean;
  relaxed?: boolean;
  ruleIds?: string[];
  redirectId?: string;
  context?: { type: 'category' | 'collection' | 'brand'; id: string | null };
};

/** How one request runs: the storefront's own, or `search.preview`'s. */
type RunOptions = {
  /** The moment schedules and `published_at` are evaluated at. */
  at: Date;
  /** Raw ids of the person's segments. */
  segments: ReadonlySet<string>;
  draft: RuleRow | null;
  /** Hits carry `explain` (§9.2.1 `search.preview`). */
  explain: boolean;
  /** Redirect hits and `last_matched_at` are recorded (never in a preview). */
  record: boolean;
  /** Receives the rules of the last planned request. */
  onRules?: (rules: LiveRule[]) => void;
};

/** §8.4 explain of one hit (`search.preview`). */
type Explain = NonNullable<SearchPreviewOutput['hits'][number]['explain']>;

type Settings = EffectiveSearchSettings;

/** Levenshtein distance of two words (§8.7). */
export function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current.push(
        Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost),
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/**
 * §8.7 `suggested_category`: how much of a category's name the query covers, 0 to 1. Two words
 * match when they are equal, one edit apart (4+ letters), or share at least 4 letters at the start
 * that are 70 % of the longer one (inflected forms).
 */
export function categoryNameScore(query: string, name: string): number {
  const wordsOf = (text: string) =>
    fold(text)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 1);
  const close = (a: string, b: string) => {
    if (a === b) return true;
    const longer = Math.max(a.length, b.length);
    if (Math.min(a.length, b.length) < 4) return false;
    let shared = 0;
    while (shared < longer && a[shared] === b[shared]) shared += 1;
    return (shared >= 4 && shared / longer >= 0.7) || editDistance(a, b) <= 1;
  };
  const typed = wordsOf(query);
  const words = wordsOf(name);
  if (words.length === 0) return 0;
  return words.filter((word) => typed.some((entry) => close(entry, word))).length / words.length;
}

type Doc = Record<string, unknown>;
type SearchInput = z.output<(typeof productsSearch)['input']>;
type ListInput = z.output<(typeof productsList)['input']>;
type CommonInput = Omit<SearchInput, 'q'>;
type Facets = SearchResults['facets'];
type BrowseContext = BrowseResults['context'];

type LiveIndex = { alias: string; version: number; localeFallback: boolean };

const invalidFilter = (key: string) => searchError('SEARCH_INVALID_FILTER', `filters.${key}`);

/** `minor` units of a currency as a decimal string with its decimals. */
export function decimalOf(minor: number, decimals: number): string {
  const negative = minor < 0;
  const digits = String(Math.abs(Math.round(minor))).padStart(decimals + 1, '0');
  const whole = decimals === 0 ? digits : digits.slice(0, -decimals);
  const fraction = decimals === 0 ? '' : `.${digits.slice(-decimals)}`;
  return `${negative ? '-' : ''}${whole}${fraction}`;
}

/** A decimal amount (≤ the currency's decimals) in minor units; null when it is not one. */
export function minorOf(value: unknown, decimals: number): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
  if (typeof value !== 'string' || !/^\d{1,15}(\.\d+)?$/.test(value)) return null;
  const [whole = '0', fraction = ''] = value.split('.');
  if (fraction.length > decimals) return null;
  return Number(whole) * 10 ** decimals + Number(fraction.padEnd(decimals, '0') || '0');
}

const asString = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const asNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const asRecord = (value: unknown): Doc | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Doc) : null;
const asList = (value: unknown): Doc[] =>
  Array.isArray(value) ? value.map(asRecord).filter((entry): entry is Doc => entry !== null) : [];

/** The JSON object of a GET query parameter, or the object itself. */
function objectInput(value: unknown, field: string): Doc {
  if (value === undefined) return {};
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      const record = asRecord(parsed);
      if (record) return record;
    } catch {
      // falls through to INVALID
    }
    throw new ApiError({ code: 'INVALID', field });
  }
  return asRecord(value) ?? {};
}

function facetKeys(value: CommonInput['facets']): string[] | null {
  if (value === undefined) return null;
  if (Array.isArray(value)) return value;
  if (value.trim().startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed) && parsed.every((entry) => typeof entry === 'string')) {
        return parsed;
      }
    } catch {
      // falls through to INVALID
    }
    throw new ApiError({ code: 'INVALID', field: 'facets' });
  }
  return value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function encodeCursor(offset: number, version: number, hash: string): string {
  return Buffer.from(JSON.stringify({ o: offset, v: version, h: hash })).toString('base64url');
}

function decodeCursor(cursor: string, hash: string): number {
  try {
    const parsed = asRecord(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
    const offset = asNumber(parsed?.['o']);
    if (offset !== null && offset >= 0 && parsed?.['h'] === hash) return offset;
  } catch {
    // falls through
  }
  throw new ApiError({ code: 'INVALID', field: 'after' });
}

/**
 * F22.6 part 2 (§5.1.0.a): the attribute facets of a category's effective F08 `facet_config`, as
 * `storefront_category.get` returns it (each with `attribute_slug`), as settings facets.
 */
export function categoryAttributeFacets(
  entries: readonly Record<string, unknown>[],
  locale: string,
): Facet[] {
  const out: Facet[] = [];
  for (const entry of entries) {
    const slug = entry['attribute_slug'];
    const attribute = entry['attribute'];
    if (
      entry['type'] !== 'attribute' ||
      typeof slug !== 'string' ||
      typeof attribute !== 'string' ||
      !attribute.startsWith('atr_')
    ) {
      continue;
    }
    if (out.some((facet) => facet.key === slug)) continue;
    const display = entry['display'];
    const range = display === 'range_slider' || display === 'range_buckets';
    const labels = asRecord(entry['label_override']);
    const label = labels?.[locale] ?? labels?.[locale.split('-')[0] ?? ''];
    const maxValues = entry['max_visible_values'];
    out.push({
      key: slug,
      type: range ? 'range' : 'term',
      source: 'attribute',
      attribute_id: attribute,
      label: typeof label === 'string' ? label : null,
      ...(range
        ? { buckets: 'auto' as const, display: 'slider' as const }
        : {
            multi_select: display !== 'radio',
            display: display === 'swatch' ? ('swatch' as const) : ('list' as const),
            ...(typeof maxValues === 'number' && maxValues >= 1 && maxValues <= 200
              ? { max_values: Math.floor(maxValues) }
              : {}),
          }),
    });
  }
  return out;
}

type CategoryNode = { name: string; path: readonly string[] };
type TreeValue = { value: string; count: number; parent: string | null; depth: number };

/**
 * §8.5 hierarchical category facet: the counted categories as a tree in reading order (a parent
 * before its children, siblings in the engine's order, at most `maxValues` per parent). The top
 * level is always listed; children only below an opened category: a selected one, an ancestor of
 * a selected one, or the browsed one (`root`), whose subtree is then the whole tree. Raw ids.
 */
export function categoryTreeValues(input: {
  counts: readonly { id: string; count: number }[];
  nodes: ReadonlyMap<string, CategoryNode>;
  selected: readonly string[];
  root: string | null;
  maxValues: number;
}): TreeValue[] {
  const { nodes, root } = input;
  const listed = input.counts.filter(({ id }) => {
    const path = nodes.get(id)?.path;
    return path !== undefined && (root === null || (id !== root && path.includes(root)));
  });
  const ids = new Set(listed.map((entry) => entry.id));
  // A hidden category is not listed; its children belong to the nearest listed ancestor.
  const parentOf = (id: string) =>
    nodes
      .get(id)
      ?.path.slice(0, -1)
      .findLast((ancestor) => ids.has(ancestor)) ?? null;
  const opened = new Set(input.selected.flatMap((id) => nodes.get(id)?.path ?? []));
  const children = new Map<string | null, { id: string; count: number }[]>();
  for (const entry of listed) {
    const parent = parentOf(entry.id);
    children.set(parent, [...(children.get(parent) ?? []), entry]);
  }
  const out: TreeValue[] = [];
  const visit = (parent: string | null, depth: number) => {
    const siblings = children.get(parent) ?? [];
    siblings.forEach((entry, index) => {
      if (index >= input.maxValues && !opened.has(entry.id)) return;
      out.push({ value: entry.id, count: entry.count, parent, depth });
      if (opened.has(entry.id)) visit(entry.id, depth + 1);
    });
  };
  visit(null, 0);
  return out;
}

const and = (nodes: FilterNode[]): FilterNode | undefined =>
  nodes.length === 0 ? undefined : nodes.length === 1 ? nodes[0] : { and: nodes };

export function storefrontSearchHandlers(
  handlers: OperationHandlers,
  ports: StorefrontSearchPorts,
) {
  // ---------------------------------------------------------------------------------------------
  // Index, settings and rules

  async function liveIndex(environmentId: string, channel: StorefrontChannel) {
    const rows = await db
      .select({
        locale: schema.searchIndex.locale,
        version: schema.searchIndex.index_version,
      })
      .from(schema.searchIndex)
      .where(
        sql`${schema.searchIndex.channel_id} = ${channel.id} and ${schema.searchIndex.status} = 'live'`,
      );
    const own = rows.find((row) => row.locale === channel.locale);
    const fallback = rows.find((row) => row.locale === channel.defaultLocale);
    const row = own ?? fallback;
    if (!row?.locale) return null;
    return {
      alias: aliasOf(environmentId, channel.id, row.locale),
      version: row.version,
      localeFallback: own === undefined,
    } satisfies LiveIndex;
  }

  function unavailable(): ApiError {
    const entry = SEARCH_ERRORS.SEARCH_UNAVAILABLE;
    return new ApiError(
      { code: 'SEARCH_UNAVAILABLE', message: entry.message.source, messageKey: entry.message.key },
      {
        status: 503,
        headers: { 'Retry-After': RETRY_AFTER_SECONDS },
      },
    );
  }

  /** The rules of a request (BR-F22-016); the storefront records when they matched. */
  async function rulesOf(channel: StorefrontChannel, trigger: Trigger, options: RunOptions) {
    const rules = await liveRules({
      channelId: channel.id,
      locale: channel.locale,
      trigger,
      at: options.at,
      segments: options.segments,
      draft: options.draft,
    });
    const saved = rules.filter((rule) => !rule.draft);
    if (options.record && saved.length > 0) {
      await db
        .update(schema.searchMerchandisingRule)
        .set({ last_matched_at: options.at })
        .where(
          sql`${schema.searchMerchandisingRule.id} = any(${sql.param(saved.map((rule) => rule.id))}::uuid[])`,
        );
    }
    options.onRules?.(rules);
    return rules;
  }

  // ---------------------------------------------------------------------------------------------
  // Query understanding

  /** BR-F22-022 / BR-F22-021: tokens without stop words, each with its synonyms (depth 1). */
  async function tokensOf(query: string, channel: StorefrontChannel, settings: Settings) {
    let words = query
      .split(' ')
      .filter((word) => fold(word).length > 0)
      .slice(0, MAX_QUERY_TOKENS);
    const stop = query.includes('"')
      ? new Set<string>()
      : stopWordsFor(channel.locale, settings.stop_words);
    const withoutStopWords = (list: string[]) => {
      const kept = list.filter((word) => !stop.has(fold(word)));
      return kept.length > 0 ? kept : list;
    };
    words = withoutStopWords(words);
    words = words.map((word) => word.replaceAll('"', '')).filter((word) => word.length > 0);
    if (words.length === 0) return [];
    const synonyms = await db
      .select({
        type: schema.searchSynonym.type,
        locale: schema.searchSynonym.locale,
        terms: schema.searchSynonym.terms,
        input_terms: schema.searchSynonym.input_terms,
        synonyms: schema.searchSynonym.synonyms,
      })
      .from(schema.searchSynonym)
      .where(sql`${schema.searchSynonym.is_enabled}`);
    const relevant = synonyms.filter(
      (row) => row.locale === null || localeMatches([row.locale], channel.locale),
    );
    let budget = MAX_SYNONYM_EXPANSIONS;
    // A term of several words (at most 5) matches as a run of the query's words, both without
    // stop words.
    const keyOf = (term: string) => withoutStopWords(term.split(' ')).map(fold).join(' ');
    const longest = Math.min(
      MAX_SYNONYM_WORDS,
      Math.max(
        1,
        ...relevant.flatMap((row) =>
          [...(row.terms ?? []), ...(row.input_terms ?? [])].map((term) => term.split(' ').length),
        ),
      ),
    );
    const expansionsOf = (folded: string): string[] => {
      const out = new Set<string>();
      for (const row of relevant) {
        if (row.type === 'equivalent') {
          const terms = row.terms ?? [];
          if (terms.some((term) => keyOf(term) === folded)) terms.forEach((term) => out.add(term));
        } else if ((row.input_terms ?? []).some((term) => keyOf(term) === folded)) {
          (row.synonyms ?? []).forEach((term) => out.add(term));
        }
      }
      return [...out].filter((term) => fold(term) !== folded);
    };
    const tokens: QueryToken[] = [];
    for (let at = 0; at < words.length;) {
      let size = Math.min(longest, words.length - at);
      let text = words.slice(at, at + size).join(' ');
      let found = expansionsOf(fold(text));
      while (found.length === 0 && size > 1) {
        size -= 1;
        text = words.slice(at, at + size).join(' ');
        found = expansionsOf(fold(text));
      }
      const expansions = found.slice(0, budget);
      budget -= expansions.length;
      tokens.push({ text, expansions });
      at += size;
    }
    return tokens;
  }

  // ---------------------------------------------------------------------------------------------
  // Filters and facets

  function facetPath(facet: Facet, slugs: Map<string, string>): string | null {
    switch (facet.source) {
      case 'price':
        return 'discounted_price_min';
      case 'brand':
        return 'brand.id';
      case 'category':
        return 'categories.path_ids';
      case 'collection':
        return 'collections.id';
      case 'tag':
        return 'tags.id';
      case 'availability':
        return facet.type === 'boolean' ? 'in_stock' : 'availability';
      case 'rating':
        return 'rating_avg';
      case 'on_sale':
        return 'on_sale';
      case 'attribute': {
        const slug = facet.attribute_id ? slugs.get(facet.attribute_id) : undefined;
        if (!slug) return null;
        return facet.type === 'range' ? `attributes.${slug}.numeric` : `attributes.${slug}.ids`;
      }
      case 'new_arrival':
        return null;
    }
  }

  /** `variants.` scoped filters (BR-F22-010) for variant-level attribute facets. */
  function scoped(facet: Facet, node: FilterNode): FilterNode {
    if (facet.source === 'attribute' && facet.variant_level === true) {
      return { nested: { path: 'variants', filter: node } };
    }
    return node;
  }

  function variantPath(path: string): string {
    return path.replace(/^attributes\./, 'attributes.');
  }

  /** The shopper's filter value of one facet as a filter node (§9.1.1 `filters`). */
  function facetFilter(
    facet: Facet,
    path: string,
    value: unknown,
    channel: StorefrontChannel,
    now: Date,
    settings: Settings,
  ): { node: FilterNode; values: string[] } {
    if (facet.type === 'boolean') {
      if (value !== true && value !== 'true') throw invalidFilter(facet.key);
      if (facet.source === 'new_arrival') {
        const since = new Date(
          now.getTime() - settings.ranking.new_arrival_days * 86_400_000,
        ).toISOString();
        return { node: { range: { path: 'published_at', gte: since } }, values: ['true'] };
      }
      return { node: { term: { path, value: true } }, values: ['true'] };
    }
    if (facet.type === 'range') {
      const bounds = asRecord(value);
      if (!bounds) throw invalidFilter(facet.key);
      const decimals = facet.source === 'price' ? channel.decimals : 6;
      const parse = (raw: unknown) => {
        if (raw === undefined || raw === null) return null;
        const parsed = minorOf(raw, decimals);
        if (parsed === null) throw invalidFilter(facet.key);
        return facet.source === 'price' ? parsed : parsed / 10 ** decimals;
      };
      const min = parse(bounds['min']);
      const max = parse(bounds['max']);
      if (min !== null && max !== null && min > max) throw invalidFilter(facet.key);
      const range: { path: string; gte?: number; lte?: number } = { path };
      if (min !== null) range.gte = min;
      if (max !== null) range.lte = max;
      const node = scoped(facet, { range });
      return {
        node,
        values: [
          min === null ? '' : String(bounds['min']),
          max === null ? '' : String(bounds['max']),
        ],
      };
    }
    const list = Array.isArray(value) ? value : [value];
    if (list.length === 0 || list.length > 100) throw invalidFilter(facet.key);
    const values = list.map((entry) => {
      if (typeof entry !== 'string' && typeof entry !== 'number' && typeof entry !== 'boolean') {
        throw invalidFilter(facet.key);
      }
      return entry;
    });
    const inner = facet.variant_level === true ? variantPath(path) : path;
    return {
      node: scoped(facet, { terms: { path: inner, values } }),
      values: values.map(String),
    };
  }

  const BUILT_IN: Record<string, string> = {
    category_ids: 'categories.path_ids',
    collection_ids: 'collections.id',
    brand_ids: 'brand.id',
    product_type_ids: 'product_type_id',
    tag_ids: 'tags.id',
    ids: 'id',
  };

  // ---------------------------------------------------------------------------------------------
  // The query

  type Plan = {
    environmentId: string;
    channel: StorefrontChannel;
    settings: Settings;
    index: LiveIndex;
    tokens: QueryToken[];
    identifier: string | null;
    request: Omit<SearchRequest, 'offset' | 'limit'>;
    facetDefs: {
      facet: Facet;
      path: string;
      label: string | null;
      display: string | null;
      attributeSlug: string | null;
    }[];
    selected: Map<string, string[]>;
    activeFilters: { facet: Facet | null; key: string; values: string[] }[];
    rules: LiveRule[];
    /** The rules' boosts and buries by their selectors (for explain), under relevance only. */
    merch: { rule: LiveRule; action: 'boost' | 'bury'; factor: number; filter: FilterNode }[];
    explain: boolean;
    /** The filter a pin must pass: `request.filter` without the browse context. */
    pinFilter: FilterNode | undefined;
    /** A browse context (category, collection, brand) narrows the organic results. */
    contextual: boolean;
    /** The browsed category (raw id): the root of a hierarchical category facet. */
    categoryRoot: string | null;
    sort: string;
    relevance: boolean;
    page: number;
    perPage: number;
    offset: number;
    hash: string;
    includeVariants: 'none' | 'matching' | 'all';
    variantFilters: boolean;
  };

  async function plan(
    input: CommonInput,
    context: OperationContext,
    channel: StorefrontChannel,
    index: LiveIndex,
    query: string,
    trigger: Trigger,
    base: FilterNode[],
    hiddenFacets: readonly string[],
    options: RunOptions,
    contextFilters: FilterNode[] = [],
    categoryFacets: readonly Facet[] = [],
  ): Promise<Plan> {
    const now = options.at;
    const settings = (await effectiveSearchSettings(channel.id)) as Settings;
    const browse = query.length === 0;
    // F22.6 part 2: a category's own attribute facets besides the settings' ones.
    const allFacets: Facet[] = [...settings.facets];
    for (const facet of categoryFacets) {
      const taken = allFacets.some(
        (other) =>
          other.key === facet.key ||
          (other.attribute_id !== undefined && other.attribute_id === facet.attribute_id),
      );
      if (!taken) allFacets.push(facet);
    }

    // Rules first: their filters, hides, boosts and sort feed the request.
    const rules = await rulesOf(channel, trigger, options);

    // Attribute slugs of the facets and selectors.
    const attributeIds = new Set<string>(selectorAttributes(rules.map((rule) => rule.actions)));
    for (const facet of allFacets) {
      const raw = facet.attribute_id ? rawOf('atr', facet.attribute_id) : null;
      if (raw) attributeIds.add(raw);
    }
    const attributes = await ports.labels.attributes([...attributeIds], channel.locale);
    const slugs = new Map<string, string>();
    for (const [id, info] of attributes) {
      slugs.set(id, info.slug);
      slugs.set(encodePublicId('atr', id), info.slug);
    }

    // Facet definitions (§8.5): the settings' facets, without those the category hides, the
    // subset the client asked for.
    const asked = facetKeys(input.facets);
    const facetDefs = allFacets
      .filter((facet) => !hiddenFacets.includes(facet.key))
      .filter((facet) => asked === null || asked.includes(facet.key))
      .flatMap((facet) => {
        const path = facetPath(facet, slugs);
        if (path === null && facet.source !== 'new_arrival') return [];
        const info = facet.attribute_id
          ? attributes.get(rawOf('atr', facet.attribute_id) ?? '')
          : undefined;
        return [
          {
            facet,
            path: path ?? 'published_at',
            label: facet.label ?? info?.name ?? null,
            display: facet.display ?? info?.display ?? null,
            attributeSlug: info?.slug ?? null,
          },
        ];
      });

    // An attribute term filter takes value slugs as well as ids (F22.6 part 2).
    const valueIdsOf = async (facet: Facet, value: unknown): Promise<unknown> => {
      if (facet.source !== 'attribute' || facet.type !== 'term' || !context.environment) {
        return value;
      }
      const slug = facet.attribute_id ? slugs.get(facet.attribute_id) : undefined;
      const list: unknown[] = Array.isArray(value) ? value : [value];
      const tokens = list.filter(
        (entry): entry is string => typeof entry === 'string' && !entry.startsWith('atv_'),
      );
      if (!slug || tokens.length === 0 || tokens.length > 100) return value;
      const ids = await ports.labels.valueIdsBySlug(context.environment.id, slug, tokens, now);
      return [
        ...list.filter((entry) => typeof entry !== 'string' || !tokens.includes(entry)),
        ...ids.map((id) => encodePublicId('atv', id)),
        ...(ids.length === 0 ? tokens : []),
      ];
    };

    // Shopper filters, then the rules' facet filters.
    const filters = objectInput(input.filters, 'filters');
    const always: FilterNode[] = [...base];
    const facetFilters: Record<string, FilterNode> = {};
    const selected = new Map<string, string[]>();
    const activeFilters: Plan['activeFilters'] = [];
    let variantFilters = false;
    const applyFacet = (facet: Facet, value: unknown) => {
      const path = facetPath(facet, slugs) ?? 'published_at';
      const { node, values } = facetFilter(facet, path, value, channel, now, settings);
      if (facet.variant_level === true) variantFilters = true;
      const existing = facetFilters[facet.key] ?? (facet.multi_select ? undefined : undefined);
      if (facet.multi_select === true) {
        facetFilters[facet.key] = existing ? { and: [existing, node] } : node;
      } else {
        always.push(node);
      }
      selected.set(facet.key, [...(selected.get(facet.key) ?? []), ...values]);
      activeFilters.push({ facet, key: facet.key, values });
    };
    for (const [key, value] of Object.entries(filters)) {
      const builtIn = BUILT_IN[key];
      if (builtIn) {
        const list = Array.isArray(value) ? value : [value];
        if (list.length === 0 || list.some((entry) => typeof entry !== 'string')) {
          throw invalidFilter(key);
        }
        always.push({ terms: { path: builtIn, values: list as string[] } });
        activeFilters.push({ facet: null, key, values: list as string[] });
        continue;
      }
      if (key === 'purchasable_only') {
        if (value === true || value === 'true') {
          always.push({ term: { path: 'in_stock', value: true } });
          activeFilters.push({ facet: null, key, values: ['true'] });
        } else if (value !== false && value !== 'false') {
          throw invalidFilter(key);
        }
        continue;
      }
      const facet = allFacets.find((candidate) => candidate.key === key);
      if (!facet) throw invalidFilter(key);
      applyFacet(facet, await valueIdsOf(facet, value));
    }
    for (const rule of rules) {
      for (const filter of rule.actions.filters ?? []) {
        const facet = allFacets.find((candidate) => candidate.key === filter.facet_key);
        if (!facet) continue;
        const path = facetPath(facet, slugs);
        if (path === null) continue;
        always.push(scoped(facet, { terms: { path, values: filter.values } }));
      }
    }

    // Sort: the request's, the first rule's, the settings' default (BR-F22-023 for empty q).
    const ruleSort = rules.find((rule) => rule.actions.sort)?.actions.sort ?? null;
    const sort =
      input.sort ??
      ruleSort ??
      (browse ? settings.sort_options.browse_default : settings.sort_options.search_default);
    if (input.sort !== undefined && !settings.sort_options.enabled.includes(input.sort)) {
      throw searchError('SEARCH_INVALID_SORT', 'sort');
    }
    const relevance = sort === 'relevance' || sort === 'featured';
    const sortClauses: SortClause[] = [];
    const outOfStock = settings.ranking.out_of_stock;
    if (outOfStock === 'bottom' || (outOfStock === 'demote' && !relevance)) {
      sortClauses.push({ path: 'in_stock', direction: 'desc' });
    }
    switch (sort) {
      case 'price_asc':
        sortClauses.push({ path: 'discounted_price_min', direction: 'asc' });
        break;
      case 'price_desc':
        sortClauses.push({ path: 'discounted_price_max', direction: 'desc' });
        break;
      case 'newest':
        sortClauses.push({ path: 'published_at', direction: 'desc' });
        break;
      case 'best_selling':
        sortClauses.push({ path: 'units_30d', direction: 'desc' });
        break;
      case 'rating':
        sortClauses.push({ path: 'rating_avg', direction: 'desc' });
        sortClauses.push({ path: 'rating_count', direction: 'desc' });
        break;
      case 'name_asc':
        sortClauses.push({ path: 'name', direction: 'asc' });
        break;
      case 'name_desc':
        sortClauses.push({ path: 'name', direction: 'desc' });
        break;
      case 'discount':
        sortClauses.push({ path: 'discount_percent', direction: 'desc' });
        sortClauses.push({ path: 'published_at', direction: 'desc' });
        break;
      case 'relevance':
      case 'featured':
        sortClauses.push({ relevance: true });
        sortClauses.push({ path: 'search_boost', direction: 'desc' });
        sortClauses.push({ path: 'popularity', direction: 'desc' });
        sortClauses.push({ path: 'published_at', direction: 'desc' });
    }

    // Ranking multipliers (§8.4): availability, merch boosts and buries (relevance only).
    const boosts: NonNullable<SearchRequest['boosts']> = [];
    if (outOfStock === 'demote' && relevance) {
      boosts.push({
        filter: { term: { path: 'in_stock', value: false } },
        factor: settings.ranking.out_of_stock_factor,
        kind: 'ranking',
      });
    }
    if (outOfStock === 'hide') always.push({ term: { path: 'in_stock', value: true } });
    const merch: Plan['merch'] = [];
    if (relevance) {
      // §8.6: an engine without query-time selector boosts gets the category rules' boosts and
      // buries as their materialized `boost_tags`.
      const tagged = !ports.engine().capabilities().query_time_boosts;
      for (const rule of rules) {
        const entries = [
          ...(rule.actions.boosts ?? []).map((entry, index) => ({
            entry,
            index,
            action: 'boost' as const,
          })),
          ...(rule.actions.buries ?? []).map((entry, index) => ({
            entry,
            index,
            action: 'bury' as const,
          })),
        ];
        for (const { entry, index, action } of entries) {
          const filter = selectorNode(entry.selector, slugs, channel.decimals, now);
          merch.push({ rule, action, factor: entry.factor, filter });
          boosts.push({
            filter:
              tagged && rule.trigger === 'category' && !rule.draft
                ? { term: { path: 'boost_tags', value: boostTag(rule.id, action, index) } }
                : filter,
            factor: entry.factor,
            kind: 'merch',
          });
        }
      }
    }
    const exclusions = rules.flatMap((rule) =>
      (rule.actions.hides ?? []).map((hide) =>
        selectorNode(hide.selector, slugs, channel.decimals, now),
      ),
    );

    // Pages (BR-F22-014).
    const pagination = settings.pagination;
    const perPage = input.per_page ?? pagination.default_per_page;
    if (perPage > pagination.max_per_page)
      throw new ApiError({ code: 'INVALID', field: 'per_page' });
    const hash = createHash('sha256')
      .update(JSON.stringify({ query, filters, sort, trigger }))
      .digest('base64url')
      .slice(0, 16);
    const offset = input.after
      ? decodeCursor(input.after, hash)
      : ((input.page ?? 1) - 1) * perPage;
    const page = Math.floor(offset / perPage) + 1;
    if (offset + perPage > pagination.max_result_window) {
      throw searchError('SEARCH_RESULT_WINDOW_EXCEEDED', input.after ? 'after' : 'page');
    }

    const tokens = browse ? [] : await tokensOf(query, channel, settings);
    const stripped = query.trim();
    const identifier = !browse && !/\s/.test(stripped) && stripped.length >= 3 ? stripped : null;
    const facetRequests: FacetRequest[] = facetDefs.flatMap(({ facet, path }): FacetRequest[] => {
      if (facet.source === 'new_arrival') return [];
      if (facet.type === 'term') {
        return [
          {
            key: facet.key,
            type: 'terms' as const,
            path: facet.variant_level === true ? path : path,
            // A tree needs every level: it is cut per parent once built.
            size: isTree(facet) ? MAX_TREE_CATEGORIES : Math.min(facet.max_values ?? 20, 100),
            selected: selected.get(facet.key) ?? [],
            order: facet.sort === 'alpha' ? ('alpha' as const) : ('count' as const),
          },
        ];
      }
      if (facet.type === 'range') {
        const buckets =
          facet.buckets === undefined || facet.buckets === 'auto' || facet.buckets === 'none'
            ? facet.buckets === 'none'
              ? []
              : ('auto' as const)
            : facet.source === 'price'
              ? facet.buckets.map((value) => value * 10 ** channel.decimals)
              : facet.buckets;
        return [
          {
            key: facet.key,
            type: 'range' as const,
            path,
            buckets,
            mode: facet.mode === 'at_least' ? ('at_least' as const) : ('between' as const),
          },
        ];
      }
      return [{ key: facet.key, type: 'boolean' as const, path }];
    });

    const filter = and([...always, ...contextFilters]);
    return {
      environmentId: context.environment?.id ?? '',
      channel,
      settings,
      index,
      tokens,
      identifier,
      request: {
        tokens,
        ...(filter ? { filter } : {}),
        facet_filters: facetFilters,
        exclusions,
        boosts,
        facets: facetRequests,
        sort: sortClauses,
        typo: {
          enabled: settings.typo_tolerance.enabled,
          min_word_length_one_typo: settings.typo_tolerance.min_word_length_one_typo,
          min_word_length_two_typos: settings.typo_tolerance.min_word_length_two_typos,
        },
        ...(identifier ? { identifier } : {}),
        ...(options.explain ? { explain: true } : {}),
      },
      facetDefs,
      selected,
      activeFilters,
      rules,
      merch,
      explain: options.explain,
      pinFilter: and(always),
      contextual: contextFilters.length > 0,
      categoryRoot: trigger.kind === 'browse' ? (trigger.category?.id ?? null) : null,
      sort,
      relevance,
      page,
      perPage,
      offset,
      hash,
      includeVariants: input.include_variants ?? 'matching',
      variantFilters,
    };
  }

  type Ranked = {
    doc: Doc;
    matched: string[];
    highlights: Record<string, string>;
    matchType: SearchHitOutput['match_type'];
    pinned: boolean;
    /** The engine's hit of the organic result (score, explain); null for an inserted one. */
    hit: EngineHit | null;
    /** The rule whose pin placed it. */
    pinRule: LiveRule | null;
  };

  async function run(plan: Plan, browse: boolean) {
    const engine = ports.engine();
    const { request, offset, perPage } = plan;
    // Pins and the identifier hit reorder the top of the list: fetch from the start then.
    // §8.6: rules in order; an earlier rule wins a position or a product (BR-F22-016).
    const pins: { id: string; position: number; rule: LiveRule }[] = [];
    for (const rule of plan.rules) {
      for (const pin of rule.actions.pins ?? []) {
        if (pin.position > MAX_PIN_POSITION) continue;
        if (pins.some((entry) => entry.position === pin.position || entry.id === pin.product_id))
          continue;
        pins.push({ id: pin.product_id, position: pin.position, rule });
      }
    }
    const identifierHits =
      plan.identifier === null
        ? []
        : await engine.lookupIdentifier(plan.index.alias, plan.identifier);
    const reorder = pins.length > 0 || identifierHits.length > 0;
    const windowStart = reorder ? 0 : offset;
    const windowSize = reorder ? offset + perPage : perPage;
    let result;
    try {
      result = await engine.query(plan.index.alias, {
        ...request,
        offset: windowStart,
        limit: windowSize,
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw unavailable();
    }
    let ranked: Ranked[] = result.hits.map((hit) => ({
      doc: hit.source ?? {},
      matched: hit.matched_variant_ids,
      highlights: hit.highlights,
      matchType: browse ? 'browse' : 'text',
      pinned: false,
      hit,
      pinRule: null,
    }));
    const organicHits = new Map(result.hits.map((hit) => [hit.id, hit]));
    let total = result.total;

    // Pins and identifier hits must pass the filters (BR-F22-017, BR-F22-001).
    const candidates = [
      ...new Set([...pins.map((pin) => pin.id), ...identifierHits.map((hit) => hit.product_id)]),
    ];
    if (candidates.length > 0) {
      // A pin needs the shopper's filters and visibility, not the browse context (a pin is
      // explicit merchandising, like a pin that does not match the text).
      const onlyCandidates: FilterNode = {
        and: [
          ...(plan.pinFilter ? [plan.pinFilter] : []),
          { terms: { path: 'id', values: candidates } },
        ],
      };
      const organicCandidates: FilterNode = {
        and: [
          ...(request.filter ? [request.filter] : []),
          { terms: { path: 'id', values: candidates } },
        ],
      };
      const passing = await engine.query(plan.index.alias, {
        tokens: [],
        ...(request.facet_filters ? { facet_filters: request.facet_filters } : {}),
        ...(request.exclusions ? { exclusions: request.exclusions } : {}),
        sort: [{ relevance: true }],
        filter: onlyCandidates,
        offset: 0,
        limit: candidates.length,
      });
      const docs = new Map(passing.hits.map((hit) => [hit.id, hit]));
      // Pinned products not in the organic set add to the total.
      const organicIds = new Set(ranked.map((entry) => String(entry.doc['id'])));
      const organicMatches =
        plan.tokens.length === 0 && !plan.contextual
          ? passing.hits
          : (
              await engine.query(plan.index.alias, {
                ...request,
                facets: [],
                filter: organicCandidates,
                offset: 0,
                limit: candidates.length,
              })
            ).hits;
      const textMatches = new Set(organicMatches.map((hit) => hit.id));
      for (const hit of organicMatches) {
        if (!organicHits.has(hit.id) && hit.explain) organicHits.set(hit.id, hit);
      }
      const placed = pins.filter((pin) => docs.has(pin.id)).sort((a, b) => a.position - b.position);
      ranked = ranked.filter((entry) => !placed.some((pin) => pin.id === entry.doc['id']));
      for (const pin of placed) {
        const hit = docs.get(pin.id);
        if (!hit || pin.position - 1 > ranked.length) continue;
        if (!textMatches.has(pin.id) && !organicIds.has(pin.id)) total += 1;
        ranked.splice(pin.position - 1, 0, {
          doc: hit.source ?? {},
          matched: hit.matched_variant_ids,
          highlights: {},
          matchType: 'pinned',
          pinned: true,
          hit: organicHits.get(pin.id) ?? null,
          pinRule: pin.rule,
        });
      }
      // BR-F22-013: the identifier hit goes to position 1, above pins.
      const exact = identifierHits.find((hit) => docs.has(hit.product_id));
      if (exact) {
        const hit = docs.get(exact.product_id);
        ranked = ranked.filter((entry) => entry.doc['id'] !== exact.product_id);
        if (!organicIds.has(exact.product_id) && !textMatches.has(exact.product_id)) total += 1;
        ranked.unshift({
          doc: hit?.source ?? {},
          matched: exact.variant_id ? [exact.variant_id] : [],
          highlights: {},
          matchType: 'exact_identifier',
          pinned: false,
          hit: organicHits.get(exact.product_id) ?? null,
          pinRule: null,
        });
      }
      ranked = ranked.slice(offset, offset + perPage);
    }
    return { ranked, total, facets: result.facets };
  }

  // ---------------------------------------------------------------------------------------------
  // Presenting

  function money(minor: unknown, channel: StorefrontChannel) {
    const value = asNumber(minor);
    return value === null
      ? null
      : { amount: decimalOf(value, channel.decimals), currency: channel.currency };
  }

  /** §8.4 for one hit, as `search.preview` shows it. */
  function explainOf(entry: Ranked, plan: Plan): Explain {
    const doc = entry.doc;
    const browse = plan.tokens.length === 0;
    const textScore = entry.hit?.explain?.text_score ?? (browse ? 1 : 0);
    const textMax = entry.hit?.explain?.text_max ?? 0;
    const matching = plan.relevance
      ? plan.merch.filter((source) => matchesFilter(source.filter, doc))
      : [];
    const product = matching.reduce((total, source) => total * source.factor, 1);
    const demoted =
      plan.relevance &&
      plan.settings.ranking.out_of_stock === 'demote' &&
      doc['in_stock'] === false;
    const ruleRef = (rule: LiveRule) => ({
      rule_id: rule.draft && rule.id === DRAFT_RULE_ID ? null : encodePublicId('smr', rule.id),
      name: rule.name,
      draft: rule.draft,
    });
    return {
      text_score: textScore,
      text_norm: browse ? 1 : textMax > 0 ? textScore / textMax : 0,
      merch_mult: Math.min(10, Math.max(0.01, product)),
      personal: 0,
      avail_mult: demoted ? plan.settings.ranking.out_of_stock_factor : 1,
      popularity: asNumber(doc['popularity']) ?? 0,
      final_score: entry.hit?.score ?? 0,
      applied_rules: [
        ...(entry.pinRule
          ? [{ ...ruleRef(entry.pinRule), action: 'pin' as const, factor: null }]
          : []),
        ...matching.map((source) => ({
          ...ruleRef(source.rule),
          action: source.action,
          factor: source.factor,
        })),
      ],
      matched_fields: entry.hit?.explain?.matched_fields ?? [],
    };
  }

  function hitOf(
    entry: Ranked,
    position: number,
    plan: Plan,
  ): SearchHitOutput & { explain?: Explain } {
    const { doc, channel } = { doc: entry.doc, channel: plan.channel };
    const brand = asRecord(doc['brand']);
    const categories = asList(doc['categories']);
    const primaryId = asString(doc['primary_category_id']);
    const primary = categories.find((category) => category['id'] === primaryId) ?? null;
    const variants = asList(doc['variants']);
    const chosen =
      plan.includeVariants === 'all'
        ? variants
        : plan.includeVariants === 'matching' &&
            (plan.variantFilters || entry.matchType === 'exact_identifier')
          ? variants.filter((variant) => entry.matched.includes(String(variant['id'])))
          : [];
    const availability = asString(doc['availability']) ?? 'in_stock';
    return {
      id: String(doc['id']),
      slug: asString(doc['slug']) ?? '',
      name: asString(doc['name']) ?? '',
      brand: brand
        ? {
            id: String(brand['id']),
            name: asString(brand['name']) ?? '',
            slug: asString(brand['slug']) ?? '',
          }
        : null,
      primary_category: primary
        ? {
            id: String(primary['id']),
            name: asString(primary['name']) ?? '',
            slug: asString(primary['slug']) ?? '',
          }
        : null,
      thumbnail: null,
      price: { min: money(doc['price_min'], channel), max: money(doc['price_max'], channel) },
      discounted_price: {
        min: money(doc['discounted_price_min'], channel),
        max: money(doc['discounted_price_max'], channel),
      },
      compare_at_min: money(doc['compare_at_min'], channel),
      on_sale: doc['on_sale'] === true,
      availability: (['in_stock', 'low_stock', 'out_of_stock', 'preorder', 'backorder'].includes(
        availability,
      )
        ? availability
        : 'in_stock') as SearchHitOutput['availability'],
      rating: { average: asNumber(doc['rating_avg']), count: asNumber(doc['rating_count']) ?? 0 },
      matched_variants: chosen.map((variant) => ({
        id: String(variant['id']),
        sku: asString(variant['sku']),
        name: asString(variant['name']),
        price: money(variant['discounted_price'] ?? variant['price'], channel),
        availability: asString(variant['availability']) ?? 'in_stock',
      })),
      position,
      match_type: entry.matchType,
      pinned: entry.pinned,
      highlights: entry.highlights,
      ...(plan.explain ? { explain: explainOf(entry, plan) } : {}),
    };
  }

  async function facetsOf(plan: Plan, results: FacetResult[]): Promise<Facets> {
    const { channel } = plan;
    // Labels of term values, by the module that owns them.
    const idsBy = new Map<string, Set<string>>();
    const want = (kind: string, prefix: string, value: FilterValue) => {
      const raw = typeof value === 'string' ? rawOf(prefix, value) : null;
      if (!raw) return;
      const set = idsBy.get(kind) ?? new Set<string>();
      set.add(raw);
      idsBy.set(kind, set);
    };
    const kinds: Record<string, [string, string]> = {
      brand: ['brand', 'brd'],
      category: ['category', 'cat'],
      collection: ['collection', 'col'],
      tag: ['tag', 'tag'],
      attribute: ['value', 'atv'],
    };
    for (const result of results) {
      if (result.type !== 'terms') continue;
      const def = plan.facetDefs.find((entry) => entry.facet.key === result.key);
      const kind = def ? kinds[def.facet.source] : undefined;
      if (!kind) continue;
      for (const value of result.values) want(kind[0], kind[1], value.value);
    }
    const ids = (kind: string) => [...(idsBy.get(kind) ?? [])];
    const [brands, categories, collections, tags, values] = await Promise.all([
      ports.labels.brands(ids('brand'), channel.locale),
      ports.labels.categories(ids('category'), channel.locale),
      ports.labels.collections(ids('collection'), channel.locale),
      ports.labels.tags(ids('tag')),
      ports.labels.values(ids('value'), channel.locale),
    ]);
    const labelOf = (
      source: string,
      value: FilterValue,
    ): { label: string; swatch: string | null; slug: string | null } => {
      const text = String(value);
      const lookups: Record<string, [string, Map<string, string>]> = {
        brand: ['brd', brands],
        category: ['cat', new Map([...categories].map(([id, node]) => [id, node.name]))],
        collection: ['col', collections],
        tag: ['tag', tags],
      };
      const lookup = lookups[source];
      if (lookup)
        return {
          label: lookup[1].get(rawOf(lookup[0], text) ?? '') ?? text,
          swatch: null,
          slug: null,
        };
      if (source === 'attribute') {
        const found = values.get(rawOf('atv', text) ?? '');
        return found ?? { label: text, swatch: null, slug: null };
      }
      return { label: text, swatch: null, slug: null };
    };
    /** A term facet's values; those of a hierarchical category facet with their place in the tree. */
    const valuesOf = (
      facet: Facet,
      result: FacetResult & { type: 'terms' },
    ): {
      value: FilterValue;
      count: number;
      tree?: { parent: string | null; depth: number };
    }[] => {
      if (!isTree(facet)) return result.values;
      const raw = (value: FilterValue) => rawOf('cat', String(value)) ?? '';
      return categoryTreeValues({
        counts: result.values.map((value) => ({ id: raw(value.value), count: value.count })),
        nodes: categories,
        selected: (plan.selected.get(facet.key) ?? []).map(raw),
        root: plan.categoryRoot,
        maxValues: facet.max_values ?? 20,
      }).map(({ value, count, parent, depth }) => ({
        value: encodePublicId('cat', value),
        count,
        tree: { parent: parent === null ? null : encodePublicId('cat', parent), depth },
      }));
    };
    const out: Facets = [];
    for (const { facet, label, display, attributeSlug } of plan.facetDefs) {
      const result = results.find((entry) => entry.key === facet.key);
      const chosen = plan.selected.get(facet.key) ?? [];
      const common = {
        key: facet.key,
        label,
        display,
        multi_select: facet.multi_select === true,
        attribute_slug: facet.source === 'attribute' ? attributeSlug : null,
        approximate: false,
      };
      if (facet.type === 'term' && result?.type === 'terms') {
        out.push({
          ...common,
          type: 'term',
          values: valuesOf(facet, result).map((value) => {
            const { label: text, swatch, slug } = labelOf(facet.source, value.value);
            return {
              value: String(value.value),
              slug,
              label: text,
              count: value.count,
              selected: chosen.includes(String(value.value)),
              swatch,
              ...(value.tree ?? {}),
            };
          }),
        });
      } else if (facet.type === 'range' && result?.type === 'range') {
        const show = (value: number | null) =>
          value === null
            ? null
            : facet.source === 'price'
              ? decimalOf(value, channel.decimals)
              : String(value);
        out.push({
          ...common,
          type: 'range',
          stats: { min: show(result.min), max: show(result.max) },
          buckets: result.buckets.map((bucket) => ({
            from: show(bucket.from),
            to: show(bucket.to),
            count: bucket.count,
          })),
          selected: {
            min: chosen[0] === undefined || chosen[0] === '' ? null : chosen[0],
            max: chosen[1] === undefined || chosen[1] === '' ? null : chosen[1],
          },
        });
      } else if (facet.type === 'boolean' && result?.type === 'boolean') {
        out.push({
          ...common,
          type: 'boolean',
          count_true: result.count,
          selected: chosen.length > 0,
        });
      }
    }
    return out;
  }

  function activeFiltersOf(plan: Plan, facets: Facets) {
    return plan.activeFilters.map((entry) => {
      const facet = facets.find((candidate) => candidate.key === entry.key);
      const labels = entry.values.map(
        (value) => facet?.values?.find((candidate) => candidate.value === value)?.label ?? value,
      );
      const values =
        entry.facet?.type === 'range' ? entry.values.filter((value) => value !== '') : entry.values;
      const name = facet?.label ?? entry.key;
      return {
        key: entry.key,
        values,
        label: `${name}: ${entry.facet?.type === 'range' ? entry.values.join('–') : labels.join(', ')}`,
      };
    });
  }

  async function respond(plan: Plan, browse: boolean, started: number) {
    const { ranked, total, facets } = await run(plan, browse);
    const presentedFacets = await facetsOf(plan, facets);
    const window = plan.settings.pagination.max_result_window;
    const reachable = Math.min(total, window);
    const nextOffset = plan.offset + plan.perPage;
    const banners = plan.rules.flatMap((rule) =>
      rule.actions.banner
        ? [
            {
              key: rule.actions.banner.key,
              position: rule.actions.banner.position,
              data: rule.actions.banner.data,
            },
          ]
        : [],
    );
    return {
      query_id: `sq_${randomBytes(9).toString('base64url')}`,
      index_version: plan.index.version,
      redirect: null,
      total,
      page: plan.page,
      per_page: plan.perPage,
      pages: Math.ceil(reachable / plan.perPage),
      next_cursor:
        nextOffset < reachable && nextOffset + plan.perPage <= window
          ? encodeCursor(nextOffset, plan.index.version, plan.hash)
          : null,
      hits: ranked.map((entry, index) => hitOf(entry, plan.offset + index + 1, plan)),
      facets: presentedFacets,
      active_filters: activeFiltersOf(plan, presentedFacets),
      sort: { applied: plan.sort, options: plan.settings.sort_options.enabled },
      banners,
      fallback: null,
      flags: {
        locale_fallback: plan.index.localeFallback,
        variant_match_approximate: false,
        degraded: false,
        personalized: false,
      },
      took_ms: Math.round(performance.now() - started),
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Redirects (BR-F22-020)

  async function redirectOf(
    context: OperationContext,
    channel: StorefrontChannel,
    query: string,
    now: Date,
    record: boolean,
    trace: SearchTrace = {},
  ) {
    if (query.length === 0) return null;
    const rows = await db
      .select()
      .from(schema.searchRedirect)
      .where(
        sql`${schema.searchRedirect.is_enabled}
          and (${schema.searchRedirect.starts_at} is null or ${schema.searchRedirect.starts_at} <= ${now})
          and (${schema.searchRedirect.ends_at} is null or ${schema.searchRedirect.ends_at} > ${now})`,
      )
      .orderBy(schema.searchRedirect.created_at, schema.searchRedirect.id);
    const scoped = rows.filter(
      (row) =>
        (row.channel_ids.length === 0 || row.channel_ids.includes(channel.id)) &&
        localeMatches(row.locales, channel.locale),
    );
    const match =
      scoped.find((row) => row.match_type === 'exact' && row.queries.includes(query)) ??
      scoped.find(
        (row) =>
          row.match_type === 'phrase' && row.queries.some((entry) => containsPhrase(query, entry)),
      );
    if (!match) return null;
    const url = await targetUrl(context, channel, match);
    if (url === null) return null;
    trace.redirectId = match.id;
    if (record) {
      await db
        .update(schema.searchRedirect)
        .set({ hit_count: sql`${schema.searchRedirect.hit_count} + 1`, last_hit_at: now })
        .where(sql`${schema.searchRedirect.id} = ${match.id}`);
    }
    const prefixes: Record<string, string> = {
      product: 'prd',
      category: 'cat',
      collection: 'col',
      brand: 'brd',
      page: 'pag',
    };
    const prefix = prefixes[match.target_type];
    return {
      url,
      target_type: match.target_type,
      target_id: prefix && match.target_id ? encodePublicId(prefix, match.target_id) : null,
    };
  }

  /** The storefront path of a redirect target, or null when it is not visible in the channel. */
  async function targetUrl(
    context: OperationContext,
    channel: StorefrontChannel,
    row: schema.SearchRedirectRow,
  ): Promise<string | null> {
    if (row.target_type === 'url') return row.target_url;
    if (!row.target_id) return null;
    const where = { channel: encodePublicId('chn', channel.id), locale: channel.locale };
    try {
      let kind: EntityKind;
      let values: { slug: string; path?: string; id?: string };
      switch (row.target_type) {
        case 'product': {
          const found = await invoke(
            handlers,
            storefrontProductGet,
            { ...where, id: encodePublicId('prd', row.target_id) },
            context,
          );
          kind = 'product';
          values = { slug: found.slug, id: found.id };
          break;
        }
        case 'category': {
          const found = await invoke(
            handlers,
            storefrontCategoryGet,
            { ...where, id: encodePublicId('cat', row.target_id) },
            context,
          );
          return found.url_path;
        }
        case 'collection': {
          const found = await invoke(
            handlers,
            storefrontCollectionGet,
            { ...where, id: encodePublicId('col', row.target_id) },
            context,
          );
          kind = 'collection';
          values = { slug: found.slug };
          break;
        }
        case 'brand': {
          const found = await invoke(
            handlers,
            storefrontBrandGet,
            { ...where, id: encodePublicId('brd', row.target_id) },
            context,
          );
          kind = 'brand';
          values = { slug: found.slug };
          break;
        }
        case 'page': {
          const found = await invoke(
            handlers,
            storefrontPageGet,
            { ...where, id: encodePublicId('pag', row.target_id) },
            context,
          );
          kind = 'page';
          values = { slug: found.slug, ...(found.path ? { path: found.path } : {}) };
        }
      }
      const urls = await channelUrls(handlers, context, channel.id);
      return urls.of(kind, values, channel.locale).path;
    } catch (error) {
      if (error instanceof ApiError && error.items[0]?.code === 'NOT_FOUND') return null;
      throw error;
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Base filters (BR-F22-001)

  function baseFilters(now: Date): FilterNode[] {
    return [
      {
        or: [
          { not: { exists: { path: 'published_at' } } },
          { range: { path: 'published_at', lte: now.toISOString() } },
        ],
      },
    ];
  }

  // ---------------------------------------------------------------------------------------------
  // products.search

  /** The storefront's own run: now, the signed-in customer's segments, recorded. */
  async function storefrontOptions(context: OperationContext): Promise<RunOptions> {
    const customerId = context.customer?.customerId;
    const segments = customerId ? await ports.segments.membershipOf(customerId) : [];
    // Segment rules make the answer personal: never in a shared cache.
    if (segments.length > 0) context.cache?.private();
    return {
      at: ports.now(),
      segments: new Set(segments),
      draft: null,
      explain: false,
      record: true,
    };
  }

  const search: OperationHandler<typeof productsSearch> = async (input, context) => {
    const trace: SearchTrace = {};
    const options = await storefrontOptions(context);
    const result = await searchWith(
      input,
      context,
      { ...options, onRules: (rules) => (trace.ruleIds = rules.map((rule) => rule.id)) },
      trace,
    );
    return logged(result, 'search', input, context, trace);
  };

  /**
   * F22.10: queues the answer's `search_query_log` row (BR-F22-026: never fails the answer) and
   * gives the answer the row's `query_id`. Browse rows follow `query_log` (sampled or off).
   */
  async function logged<T extends SearchResults | BrowseResults>(
    result: T,
    source: 'search' | 'browse',
    input: CommonInput & { visitor_id?: string | undefined },
    context: OperationContext,
    trace: SearchTrace,
  ): Promise<T> {
    const writer = ports.queryLog;
    const channel = trace.channel;
    if (!writer || !channel) return result;
    try {
      if (source === 'browse') {
        const settings = (await effectiveSearchSettings(channel.id)).query_log;
        if (!settings.log_browse || Math.random() >= settings.browse_sample_rate) return result;
      }
      const id = randomUUID();
      const query = 'query' in result ? result.query : null;
      const corrected = query?.corrected ?? null;
      const visitor = input.visitor_id ?? null;
      const userAgent = context.request.userAgent ?? null;
      const filters = typeof input.filters === 'string' ? safeJson(input.filters) : input.filters;
      writer.record(context.scope, {
        id,
        created_at: ports.now(),
        channel_id: channel.id,
        locale: channel.locale,
        source,
        query_raw: query ? maskQuery(query.raw.slice(0, MAX_QUERY_LENGTH)) : null,
        query_normalized: query ? maskQuery(query.normalized).slice(0, MAX_QUERY_LENGTH) : null,
        context_type: trace.context?.type ?? 'none',
        context_id: trace.context?.id ?? null,
        filters: filters ?? {},
        sort: result.sort.applied,
        page: result.page,
        per_page: result.per_page,
        result_count: result.total,
        is_zero_result: trace.zero ?? result.total === 0,
        corrected_query: corrected,
        fallback_used:
          corrected !== null
            ? 'corrected'
            : result.fallback !== null
              ? result.fallback.type === 'suggested_category'
                ? 'category'
                : 'popular'
              : trace.relaxed
                ? 'relaxed'
                : 'none',
        redirect_id: trace.redirectId ?? null,
        applied_rule_ids: (trace.ruleIds ?? []).filter((ruleId) => UUID.test(ruleId)),
        engine: 'built_in',
        latency_ms: result.took_ms,
        visitor_id: visitor,
        customer_id: visitor === null ? null : (context.customer?.customerId ?? null),
        session_id: visitor,
        ip_truncated: truncateIp(context.request.ip),
        user_agent_family: userAgentFamily(userAgent),
        is_bot: isBotAgent(userAgent),
      });
      return { ...result, query_id: encodePublicId('sq', id) };
    } catch {
      return result;
    }
  }

  async function searchWith(
    input: SearchInput,
    context: OperationContext,
    options: RunOptions,
    trace: SearchTrace = {},
  ): Promise<SearchResults> {
    const started = performance.now();
    const environment = context.environment;
    if (!environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
    const channel = await resolveStorefrontChannel(context, {
      channel: input.channel,
      locale: input.locale,
    });
    trace.channel = channel;
    const now = options.at;
    const rawQuery = input.q ?? '';
    const truncated = rawQuery.length > MAX_QUERY_LENGTH;
    const query = normalizeQuery(rawQuery.slice(0, MAX_QUERY_LENGTH));
    const queryInfo = {
      raw: rawQuery,
      normalized: query,
      corrected: null,
      did_you_mean: null,
      query_truncated: truncated,
    };
    const index = await liveIndex(environment.id, channel);
    const redirect = await redirectOf(context, channel, query, now, options.record, trace);
    if (redirect) {
      return {
        query_id: `sq_${randomBytes(9).toString('base64url')}`,
        index_version: index?.version ?? null,
        query: queryInfo,
        redirect,
        total: 0,
        page: 1,
        per_page: input.per_page ?? 0,
        pages: 0,
        next_cursor: null,
        hits: [],
        facets: [],
        active_filters: [],
        sort: { applied: input.sort ?? 'relevance', options: [] },
        banners: [],
        fallback: null,
        flags: {
          locale_fallback: false,
          variant_match_approximate: false,
          degraded: false,
          personalized: false,
        },
        took_ms: Math.round(performance.now() - started),
      } satisfies SearchResults;
    }
    if (!index) throw unavailable();
    const browseTrigger: Trigger = {
      kind: 'browse',
      category: null,
      collection: null,
      brand: null,
    };
    const planFor = (
      text: string,
      shopper: CommonInput = input,
      contextFilters: FilterNode[] = [],
    ) =>
      plan(
        shopper,
        context,
        channel,
        index,
        text,
        text.length === 0 ? browseTrigger : { kind: 'search', query: text },
        baseFilters(now),
        [],
        options,
        contextFilters,
      );
    const planned = await planFor(query);
    let body = await respond(planned, query.length === 0, started);
    trace.zero = body.total === 0;
    if (query.length === 0) return { ...body, query: queryInfo } satisfies SearchResults;

    // §8.7 zero results: the relaxed query, did-you-mean, then a fallback list.
    const zero = planned.settings.zero_results;
    if (body.total === 0 && zero.relax_operator && planned.tokens.length > 1) {
      const typo = planned.request.typo;
      const relaxed = await respond(
        {
          ...planned,
          request: {
            ...planned.request,
            operator: 'or',
            ...(typo
              ? { typo: { ...typo, min_word_length_two_typos: typo.min_word_length_one_typo } }
              : {}),
          },
        },
        false,
        started,
      );
      if (relaxed.total > 0) {
        body = relaxed;
        trace.relaxed = true;
      }
    }
    let corrected: string | null = null;
    let didYouMean: string | null = null;
    if (body.total < 3 && zero.did_you_mean) {
      const best = await spellSuggest(planned, query, zero.max_edit_distance);
      if (best !== null && body.total === 0) {
        const again = await respond(await planFor(best), false, started);
        if (again.total > 0) {
          body = again;
          corrected = best;
        } else {
          didYouMean = best;
        }
      } else if (best !== null) {
        didYouMean = best;
      }
    }
    let fallback: SearchResults['fallback'] = null;
    if (body.total === 0 && zero.fallback !== 'none') {
      // The shopper's filters stay; the list is the best sellers (or the browse default) of the
      // category whose name is closest to the query, else of the channel.
      const suggested =
        zero.fallback === 'suggested_category' ? await categoryNear(query, context, channel) : null;
      const popularSort = planned.settings.sort_options.enabled.includes('best_selling')
        ? ('best_selling' as const)
        : undefined;
      const shopper: CommonInput = { ...input };
      delete shopper.after;
      delete shopper.page;
      delete shopper.sort;
      const listOf = async (category: { id: string } | null) =>
        respond(
          await planFor(
            '',
            {
              ...shopper,
              per_page: zero.fallback_limit,
              ...(popularSort ? { sort: popularSort } : {}),
            },
            category === null
              ? []
              : [{ terms: { path: 'categories.path_ids', values: [category.id] } }],
          ),
          true,
          started,
        );
      const inCategory = suggested === null ? [] : (await listOf(suggested)).hits;
      if (suggested !== null && inCategory.length > 0) {
        fallback = { type: 'suggested_category', category: suggested, items: inCategory };
      } else {
        const { hits } = await listOf(null);
        if (hits.length > 0) fallback = { type: 'popular_in_channel', items: hits };
      }
    }
    return {
      ...body,
      fallback,
      query: { ...queryInfo, corrected, did_you_mean: didYouMean },
      took_ms: Math.round(performance.now() - started),
    } satisfies SearchResults;
  }

  /** §8.7: the visible category whose name the query covers best (then the fuller one), or null. */
  async function categoryNear(
    query: string,
    context: OperationContext,
    channel: StorefrontChannel,
  ): Promise<{ id: string; name: string; slug: string } | null> {
    const tree = await invoke(
      handlers,
      storefrontCategoryTree,
      {
        channel: encodePublicId('chn', channel.id),
        locale: channel.locale,
        max_depth: 5,
        with_counts: true,
      },
      context,
    );
    const [best] = flattenCategories(tree.items as CategoryTreeNode[])
      .map(({ node }) => ({ node, score: categoryNameScore(query, node.name) }))
      .filter(({ score }) => score > 0)
      .sort(
        (x, y) => y.score - x.score || (y.node.product_count ?? 0) - (x.node.product_count ?? 0),
      );
    return best === undefined
      ? null
      : { id: best.node.id, name: best.node.name, slug: best.node.slug };
  }

  /**
   * §8.7 did-you-mean, for a query with a word the index does not know: the best popular query
   * close to the whole query, else each unknown word replaced by a close, frequent word of the
   * index, if any.
   */
  async function spellSuggest(
    planned: Plan,
    query: string,
    maxEdit: number,
  ): Promise<string | null> {
    const engine = ports.engine();
    const words = query.split(/\s+/).filter((word) => word.length > 0);
    let changed = false;
    let unknown = false;
    const out: string[] = [];
    for (const word of words) {
      const folded = fold(word);
      if (folded.length < 3 || /\d/.test(folded)) {
        out.push(word);
        continue;
      }
      const candidates = await engine.similarTerms(planned.index.alias, folded, 50);
      if (candidates.some((candidate) => candidate.term === folded)) {
        out.push(word);
        continue;
      }
      unknown = true;
      let best: string | null = null;
      let bestScore = 0;
      for (const candidate of candidates) {
        const distance = editDistance(folded, candidate.term);
        if (distance === 0 || distance > maxEdit) continue;
        const score = candidate.freq / (1 + distance * distance);
        if (score > bestScore) {
          best = candidate.term;
          bestScore = score;
        }
      }
      if (best === null) {
        out.push(word);
      } else {
        out.push(best);
        changed = true;
      }
    }
    if (!unknown) return null;
    return (await popularNear(planned, query, maxEdit)) ?? (changed ? out.join(' ') : null);
  }

  /** §8.7 (b): the popular query closest to `query` by `freq / (1 + distance²)`, or null. */
  async function popularNear(
    planned: Plan,
    query: string,
    maxEdit: number,
  ): Promise<string | null> {
    const { channel, settings } = planned;
    const environmentId = planned.environmentId;
    const typed = fold(query);
    const popular = await popularCandidates({
      environmentId,
      channelId: channel.id,
      locale: channel.locale,
      minFrequency: settings.suggestions.min_query_frequency_30d,
      blocklist: settings.suggestions.blocklist,
      now: ports.now(),
    });
    let best: string | null = null;
    let bestScore = 0;
    for (const { text, searches } of popular) {
      const candidate = fold(text);
      const ratio = candidate.length / typed.length;
      if (candidate[0] !== typed[0] || ratio < 0.7 || ratio > 1.4) continue;
      const distance = editDistance(typed, candidate);
      if (distance === 0 || distance > maxEdit) continue;
      const score = searches / (1 + distance * distance);
      if (score > bestScore) {
        best = text;
        bestScore = score;
      }
    }
    return best;
  }

  // ---------------------------------------------------------------------------------------------
  // products.list (browse)

  const list: OperationHandler<typeof productsList> = async (input, context) => {
    const trace: SearchTrace = {};
    const options = await storefrontOptions(context);
    const result = await listWith(
      input,
      context,
      { ...options, onRules: (rules) => (trace.ruleIds = rules.map((rule) => rule.id)) },
      trace,
    );
    return logged(result, 'browse', input, context, trace);
  };

  async function listWith(
    input: ListInput,
    context: OperationContext,
    options: RunOptions,
    trace: SearchTrace = {},
  ): Promise<BrowseResults> {
    const started = performance.now();
    const environment = context.environment;
    if (!environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
    const contexts = [input.category, input.collection, input.brand].filter(
      (value) => value !== undefined,
    );
    if (contexts.length > 1) throw new ApiError({ code: 'INVALID', field: 'category' });
    const channel = await resolveStorefrontChannel(context, {
      channel: input.channel,
      locale: input.locale,
    });
    trace.channel = channel;
    const now = options.at;
    const where = { channel: encodePublicId('chn', channel.id), locale: channel.locale };
    const byRef = (prefix: string, ref: string) =>
      ref.startsWith(`${prefix}_`) ? { id: ref } : { slug: ref };
    const subcategories = input.include_subcategories ?? true;

    let browseContext: BrowseContext = {
      type: 'all',
      id: null,
      name: null,
      slug: null,
      breadcrumbs: [],
    };
    let trigger: Trigger = { kind: 'browse', category: null, collection: null, brand: null };
    const base = baseFilters(now);
    const contextFilters: FilterNode[] = [];
    let hidden: string[] = [];
    let categoryFacets: Facet[] = [];
    if (input.category !== undefined) {
      const category = await invoke(
        handlers,
        storefrontCategoryGet,
        { ...where, ...byRef('cat', input.category) },
        context,
      );
      const ancestors = category.breadcrumbs
        .map((crumb) => rawOf('cat', crumb.id) ?? '')
        .filter((id) => id.length > 0);
      browseContext = {
        type: 'category',
        id: category.id,
        name: category.name,
        slug: category.slug,
        breadcrumbs: category.breadcrumbs.map((crumb) => ({
          id: crumb.id,
          name: crumb.name,
          slug: crumb.slug,
        })),
      };
      trigger = { ...trigger, category: { id: rawOf('cat', category.id) ?? '', ancestors } };
      contextFilters.push({
        terms: {
          path: subcategories ? 'categories.path_ids' : 'categories.id',
          values: [category.id],
        },
      });
      hidden = category.facets.hidden;
      categoryFacets = categoryAttributeFacets(category.facets.facets, channel.locale);
    } else if (input.collection !== undefined) {
      const collection = await invoke(
        handlers,
        storefrontCollectionGet,
        { ...where, ...byRef('col', input.collection) },
        context,
      );
      browseContext = {
        type: 'collection',
        id: collection.id,
        name: collection.name,
        slug: collection.slug,
        breadcrumbs: [],
      };
      trigger = { ...trigger, collection: rawOf('col', collection.id) };
      contextFilters.push({ term: { path: 'collections.id', value: collection.id } });
    } else if (input.brand !== undefined) {
      const brand = await invoke(
        handlers,
        storefrontBrandGet,
        { ...where, ...byRef('brd', input.brand) },
        context,
      );
      browseContext = {
        type: 'brand',
        id: brand.id,
        name: brand.name,
        slug: brand.slug,
        breadcrumbs: [],
      };
      trigger = { ...trigger, brand: rawOf('brd', brand.id) };
      contextFilters.push({ term: { path: 'brand.id', value: brand.id } });
    }

    if (browseContext.type !== 'all') {
      const prefix = { category: 'cat', collection: 'col', brand: 'brd' }[browseContext.type];
      trace.context = {
        type: browseContext.type,
        id: browseContext.id === null ? null : (rawOf(prefix, browseContext.id) ?? null),
      };
    }
    const index = await liveIndex(environment.id, channel);
    if (!index) return degraded(input, context, channel, browseContext, started);
    const planned = await plan(
      input,
      context,
      channel,
      index,
      '',
      trigger,
      base,
      hidden,
      options,
      contextFilters,
      categoryFacets,
    );
    try {
      const body = await respond(planned, true, started);
      return { ...body, context: browseContext } satisfies BrowseResults;
    } catch (error) {
      if (error instanceof ApiError && error.items[0]?.code === 'SEARCH_UNAVAILABLE') {
        return degraded(input, context, channel, browseContext, started);
      }
      throw error;
    }
  }

  /** §8.12 / E-03: the owners' database listings, without facets, flagged `degraded`. */
  async function degraded(
    input: ListInput,
    context: OperationContext,
    channel: StorefrontChannel,
    browseContext: BrowseContext,
    started: number,
  ): Promise<BrowseResults> {
    const perPage = input.per_page ?? 24;
    const where = {
      channel: encodePublicId('chn', channel.id),
      locale: channel.locale,
      first: perPage,
    };
    const after = input.after ? { after: input.after } : {};
    let page: {
      items: StorefrontProductSummary[];
      page_info: { end_cursor?: string | null; has_next_page?: boolean };
    };
    if (browseContext.type === 'category' && browseContext.id) {
      page = await invoke(
        handlers,
        storefrontCategoryProducts,
        {
          ...where,
          ...after,
          category: browseContext.id,
          include_descendants: input.include_subcategories ?? true,
        },
        context,
      );
    } else if (browseContext.type === 'collection' && browseContext.id) {
      page = await invoke(
        handlers,
        storefrontCollectionProducts,
        { ...where, ...after, collection: browseContext.id },
        context,
      );
    } else if (browseContext.type === 'brand' && browseContext.id) {
      page = await invoke(
        handlers,
        storefrontBrandProducts,
        { ...where, ...after, brand: browseContext.id },
        context,
      );
    } else {
      page = await invoke(handlers, storefrontProductList, { ...where, ...after }, context);
    }
    const hits = page.items.map((item, index): SearchHitOutput => ({
      id: item.id,
      slug: item.slug,
      name: item.name,
      brand: null,
      primary_category: null,
      thumbnail: item.thumbnail,
      price: { min: item.pricing_range.min, max: item.pricing_range.max },
      discounted_price: {
        min: item.pricing_range.discounted_min,
        max: item.pricing_range.discounted_max,
      },
      compare_at_min: null,
      on_sale: false,
      availability: item.availability === 'available' ? 'in_stock' : 'preorder',
      rating: {
        average: item.rating.average === null ? null : Number(item.rating.average),
        count: item.rating.count,
      },
      matched_variants: [],
      position: index + 1,
      match_type: 'browse',
      pinned: false,
      highlights: {},
    }));
    return {
      query_id: `sq_${randomBytes(9).toString('base64url')}`,
      index_version: null,
      redirect: null,
      total: hits.length,
      page: 1,
      per_page: perPage,
      pages: 1,
      next_cursor: page.page_info.has_next_page ? (page.page_info.end_cursor ?? null) : null,
      hits,
      facets: [],
      active_filters: [],
      sort: { applied: 'featured', options: [] },
      banners: [],
      fallback: null,
      flags: {
        locale_fallback: false,
        variant_match_approximate: false,
        degraded: true,
        personalized: false,
      },
      took_ms: Math.round(performance.now() - started),
      context: browseContext,
    };
  }

  /** §9.1.3 `products.facets`: the facets of a search or browse, without hits. */
  const facets: OperationHandler<typeof productsFacets> = async (input, context) => {
    const { q, ...browse } = input;
    const query = normalizeQuery((q ?? '').slice(0, MAX_QUERY_LENGTH));
    const options = await storefrontOptions(context);
    if (query.length === 0) {
      const body = await listWith({ ...browse, per_page: 1 }, context, options);
      return { total: body.total, facets: body.facets, active_filters: body.active_filters };
    }
    if (
      browse.category !== undefined ||
      browse.collection !== undefined ||
      browse.brand !== undefined
    ) {
      throw new ApiError({ code: 'INVALID', field: 'q' });
    }
    const started = performance.now();
    const environment = context.environment;
    if (!environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
    const channel = await resolveStorefrontChannel(context, {
      channel: input.channel,
      locale: input.locale,
    });
    const index = await liveIndex(environment.id, channel);
    if (!index) throw unavailable();
    const shopper: CommonInput = {
      channel: input.channel,
      locale: input.locale,
      filters: input.filters,
      facets: input.facets,
      per_page: 1,
    };
    const planned = await plan(
      shopper,
      context,
      channel,
      index,
      query,
      { kind: 'search', query },
      baseFilters(options.at),
      [],
      options,
    );
    const body = await respond(planned, false, started);
    return { total: body.total, facets: body.facets, active_filters: body.active_filters };
  };

  // ---------------------------------------------------------------------------------------------
  // search.preview (§9.2.1, F22.7)

  const preview: OperationHandler<typeof searchPreview> = async (input, context) => {
    const environment = context.environment;
    if (!environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
    const at = input.at ? new Date(input.at) : ports.now();
    const segments = new Set(
      (input.as_segment_ids ?? []).map((ref, index) =>
        rawId('seg', ref, `as_segment_ids[${String(index)}]`),
      ),
    );
    if (input.as_customer_id !== undefined) {
      const customerId = rawId('cus', input.as_customer_id, 'as_customer_id');
      for (const id of await ports.segments.membershipOf(customerId)) segments.add(id);
    }
    const draft = input.draft_rule
      ? await ports.draftRule(environment.id, input.draft_rule, at)
      : null;
    let applied: LiveRule[] = [];
    const options: RunOptions = {
      at,
      segments,
      draft,
      explain: input.explain ?? true,
      record: false,
      onRules: (rules) => {
        applied = rules;
      },
    };
    const shopper = {
      ...(input.as_channel !== undefined ? { channel: input.as_channel } : {}),
      ...(input.as_locale !== undefined ? { locale: input.as_locale } : {}),
      ...(input.filters !== undefined ? { filters: input.filters } : {}),
      ...(input.facets !== undefined ? { facets: input.facets } : {}),
      ...(input.sort !== undefined ? { sort: input.sort } : {}),
      ...(input.page !== undefined ? { page: input.page } : {}),
      ...(input.per_page !== undefined ? { per_page: input.per_page } : {}),
      ...(input.after !== undefined ? { after: input.after } : {}),
      ...(input.include_variants !== undefined ? { include_variants: input.include_variants } : {}),
    };
    const browseContext =
      input.category !== undefined || input.collection !== undefined || input.brand !== undefined;
    const query = normalizeQuery((input.q ?? '').slice(0, MAX_QUERY_LENGTH));
    if (browseContext && query.length > 0) throw new ApiError({ code: 'INVALID', field: 'q' });
    const rulesOut = () =>
      applied.map((rule) => ({
        rule_id: rule.draft && rule.id === DRAFT_RULE_ID ? null : encodePublicId('smr', rule.id),
        name: rule.name,
        draft: rule.draft,
        trigger_type: rule.trigger,
      }));
    const withExplain = <T extends { hits: SearchHitOutput[] }>(body: T) => ({
      ...body,
      hits: body.hits.map((hit) => ({
        ...hit,
        explain: (hit as SearchHitOutput & { explain?: Explain }).explain ?? null,
      })),
    });
    if (browseContext || input.q === undefined) {
      const body = await listWith(
        {
          ...shopper,
          ...(input.category !== undefined ? { category: input.category } : {}),
          ...(input.collection !== undefined ? { collection: input.collection } : {}),
          ...(input.brand !== undefined ? { brand: input.brand } : {}),
          ...(input.include_subcategories !== undefined
            ? { include_subcategories: input.include_subcategories }
            : {}),
        },
        context,
        options,
      );
      return { ...withExplain(body), query: null, at: at.toISOString(), rules: rulesOut() };
    }
    const body = await searchWith({ ...shopper, q: input.q }, context, options);
    const { query: info, ...rest } = body;
    return {
      ...withExplain(rest),
      query: info,
      context: null,
      at: at.toISOString(),
      rules: rulesOut(),
    } satisfies SearchPreviewOutput;
  };

  return { search, list, facets, preview };
}
