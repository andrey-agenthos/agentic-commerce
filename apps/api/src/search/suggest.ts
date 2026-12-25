import {
  ApiError,
  SUGGEST_SECTIONS,
  SuggestLimitsSchema,
  storefrontBrandList,
  storefrontCategoryTree,
  storefrontProductList,
  type searchSuggest,
} from '@commerce/contracts';
import { invoke } from '../gateway/invoke.js';
import { resolveStorefrontChannel } from '../storefront/channel.js';
import { effectiveSearchSettings } from './index-builder.js';
import { popularQueries } from './query-log.js';
import type { OperationHandler, OperationHandlers } from '../gateway/handlers.js';

// F22 §8.8 `search.suggest`, database fallback (slice B1A.10): each section comes from the owning
// module's storefront operation (F08 category tree, F08 brands, F07 product search), never from
// their tables. Popular queries come from the F22.10 rollup (query-log.ts); links stay empty until
// F22.1 redirects are offered here.

type Section = (typeof SUGGEST_SECTIONS)[number];
const DEFAULT_LIMITS: Record<Section, number> = {
  queries: 5,
  categories: 3,
  brands: 3,
  products: 6,
  links: 2,
};

/** Lower case without accents, like Postgres `unaccent`: "Čokoladni" and "cokoladni" match. */
export function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();
}

/** True when a word of `name` starts with `prefix` (both folded), or the name contains it. */
export function matchesPrefix(name: string, prefix: string): boolean {
  const folded = fold(name);
  const wanted = fold(prefix).trim();
  if (wanted === '') return false;
  return (
    folded.split(/[\s\-_/]+/).some((word) => word.startsWith(wanted)) || folded.includes(wanted)
  );
}

export type CategoryTreeNode = {
  id: string;
  name: string;
  slug: string;
  url_path: string;
  product_count?: number | undefined;
  children: unknown[];
};

export function flattenCategories(
  nodes: readonly CategoryTreeNode[],
  path: string[] = [],
): { node: CategoryTreeNode; path: string[] }[] {
  return nodes.flatMap((node) => {
    const here = [...path, node.name];
    return [{ node, path: here }, ...flattenCategories(node.children as CategoryTreeNode[], here)];
  });
}

function parseJson(value: string, field: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new ApiError({ code: 'INVALID', field, details: { reason: 'invalid_json' } });
  }
}

/**
 * `sections` as a list, or in a GET query as comma-separated text or JSON array text (the SDK
 * sends lists as JSON, B1A.21).
 */
function sectionList(value: string | readonly string[]): string[] {
  if (typeof value !== 'string') return [...value];
  const text = value.trim();
  if (text.startsWith('[')) {
    const parsed = parseJson(text, 'sections');
    if (!Array.isArray(parsed)) {
      throw new ApiError({
        code: 'INVALID',
        field: 'sections',
        details: { reason: 'invalid_json' },
      });
    }
    return parsed.filter((part): part is string => typeof part === 'string');
  }
  return text.split(',').map((part) => part.trim());
}

export function suggestHandler(
  handlers: OperationHandlers,
  options: { now?: (() => Date) | undefined } = {},
): OperationHandler<typeof searchSuggest> {
  return async (input, context) => {
    const started = Date.now();
    const sections = new Set<Section>(
      input.sections === undefined
        ? SUGGEST_SECTIONS
        : sectionList(input.sections).filter((part): part is Section =>
            (SUGGEST_SECTIONS as readonly string[]).includes(part),
          ),
    );
    const rawLimits =
      input.limits === undefined
        ? {}
        : typeof input.limits === 'string'
          ? parseJson(input.limits, 'limits')
          : input.limits;
    const parsed = SuggestLimitsSchema.safeParse(rawLimits);
    if (!parsed.success) {
      throw new ApiError({
        code: 'INVALID',
        field: 'limits',
        details: { reason: 'invalid_limits' },
      });
    }
    const limit = (section: Section) =>
      sections.has(section) ? (parsed.data[section] ?? DEFAULT_LIMITS[section]) : 0;
    const environmentId = context.environment?.id;
    const where = {
      ...(input.channel === undefined ? {} : { channel: input.channel }),
      ...(input.locale === undefined ? {} : { locale: input.locale }),
    };

    const categories = async () => {
      if (limit('categories') === 0) return [];
      const tree = await invoke(
        handlers,
        storefrontCategoryTree,
        { ...where, max_depth: 5, with_counts: true },
        context,
      );
      return flattenCategories(tree.items as CategoryTreeNode[])
        .filter(({ node }) => matchesPrefix(node.name, input.q))
        .sort((a, b) => (b.node.product_count ?? 0) - (a.node.product_count ?? 0))
        .slice(0, limit('categories'))
        .map(({ node, path }) => ({
          id: node.id,
          name: node.name,
          slug: node.slug,
          url_path: node.url_path,
          path,
          product_count: node.product_count ?? 0,
        }));
    };
    const brands = async () => {
      if (limit('brands') === 0) return [];
      const page = await invoke(
        handlers,
        storefrontBrandList,
        { ...where, search: input.q, first: limit('brands') },
        context,
      );
      return page.items.map((brand) => ({ id: brand.id, name: brand.name, slug: brand.slug }));
    };
    const products = async () => {
      if (limit('products') === 0) return [];
      const page = await invoke(
        handlers,
        storefrontProductList,
        { ...where, search: input.q, first: limit('products') },
        context,
      );
      return page.items;
    };
    // §8.8 / BR-F22-028: popular searches of the channel and locale.
    const queries = async () => {
      if (!sections.has('queries') || environmentId === undefined) return [];
      const channel = await resolveStorefrontChannel(context, where);
      const settings = (await effectiveSearchSettings(channel.id)).suggestions;
      return popularQueries({
        environmentId,
        channelId: channel.id,
        locale: channel.locale,
        prefix: input.q,
        limit: parsed.data.queries ?? settings.limits.queries,
        minFrequency: settings.min_query_frequency_30d,
        blocklist: settings.blocklist,
        now: (options.now ?? (() => new Date()))(),
      });
    };
    // One after another: the request runs in one database transaction.
    const queryItems = await queries();
    const categoryItems = await categories();
    const brandItems = await brands();
    const productItems = await products();
    return {
      q: input.q,
      queries: queryItems,
      categories: categoryItems,
      brands: brandItems,
      products: productItems,
      links: [],
      partial: false,
      took_ms: Date.now() - started,
    };
  };
}
