import type {
  CatalogueVariant,
  MerchandisingCatalogue,
  SelectorCheck,
} from '../merchandising/ports.js';
import { catalogueFacts, DbCatalogueFacts } from './facts.js';
import { DbDiscountReferences } from './ports.js';
import { evaluatePredicate, publicPredicate, validatePredicate } from './predicate.js';

/**
 * F11 relation rules read F13 catalogue predicates and facts (F11 §5.2 `source_selector` /
 * `target_selector`): one grammar, one evaluator and one facts loader for promotions and rules.
 */
export class F13MerchandisingCatalogue implements MerchandisingCatalogue {
  readonly #facts = new DbCatalogueFacts();
  readonly #references = new DbDiscountReferences();

  async validateSelector(value: unknown, field: string): Promise<SelectorCheck> {
    const result = validatePredicate(value, { kind: 'catalogue', fieldPath: field, channels: [] });
    if (!result.valid || result.normalized === null) {
      return { normalized: null, errors: result.errors };
    }
    const errors: SelectorCheck['errors'] = [];
    for (const [prefix, ids] of Object.entries(result.referenced)) {
      if ((await this.#references.missing(prefix, ids)).length > 0) {
        errors.push({ path: field, reason: 'unknown_ids' });
      }
    }
    return { normalized: errors.length === 0 ? result.normalized : null, errors };
  }

  publicSelector(selector: Record<string, unknown>): Record<string, unknown> {
    return publicPredicate(selector, 'catalogue') as Record<string, unknown>;
  }

  evaluate(
    selector: Record<string, unknown>,
    variant: CatalogueVariant,
    channel?: { id: string; currency: string },
  ): 'true' | 'false' | 'unknown' {
    return evaluatePredicate(selector, catalogueFacts(variant, channel));
  }

  forProducts(productIds: readonly string[]): Promise<CatalogueVariant[]> {
    return this.#facts.forProducts(productIds);
  }

  productIds(after: string | null, limit: number): Promise<string[]> {
    return this.#facts.productIds(after, limit);
  }
}
