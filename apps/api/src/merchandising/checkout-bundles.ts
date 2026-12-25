import {
  decodePublicId,
  encodePublicId,
  merchandisingError,
  type BundleSelection,
} from '@commerce/contracts';
import { and, asc, db, eq, schema } from '@commerce/db';
import { environmentOf } from '../attributes/support.js';
import type {
  CheckoutBundleChild,
  CheckoutBundleVariant,
  CheckoutBundles,
} from '../checkout/ports.js';
import { F13MerchandisingCatalogue } from '../discounts/merchandising-links.js';
import type { OperationContext } from '../gateway/handlers.js';
import { matchesSelector } from './bundle-options.js';
import {
  BundleResolveError,
  allocationWeights,
  bundleUnitPrice,
  fromCents,
  resolveChildren,
  toCents,
  type AllocationMethod,
  type ComponentRow,
  type GroupRules,
  type PriceDefinition,
} from './bundle-pricing.js';
import type { MerchandisingCatalogue } from './ports.js';

// F11's side of BR-F15-06 (F11.14): the children of one bundle unit for the checkout, with the
// §8.10.4 weights F15 allocates the parent's total by (step 5b), and the §8.10.2 price of a line
// with choices. Selections and components speak public ids here, as in the bundle handlers; the
// checkout gets raw variant ids back.

const FIXED: PriceDefinition = {
  price_strategy: 'fixed_price',
  discount_percent: null,
  discount_amounts: {},
  price_rounding: 'none',
};

const raw = (prefix: string, id: string): string | null => decodePublicId(prefix, id) ?? null;

async function componentsOf(environmentId: string, variantId: string): Promise<ComponentRow[]> {
  const rows = await db
    .select()
    .from(schema.bundleComponent)
    .where(
      and(
        eq(schema.bundleComponent.environment_id, environmentId),
        eq(schema.bundleComponent.bundle_variant_id, variantId),
      ),
    )
    .orderBy(asc(schema.bundleComponent.sort_order), asc(schema.bundleComponent.created_at));
  return rows.map((row) => ({
    id: encodePublicId('bco', row.id),
    component_variant_id:
      row.component_variant_id === null ? null : encodePublicId('var', row.component_variant_id),
    choice_group_id:
      row.choice_group_id === null ? null : encodePublicId('bcg', row.choice_group_id),
    quantity: row.quantity,
    is_optional: row.is_optional,
    default_selected: row.default_selected,
    optional_price_deltas: row.optional_price_deltas,
    allocation_weight: row.allocation_weight,
    sort_order: row.sort_order,
  }));
}

async function groupsOf(environmentId: string, productId: string) {
  return db
    .select()
    .from(schema.bundleChoiceGroup)
    .where(
      and(
        eq(schema.bundleChoiceGroup.environment_id, environmentId),
        eq(schema.bundleChoiceGroup.bundle_product_id, productId),
      ),
    );
}

async function definitionOf(environmentId: string, productId: string) {
  const [row] = await db
    .select()
    .from(schema.bundleDefinition)
    .where(
      and(
        eq(schema.bundleDefinition.environment_id, environmentId),
        eq(schema.bundleDefinition.product_id, productId),
      ),
    );
  return row ?? null;
}

/**
 * The rules of each group (public ids). An option of a `product_variants` group is a variant of
 * the group's product; `productOf` (raw variant → raw product) holds the variants the checkout
 * looked up. `matching` holds those of them that each `selector` group matches.
 */
function rulesOf(
  groups: readonly schema.BundleChoiceGroupRow[],
  productOf: ReadonlyMap<string, string>,
  matching: ReadonlyMap<string, readonly string[]> = new Map(),
): Map<string, GroupRules> {
  const rules = new Map<string, GroupRules>();
  for (const group of groups) {
    const options =
      group.option_source === 'product_variants' && group.option_product_id
        ? [...productOf]
            .filter(([, product]) => product === group.option_product_id)
            .map(([variant]) => encodePublicId('var', variant))
        : (matching.get(group.id) ?? group.option_variant_ids).map((id) =>
            encodePublicId('var', id),
          );
    rules.set(encodePublicId('bcg', group.id), {
      id: encodePublicId('bcg', group.id),
      min_choices: group.min_choices,
      max_choices: group.max_choices,
      allow_duplicates: group.allow_duplicates,
      options: new Set(options),
      // Keyed by public variant id, then channel (as the bundle handlers store them).
      option_surcharges: group.option_surcharges,
    });
  }
  return rules;
}

/** The choices as stored on the line: groups by id with their options sorted, then toggles. */
function normalized(choices: readonly BundleSelection[]): BundleSelection[] {
  const groups = choices.flatMap((choice) =>
    'choice_group_id' in choice
      ? [{ choice_group_id: choice.choice_group_id, variant_ids: [...choice.variant_ids].sort() }]
      : [],
  );
  const toggles = choices.flatMap((choice) => ('choice_group_id' in choice ? [] : [choice]));
  return [
    ...groups.sort((a, b) => a.choice_group_id.localeCompare(b.choice_group_id)),
    ...toggles.sort((a, b) => a.optional_component_id.localeCompare(b.optional_component_id)),
  ];
}

export class F11CheckoutBundles implements CheckoutBundles {
  readonly #catalogue: Pick<MerchandisingCatalogue, 'evaluate' | 'forProducts'>;

