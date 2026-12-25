import { MAX_BUNDLE_SELECTOR_OPTIONS } from '@commerce/contracts';
import type { CatalogueVariant, MerchandisingCatalogue } from './ports.js';

// F11 §5.8 `selector` choice groups: the options are the variants a catalogue predicate matches.

type Selector = Record<string, unknown>;

const PAGE = 500;
const CACHE_MS = 60_000;
const CACHE_ENTRIES = 1_000;

/** Whether a variant is an option of the selector, in the first channel it is published in. */
export function matchesSelector(
  catalogue: Pick<MerchandisingCatalogue, 'evaluate'>,
  selector: Selector,
  variant: CatalogueVariant,
): boolean {
  if (variant.product_kind === 'bundle' || variant.product_kind === 'gift_card') return false;
  const [channel] = Object.entries(variant.channels)
    .filter(([, listing]) => listing.is_published)
    .sort(([a], [b]) => a.localeCompare(b));
  if (!channel) return false;
  const [id, { currency }] = channel;
  return catalogue.evaluate(selector, variant, { id, currency }) === 'true';
}

/** The first matching variants (raw ids), in catalogue order. */
export async function selectorOptions(
  catalogue: Pick<MerchandisingCatalogue, 'evaluate' | 'forProducts' | 'productIds'>,
  selector: Selector,
  limit = MAX_BUNDLE_SELECTOR_OPTIONS,
): Promise<string[]> {
  const found: string[] = [];
  let after: string | null = null;
  for (;;) {
    const ids: string[] = await catalogue.productIds(after, PAGE);
    const order = new Map(ids.map((id, index) => [id, index]));
    const variants = (await catalogue.forProducts(ids)).sort(
      (a, b) =>
        (order.get(a.product_id) ?? 0) - (order.get(b.product_id) ?? 0) ||
        a.variant_id.localeCompare(b.variant_id),
    );
    for (const variant of variants) {
      if (!matchesSelector(catalogue, selector, variant)) continue;
      found.push(variant.variant_id);
      if (found.length === limit) return found;
    }
    if (ids.length < PAGE) return found;
    after = ids.at(-1) ?? null;
  }
}

/** Keeps the options of a group version for a minute, for the storefront. */
export function optionsCache(now: () => number = Date.now) {
  const entries = new Map<string, { until: number; options: string[] }>();
  return async (key: string, load: () => Promise<string[]>): Promise<string[]> => {
    const hit = entries.get(key);
    if (hit && hit.until > now()) return hit.options;
    const options = await load();
    if (entries.size >= CACHE_ENTRIES) entries.clear();
    entries.set(key, { until: now() + CACHE_MS, options });
    return options;
  };
}