  constructor(
    catalogue: Pick<
      MerchandisingCatalogue,
      'evaluate' | 'forProducts'
    > = new F13MerchandisingCatalogue(),
  ) {
    this.#catalogue = catalogue;
  }

  /** §5.8 `selector` groups: which of the looked up variants each one offers (raw ids). */
  async #matching(
    groups: readonly schema.BundleChoiceGroupRow[],
    productOf: ReadonlyMap<string, string>,
  ): Promise<Map<string, string[]>> {
    const selectors = groups.flatMap((group) =>
      group.option_source === 'selector' && group.option_selector
        ? [{ id: group.id, selector: group.option_selector }]
        : [],
    );
    if (selectors.length === 0 || productOf.size === 0) return new Map();
    const facts = (await this.#catalogue.forProducts([...new Set(productOf.values())])).filter(
      (variant) => productOf.has(variant.variant_id),
    );
    return new Map(
      selectors.map(({ id, selector }) => [
        id,
        facts
          .filter((variant) => matchesSelector(this.#catalogue, selector, variant))
          .map((variant) => variant.variant_id),
      ]),
    );
  }

  async composition(
    context: OperationContext,
    bundle: { variantId: string; productId: string },
    variants: (
      variantIds: readonly string[],
    ) => Promise<ReadonlyMap<string, CheckoutBundleVariant | undefined>>,
    choices: readonly BundleSelection[] | null,
    field: string,
  ): Promise<{ children: CheckoutBundleChild[]; choices: BundleSelection[] | null }> {
    const environmentId = environmentOf(context).id;
    const components = await componentsOf(environmentId, bundle.variantId);
    if (components.length === 0) return { children: [], choices: null };
    const groups = await groupsOf(environmentId, bundle.productId);
    // The fixed components and the chosen options, looked up with their product.
    const named = new Set<string>();
    for (const component of components) {
      const id = component.component_variant_id && raw('var', component.component_variant_id);
      if (id) named.add(id);
    }
    for (const choice of choices ?? []) {
      if (!('choice_group_id' in choice)) continue;
      for (const option of choice.variant_ids) {
        const id = raw('var', option);
        if (id) named.add(id);
      }
    }
    const known = await variants([...named]);
    const productOf = new Map<string, string>();
    for (const [id, variant] of known) if (variant) productOf.set(id, variant.productId);
    const matching = await this.#matching(groups, productOf);
    let resolved;
    try {
      resolved = resolveChildren(
        components,
        rulesOf(groups, productOf, matching),
        choices ?? [],
        '',
      ).children;
    } catch (error) {
      if (error instanceof BundleResolveError) {
        throw merchandisingError(error.code, field, error.details);
      }
      throw error;
    }
    if (resolved.length === 0) return { children: [], choices: null };

    const definition = await definitionOf(environmentId, bundle.productId);
    const method: AllocationMethod = definition?.allocation_method ?? 'list_price';
    const cents = new Map<string, number>();
    for (const child of resolved) {
      const price = known.get(raw('var', child.variant_id) ?? '')?.price;
      if (price !== null && price !== undefined) cents.set(child.variant_id, toCents(price));
    }
    // `cost` needs `products:read_cost` per channel, which the checkout does not have: list price.
    const weights = allocationWeights(
      method === 'cost' ? 'list_price' : method,
      resolved,
      cents,
      new Map(),
    );
    return {
      children: resolved.map((child, index) => ({
        variantId: raw('var', child.variant_id) ?? child.variant_id,
        quantityPerBundle: child.quantity,
        componentId: raw('bco', child.component_id) ?? child.component_id,
        choiceGroupId: child.choice_group_id === null ? null : raw('bcg', child.choice_group_id),
        allocationWeight: String(weights[index] ?? 0),
      })),
      choices: choices === null ? null : normalized(choices),
    };
  }

  async unitPrice(
    environmentId: string,
    bundle: { variantId: string; productId: string },
    input: {
      channelId: string;
      choices: readonly BundleSelection[];
      fixed: string | null;
      prices: ReadonlyMap<string, string | null>;
    },
  ): Promise<string | null> {
    const components = await componentsOf(environmentId, bundle.variantId);
    const rules = rulesOf(await groupsOf(environmentId, bundle.productId), new Map());
    // The choices were validated when the line was added: each chosen option counts here.
    for (const choice of input.choices) {
      if (!('choice_group_id' in choice)) continue;
      const rule = rules.get(choice.choice_group_id);
      if (rule) rule.options = new Set([...rule.options, ...choice.variant_ids]);
    }
    const channel = encodePublicId('chn', input.channelId);
    let resolved;
    try {
      resolved = resolveChildren(components, rules, input.choices, channel);
    } catch (error) {
      if (error instanceof BundleResolveError) return null;
      throw error;
    }
    let sum: number | null = 0;
    for (const child of resolved.children) {
      const price = input.prices.get(raw('var', child.variant_id) ?? '');
      if (price === null || price === undefined) {
        sum = null;
        break;
      }
      sum += toCents(price) * child.quantity;
    }
    const definition = await definitionOf(environmentId, bundle.productId);
    const unit = bundleUnitPrice(
      definition ?? FIXED,
      channel,
      sum,
      input.fixed === null ? null : toCents(input.fixed),
      resolved.adjustments,
    );
    return unit === null ? null : fromCents(unit);
  }
}
