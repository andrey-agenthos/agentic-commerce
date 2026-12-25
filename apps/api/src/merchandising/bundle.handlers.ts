import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  inventoryAvailability,
  merchandisingError,
  productGet,
  storefrontProductGet,
  variantGet,
  variantUpdateChannelListings,
  type BundleChoiceGroup,
  type BundleComponent,
  type BundleDefinition,
  type BundlePrice,
  type bundleAvailability,
  type bundleChoiceGroupCreate,
  type bundleChoiceGroupDelete,
  type bundleChoiceGroupUpdate,
  type bundleGet,
  type bundleListContaining,
  type bundlePricePreview,
  type bundleSetComponents,
  type bundleUpdateDefinition,
  type StorefrontProduct,
  type storefrontBundleGet,
  type storefrontBundlePrice,
} from '@commerce/contracts';
import { and, asc, db, eq, inArray, newId, or, schema, sql } from '@commerce/db';
import { emit, environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { invoke } from '../gateway/invoke.js';
import { resolveStorefrontChannel } from '../storefront/channel.js';
import {
  allocate,
  allocationWeights,
  BundleResolveError,
  bundleUnitPrice,
  defaultSelections,
  fromCents,
  resolveChildren,
  toCents,
  type ComponentRow,
  type GroupRules,
  type Selection,
} from './bundle-pricing.js';
import { matchesSelector, optionsCache, selectorOptions } from './bundle-options.js';
import type { MerchandisingDependencies } from './ports.js';

// F11 §9.1.3 bundles (slice F11.13). The bundle_* tables are F11's; products, variants and their
// prices are F07's and are read and written only through F07 operations (`product.get`,
// `variant.get`, `variant.update_channel_listings`), availability through F10's.

type DefinitionRow = schema.BundleDefinitionRow;
type GroupRow = schema.BundleChoiceGroupRow;
type TranslationRow = schema.BundleChoiceGroupTranslationRow;
type ComponentDbRow = schema.BundleComponentRow;
type GroupInput = Parameters<OperationHandler<typeof bundleChoiceGroupUpdate>>[0];
type Product = Awaited<ReturnType<typeof loadProduct>>;
type Variant = Product['variants'][number];

const prd = (id: string) => encodePublicId('prd', id);
const variantId = (id: string) => encodePublicId('var', id);
const bcg = (id: string) => encodePublicId('bcg', id);
const bco = (id: string) => encodePublicId('bco', id);

const DEFAULT_DEFINITION = {
  bundle_kind: 'fixed',
  price_strategy: 'fixed_price',
  discount_percent: null,
  discount_amounts: {},
  price_rounding: 'none',
  allocation_method: 'list_price',
  return_policy: 'per_component',
  ship_together: true,
  show_components_on_documents: true,
  discountable: true,
  components_count_cache: 0,
  min_margin_percent: null,
  price_managed: false,
  version: 0,
} as const satisfies Partial<DefinitionRow>;

const actor = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

function rawId(prefix: string, value: string, field: string): string {
  const id = decodePublicId(prefix, value);
  if (!id) throw invalid(field, 'unknown_reference');
  return id;
}

async function loadProduct(handlers: OperationHandlers, id: string, context: OperationContext) {
  return invoke(handlers, productGet, { id }, context);
}

function presentDefinition(
  productId: string,
  row: Pick<DefinitionRow, keyof typeof DEFAULT_DEFINITION> | null,
): BundleDefinition {
  const value = row ?? DEFAULT_DEFINITION;
  return {
    product_id: prd(productId),
    bundle_kind: value.bundle_kind,
    price_strategy: value.price_strategy,
    discount_percent: value.discount_percent,
    discount_amounts: value.discount_amounts,
    price_rounding: value.price_rounding,
    allocation_method: value.allocation_method,
    return_policy: value.return_policy,
    ship_together: value.ship_together,
    show_components_on_documents: value.show_components_on_documents,
    discountable: value.discountable,
    components_count: value.components_count_cache,
    min_margin_percent: value.min_margin_percent,
    price_managed: value.price_managed,
    version: value.version,
  };
}

/** §5.9 the default-language text a translation was made from. */
const sourceHash = (row: Pick<GroupRow, 'name' | 'description'>) =>
  JSON.stringify([row.name, row.description]);

function presentGroup(
  row: GroupRow,
  translations: readonly TranslationRow[],
  publicSelector: (selector: Record<string, unknown>) => Record<string, unknown>,
): BundleChoiceGroup {
  return {
    id: bcg(row.id),
    bundle_product_id: prd(row.bundle_product_id),
    name: row.name,
    description: row.description,
    option_source: row.option_source,
    option_variant_ids: row.option_variant_ids.map(variantId),
    option_product_id: row.option_product_id === null ? null : prd(row.option_product_id),
    option_selector: row.option_selector === null ? null : publicSelector(row.option_selector),
    min_choices: row.min_choices,
    max_choices: row.max_choices,
    allow_duplicates: row.allow_duplicates,
    option_surcharges: row.option_surcharges,
    sort_order: row.sort_order,
    translations: translations
      .filter((entry) => entry.bundle_choice_group_id === row.id)
      .map((entry) => ({
        locale: entry.locale,
        name: entry.name,
        description: entry.description,
        status: entry.status,
        translated_by: entry.translated_by,
        is_outdated: entry.source_hash !== sourceHash(row),
      })),
    version: row.version,
  };
}

function presentComponent(row: ComponentDbRow): BundleComponent {
  return {
    id: bco(row.id),
    component_variant_id:
      row.component_variant_id === null ? null : variantId(row.component_variant_id),
    choice_group_id: row.choice_group_id === null ? null : bcg(row.choice_group_id),
    quantity: row.quantity,
    is_optional: row.is_optional,
    default_selected: row.default_selected,
    optional_price_deltas: row.optional_price_deltas,
    allocation_weight: row.allocation_weight,
    sort_order: row.sort_order,
  };
}

/** Components and selections speak public ids; resolution works on them as they are. */
function componentRow(row: ComponentDbRow): ComponentRow {
  const value = presentComponent(row);
  return { ...value, allocation_weight: row.allocation_weight };
}

export function bundleHandlers(handlers: OperationHandlers, deps: MerchandisingDependencies) {
  const selectorCache = optionsCache();

  async function bundleProduct(productRef: string, context: OperationContext) {
    const product = await loadProduct(handlers, productRef, context);
    if (product.product_type.kind !== 'bundle') throw invalid('product_id', 'not_a_bundle');
    return product;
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

  async function groupsOf(environmentId: string, productId: string) {
    return db
      .select()
      .from(schema.bundleChoiceGroup)
      .where(
        and(
          eq(schema.bundleChoiceGroup.environment_id, environmentId),
          eq(schema.bundleChoiceGroup.bundle_product_id, productId),
        ),
      )
      .orderBy(asc(schema.bundleChoiceGroup.sort_order), asc(schema.bundleChoiceGroup.created_at));
  }

  async function translationsOf(groups: readonly GroupRow[]) {
    if (groups.length === 0) return [];
    return db
      .select()
      .from(schema.bundleChoiceGroupTranslation)
      .where(
        inArray(
          schema.bundleChoiceGroupTranslation.bundle_choice_group_id,
          groups.map((group) => group.id),
        ),
      )
      .orderBy(asc(schema.bundleChoiceGroupTranslation.locale));
  }

  const present = (row: GroupRow, translations: readonly TranslationRow[]) =>
    presentGroup(row, translations, (selector) => deps.catalogue.publicSelector(selector));

  /** §5.9 the translations replace the stored ones. */
  async function writeTranslations(
    row: GroupRow,
    translations: NonNullable<GroupInput['translations']>,
  ) {
    const locales = new Set<string>();
    translations.forEach((translation, index) => {
      if (locales.has(translation.locale)) {
        throw invalid(`translations[${String(index)}].locale`, 'duplicate');
      }
      locales.add(translation.locale);
    });
    await db
      .delete(schema.bundleChoiceGroupTranslation)
      .where(eq(schema.bundleChoiceGroupTranslation.bundle_choice_group_id, row.id));
    if (translations.length === 0) return;
    await db.insert(schema.bundleChoiceGroupTranslation).values(
      translations.map((translation) => ({
        environment_id: row.environment_id,
        bundle_choice_group_id: row.id,
        locale: translation.locale,
        name: translation.name || null,
        description: translation.description || null,
        status: translation.status ?? ('published' as const),
        translated_by: translation.translated_by ?? ('human' as const),
        source_hash: sourceHash(row),
      })),
    );
  }

  async function componentsOf(environmentId: string, variantIds: readonly string[]) {
    if (variantIds.length === 0) return [];
    return db
      .select()
      .from(schema.bundleComponent)
      .where(
        and(
          eq(schema.bundleComponent.environment_id, environmentId),
          inArray(schema.bundleComponent.bundle_variant_id, [...variantIds]),
        ),
      )
      .orderBy(asc(schema.bundleComponent.sort_order));
  }

  /** The options of each group as public variant ids (§5.8); `cached` for the storefront. */
  async function groupRules(
    groups: readonly GroupRow[],
    context: OperationContext,
    { cached = false }: { cached?: boolean } = {},
  ) {
    const rules = new Map<string, GroupRules>();
    for (const group of groups) {
      let options = group.option_variant_ids.map(variantId);
      if (group.option_source === 'product_variants' && group.option_product_id) {
        const product = await loadProduct(handlers, prd(group.option_product_id), context);
        options = product.variants.map((variant) => variant.id);
      }
      const selector = group.option_selector;
      if (group.option_source === 'selector' && selector) {
        const load = () => selectorOptions(deps.catalogue, selector);
        const found = cached
          ? await selectorCache(`${group.id}:${String(group.version)}`, load)
          : await load();
        options = found.map(variantId);
      }
      rules.set(bcg(group.id), {
        id: bcg(group.id),
        min_choices: group.min_choices,
        max_choices: group.max_choices,
        allow_duplicates: group.allow_duplicates,
        options: new Set(options),
        option_surcharges: group.option_surcharges,
      });
    }
    return rules;
  }

  /** Listing price and cost of component variants in a channel (public ids, minor units). */
  async function componentPrices(
    ids: readonly string[],
    channel: string,
    context: OperationContext,
  ) {
    const prices = new Map<string, number>();
    const costs = new Map<string, number>();
    const unavailable: string[] = [];
    for (const id of new Set(ids)) {
      const variant = await invoke(handlers, variantGet, { id }, context);
      const listing = variant.channel_listings.find((entry) => entry.channel === channel);
      if (!listing?.purchasable) unavailable.push(id);
      if (listing?.price) prices.set(id, toCents(listing.price));
      if (listing?.cost) costs.set(id, toCents(listing.cost));
    }
    return { prices, costs, unavailable };
  }

  async function price(
    definition: DefinitionRow | null,
    bundleVariant: Variant,
    components: readonly ComponentDbRow[],
    rules: Map<string, GroupRules>,
    channel: string,
    selections: readonly Selection[] | null,
    context: OperationContext,
  ): Promise<{ preview: BundlePrice; unavailable: string[] }> {
    const value = definition ?? DEFAULT_DEFINITION;
    const rows = components.map(componentRow);
    const chosen = selections ?? defaultSelections(rows, rules);
    const { children, adjustments } = resolveChildren(rows, rules, chosen, channel);
    const listing = bundleVariant.channel_listings.find((entry) => entry.channel === channel);
    const { prices, costs, unavailable } = await componentPrices(
      children.map((child) => child.variant_id),
      channel,
      context,
    );
    const sum = children.every((child) => prices.has(child.variant_id))
      ? children.reduce(
          (acc, child) => acc + (prices.get(child.variant_id) ?? 0) * child.quantity,
          0,
        )
      : null;
    const fixed = listing?.price ? toCents(listing.price) : null;
    const unit = bundleUnitPrice(value, channel, sum, fixed, adjustments);
    const parts =
      unit === null
        ? []
        : allocate(unit, allocationWeights(value.allocation_method, children, prices, costs));
    return {
      preview: {
        channel_id: channel,
        currency: listing?.currency ?? '',
        unit_price: unit === null ? null : fromCents(unit),
        compare_at: sum === null ? null : fromCents(sum),
        savings: unit === null || sum === null ? null : fromCents(Math.max(0, sum - unit)),
        allocation: children.map((child, index) => ({
          variant_id: child.variant_id,
          quantity: child.quantity,
          amount: fromCents(parts[index] ?? 0),
        })),
      },
      unavailable,
    };
  }

  /**
   * BR-F11-20: managed prices follow the default selection in every listed channel. Returns how
   * many channel prices changed.
   */
  async function syncManagedPrices(productRef: string, context: OperationContext): Promise<number> {
    const environment = environmentOf(context);
    const product = await loadProduct(handlers, productRef, context);
    const productId = rawId('prd', product.id, 'product_id');
    const definition = await definitionOf(environment.id, productId);
    if (!definition?.price_managed) return 0;
    let written = 0;
    const rules = await groupRules(await groupsOf(environment.id, productId), context);
    const components = await componentsOf(
      environment.id,
      product.variants.map((variant) => rawId('var', variant.id, 'variant_id')),
    );
    for (const variant of product.variants) {
      const own = components.filter((row) => variantId(row.bundle_variant_id) === variant.id);
      if (own.length === 0) continue;
      const updates = [];
      for (const listing of variant.channel_listings) {
        try {
          const { preview } = await price(
            definition,
            variant,
            own,
            rules,
            listing.channel,
            null,
            context,
          );
          if (preview.unit_price !== null && preview.unit_price !== listing.price) {
            updates.push({
              channel: listing.channel,
              price: preview.unit_price,
              compare_at: preview.compare_at,
            });
          }
        } catch (error) {
          if (!(error instanceof BundleResolveError)) throw error;
        }
      }
      if (updates.length > 0) {
        await invoke(
          handlers,
          variantUpdateChannelListings,
          { id: variant.id, add_or_update: updates },
          context,
        );
        written += updates.length;
      }
    }
    return written;
  }

  async function changed(
    productId: string,
    what: 'definition' | 'components' | 'choice_groups',
    context: OperationContext,
  ) {
    await emit(context, 'bundle.updated', productId, {
      product_id: prd(productId),
      changed: what,
    });
  }

  async function assertComponentVariant(ref: string, context: OperationContext) {
    const variant = await invoke(handlers, variantGet, { id: ref }, context);
    const owner = await loadProduct(handlers, variant.product_id, context);
    if (owner.product_type.kind === 'bundle') {
      throw merchandisingError('BUNDLE_NESTING_NOT_ALLOWED', 'components', {
        variant_id: variant.id,
      });
    }
    if (owner.product_type.kind === 'gift_card') {
      throw invalid('components', 'gift_card_component', { variant_id: variant.id });
    }
    return rawId('var', variant.id, 'components');
  }

  /** §9.2.2: F07's storefront view of variants, per product, in the channel and locale. */
  function storefrontItems(
    channel: string | undefined,
    locale: string | undefined,
    context: OperationContext,
  ) {
    const products = new Map<string, Promise<StorefrontProduct | null>>();
    const productOf = (id: string) => {
      let found = products.get(id);
      if (!found) {
        found = invoke(handlers, storefrontProductGet, { id, channel, locale }, context).catch(
          (error: unknown) => {
            if (error instanceof ApiError && error.status === 404) return null;
            throw error;
          },
        );
        products.set(id, found);
      }
      return found;
    };
    return async (ref: string) => {
      const variant = await invoke(handlers, variantGet, { id: ref }, context);
      const product = await productOf(variant.product_id);
      const shown = product?.variants.find((entry) => entry.id === variant.id);
      const price = shown ? (shown.pricing.discounted_price ?? shown.pricing.price) : null;
      return {
        product:
          product && shown
            ? { id: product.id, name: product.name, slug: product.slug, image: product.thumbnail }
            : null,
        variant: {
          id: variant.id,
          name: shown?.name ?? variant.name ?? variant.sku ?? variant.id,
          unit_price: price,
          purchasable: shown?.purchasable ?? false,
        },
      };
    };
  }

  return {
    syncManagedPrices,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      const product = await bundleProduct(input.product_id, context);
      const productId = rawId('prd', product.id, 'product_id');
      const definition = await definitionOf(environment.id, productId);
      const groups = await groupsOf(environment.id, productId);
      const rules = await groupRules(groups, context);
      const components = await componentsOf(
        environment.id,
        product.variants.map((variant) => rawId('var', variant.id, 'variant_id')),
      );
      const variants = [];
      for (const variant of product.variants) {
        const own = components.filter((row) => variantId(row.bundle_variant_id) === variant.id);
        const prices: BundlePrice[] = [];
        if (own.length > 0) {
          for (const listing of variant.channel_listings) {
            try {
              const { preview } = await price(
                definition,
                variant,
                own,
                rules,
                listing.channel,
                null,
                context,
              );
              prices.push(preview);
            } catch (error) {
              if (!(error instanceof BundleResolveError)) throw error;
            }
          }
        }
        variants.push({ variant_id: variant.id, components: own.map(presentComponent), prices });
      }
      const translations = await translationsOf(groups);
      return {
        definition: presentDefinition(productId, definition),
        choice_groups: groups.map((group) => present(group, translations)),
        variants,
      };
    }) satisfies OperationHandler<typeof bundleGet>,

    updateDefinition: (async (input, context) => {
      const environment = environmentOf(context);
      const { product_id: productRef, expected_version: expected, ...patch } = input;
      const product = await bundleProduct(productRef, context);
      const productId = rawId('prd', product.id, 'product_id');
      const before = await definitionOf(environment.id, productId);
      assertExpectedVersion(before?.version ?? 0, expected);
      const merged = { ...(before ?? DEFAULT_DEFINITION), ...patch };
      if (merged.price_strategy === 'sum_minus_percent' && merged.discount_percent === null) {
        throw invalid('discount_percent', 'required');
      }
      if (
        merged.discount_percent !== null &&
        (Number(merged.discount_percent) <= 0 || Number(merged.discount_percent) >= 100)
      ) {
        throw invalid('discount_percent', 'out_of_range');
      }
      const values = { ...patch, price_managed: merged.price_strategy !== 'fixed_price' };
      const [row] = before
        ? await db
            .update(schema.bundleDefinition)
            .set({
              ...values,
              version: sql`${schema.bundleDefinition.version} + 1`,
              ...actor(context),
            })
            .where(eq(schema.bundleDefinition.id, before.id))
            .returning()
        : await db
            .insert(schema.bundleDefinition)
            .values({
              ...values,
              id: newId(),
              environment_id: environment.id,
              product_id: productId,
              created_by_type: context.principal.actor.type,
              created_by_id: context.principal.actor.id,
              ...actor(context),
            })
            .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await writeAudit(deps.audit, context, {
        operation: 'bundle.update_definition',
        action: before ? 'update' : 'create',
        resource: { type: 'bundle_definition', id: row.id },
        ...(before ? { before } : {}),
        after: row,
      });
      await changed(productId, 'definition', context);
      await syncManagedPrices(product.id, context);
      return presentDefinition(productId, row);
    }) satisfies OperationHandler<typeof bundleUpdateDefinition>,

    setComponents: (async (input, context) => {
      const environment = environmentOf(context);
      const bundleVariant = await invoke(
        handlers,
        variantGet,
        { id: input.bundle_variant_id },
        context,
      );
      const product = await bundleProduct(bundleVariant.product_id, context);
      const productId = rawId('prd', product.id, 'product_id');
      const bundleVariantId = rawId('var', bundleVariant.id, 'bundle_variant_id');
      const groups = new Set((await groupsOf(environment.id, productId)).map((group) => group.id));
      const definition = await definitionOf(environment.id, productId);
      const rows = [];
      for (const [index, component] of input.components.entries()) {
        const groupId = component.choice_group_id
          ? decodePublicId('bcg', component.choice_group_id)
          : undefined;
        if (component.choice_group_id && (!groupId || !groups.has(groupId))) {
          throw invalid(`components.${index}.choice_group_id`, 'unknown_reference');
        }
        if (
          definition?.allocation_method === 'manual_weight' &&
          component.allocation_weight === null
        ) {
          throw invalid(`components.${index}.allocation_weight`, 'required');
        }
        rows.push({
          id: newId(),
          environment_id: environment.id,
          bundle_variant_id: bundleVariantId,
          component_variant_id: component.component_variant_id
            ? await assertComponentVariant(component.component_variant_id, context)
            : null,
          choice_group_id: groupId ?? null,
          quantity: component.quantity,
          is_optional: component.is_optional,
          default_selected: component.default_selected,
          optional_price_deltas: component.optional_price_deltas,
          allocation_weight: component.allocation_weight,
          sort_order: component.sort_order ?? index,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          ...actor(context),
        });
      }
      const duplicates = new Set(
        rows.map((row) => row.component_variant_id ?? row.choice_group_id),
      );
      if (duplicates.size !== rows.length) throw invalid('components', 'duplicate_component');
      const before = await componentsOf(environment.id, [bundleVariantId]);
      await db
        .delete(schema.bundleComponent)
        .where(
          and(
            eq(schema.bundleComponent.environment_id, environment.id),
            eq(schema.bundleComponent.bundle_variant_id, bundleVariantId),
          ),
        );
      const saved =
        rows.length > 0 ? await db.insert(schema.bundleComponent).values(rows).returning() : [];
      if (definition) {
        await db
          .update(schema.bundleDefinition)
          .set({ components_count_cache: saved.length })
          .where(eq(schema.bundleDefinition.id, definition.id));
      }
      await writeAudit(deps.audit, context, {
        operation: 'bundle.set_components',
        action: 'update',
        resource: { type: 'product_variant', id: bundleVariantId },
        context: { before: before.length, after: saved.length },
      });
      await changed(productId, 'components', context);
      await syncManagedPrices(product.id, context);
      const ordered = [...saved].sort((a, b) => a.sort_order - b.sort_order);
      return { components: ordered.map(presentComponent) };
    }) satisfies OperationHandler<typeof bundleSetComponents>,

    createGroup: (async (input, context) => {
      const environment = environmentOf(context);
      const product = await bundleProduct(input.bundle_product_id, context);
      const productId = rawId('prd', product.id, 'bundle_product_id');
      const values = await groupValues(input, context);
      const [row] = await db
        .insert(schema.bundleChoiceGroup)
        .values({
          ...values,
          name: input.name,
          id: newId(),
          environment_id: environment.id,
          bundle_product_id: productId,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          ...actor(context),
        })
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      if (input.translations) await writeTranslations(row, input.translations);
      await writeAudit(deps.audit, context, {
        operation: 'bundle_choice_group.create',
        action: 'create',
        resource: { type: 'bundle_choice_group', id: row.id },
        after: row,
      });
      await changed(productId, 'choice_groups', context);
      return present(row, await translationsOf([row]));
    }) satisfies OperationHandler<typeof bundleChoiceGroupCreate>,

    updateGroup: (async (input, context) => {
      const environment = environmentOf(context);
      const before = await groupById(environment.id, input.id);
      assertExpectedVersion(before.version, input.expected_version);
      const values = await groupValues({ ...present(before, []), ...input }, context);
      const [row] = await db
        .update(schema.bundleChoiceGroup)
        .set({
          ...values,
          ...(input.name === undefined ? {} : { name: input.name }),
          version: sql`${schema.bundleChoiceGroup.version} + 1`,
          ...actor(context),
        })
        .where(eq(schema.bundleChoiceGroup.id, before.id))
        .returning();
      if (!row) throw notFound();
      if (input.translations) await writeTranslations(row, input.translations);
      await writeAudit(deps.audit, context, {
        operation: 'bundle_choice_group.update',
        action: 'update',
        resource: { type: 'bundle_choice_group', id: row.id },
        before,
        after: row,
      });
      await changed(row.bundle_product_id, 'choice_groups', context);
      await syncManagedPrices(prd(row.bundle_product_id), context);
      return present(row, await translationsOf([row]));
    }) satisfies OperationHandler<typeof bundleChoiceGroupUpdate>,

    deleteGroup: (async (input, context) => {
      const environment = environmentOf(context);
      const before = await groupById(environment.id, input.id);
      const [used] = await db
        .select({ id: schema.bundleComponent.id })
        .from(schema.bundleComponent)
        .where(eq(schema.bundleComponent.choice_group_id, before.id))
        .limit(1);
      if (used)
        throw new ApiError({ code: 'DEPENDENCY', details: { reason: 'used_by_components' } });
      await db.delete(schema.bundleChoiceGroup).where(eq(schema.bundleChoiceGroup.id, before.id));
      await writeAudit(deps.audit, context, {
        operation: 'bundle_choice_group.delete',
        action: 'delete',
        resource: { type: 'bundle_choice_group', id: before.id },
        before,
      });
      await changed(before.bundle_product_id, 'choice_groups', context);
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof bundleChoiceGroupDelete>,

    pricePreview: (async (input, context) => {
      const environment = environmentOf(context);
      const bundleVariant = await invoke(
        handlers,
        variantGet,
        { id: input.bundle_variant_id },
        context,
      );
      const product = await bundleProduct(bundleVariant.product_id, context);
      const productId = rawId('prd', product.id, 'bundle_variant_id');
      const definition = await definitionOf(environment.id, productId);
      const rules = await groupRules(await groupsOf(environment.id, productId), context);
      const components = await componentsOf(environment.id, [
        rawId('var', bundleVariant.id, 'bundle_variant_id'),
      ]);
      try {
        const { unavailable, preview } = await price(
          definition,
          bundleVariant,
          components,
          rules,
          input.channel_id,
          input.selections.length > 0 ? input.selections : null,
          context,
        );
        if (unavailable.length > 0) {
          throw merchandisingError('BUNDLE_COMPONENT_UNAVAILABLE', 'selections', {
            variant_ids: unavailable,
          });
        }
        return preview;
      } catch (error) {
        if (error instanceof BundleResolveError) {
          throw merchandisingError(error.code, 'selections', error.details);
        }
        throw error;
      }
    }) satisfies OperationHandler<typeof bundlePricePreview>,

    availability: (async (input, context) => {
      const environment = environmentOf(context);
      const bundleVariant = await invoke(
        handlers,
        variantGet,
        { id: input.bundle_variant_id },
        context,
      );
      const [own] = (
        await invoke(
          handlers,
          inventoryAvailability,
          { variant_ids: [bundleVariant.id], channel_id: input.channel_id },
          context,
        )
      ).items;
      const required = (
        await componentsOf(environment.id, [rawId('var', bundleVariant.id, 'bundle_variant_id')])
      ).filter((row) => row.component_variant_id !== null && !row.is_optional);
      let limiting: string | null = null;
      if (required.length > 0) {
        const parts = await invoke(
          handlers,
          inventoryAvailability,
          {
            variant_ids: required.map((row) => variantId(row.component_variant_id ?? '')),
            channel_id: input.channel_id,
          },
          context,
        );
        let least = Infinity;
        for (const row of required) {
          const item = parts.items.find(
            (entry) => entry.variant_id === variantId(row.component_variant_id ?? ''),
          );
          const units =
            item?.max_purchasable === null || item === undefined
              ? Infinity
              : Math.floor(item.max_purchasable / row.quantity);
          if (units < least) {
            least = units;
            limiting = item?.variant_id ?? null;
          }
        }
      }
      return {
        available_quantity: own?.max_purchasable ?? null,
        is_available: own?.is_available ?? false,
        limiting_component: limiting,
      };
    }) satisfies OperationHandler<typeof bundleAvailability>,

    listContaining: (async (input, context) => {
      const environment = environmentOf(context);
      const variant = await invoke(handlers, variantGet, { id: input.variant_id }, context);
      const raw = rawId('var', variant.id, 'variant_id');
      const productId = rawId('prd', variant.product_id, 'variant_id');
      const listed = await db
        .select({ id: schema.bundleChoiceGroup.id })
        .from(schema.bundleChoiceGroup)
        .where(
          and(
            eq(schema.bundleChoiceGroup.environment_id, environment.id),
            or(
              sql`${raw}::uuid = any(${schema.bundleChoiceGroup.option_variant_ids})`,
              eq(schema.bundleChoiceGroup.option_product_id, productId),
            ),
          ),
        );
      const bySelector = await db
        .select({
          id: schema.bundleChoiceGroup.id,
          selector: schema.bundleChoiceGroup.option_selector,
        })
        .from(schema.bundleChoiceGroup)
        .where(
          and(
            eq(schema.bundleChoiceGroup.environment_id, environment.id),
            eq(schema.bundleChoiceGroup.option_source, 'selector'),
          ),
        );
      const facts =
        bySelector.length === 0
          ? undefined
          : (await deps.catalogue.forProducts([productId])).find(
              (entry) => entry.variant_id === raw,
            );
      const groups = [
        ...listed,
        ...bySelector.filter(
          ({ selector }) =>
            facts !== undefined &&
            selector !== null &&
            matchesSelector(deps.catalogue, selector, facts),
        ),
      ];
      const rows = await db
        .selectDistinct({ bundle_variant_id: schema.bundleComponent.bundle_variant_id })
        .from(schema.bundleComponent)
        .where(
          and(
            eq(schema.bundleComponent.environment_id, environment.id),
            groups.length > 0
              ? or(
                  eq(schema.bundleComponent.component_variant_id, raw),
                  inArray(
                    schema.bundleComponent.choice_group_id,
                    groups.map((group) => group.id),
                  ),
                )
              : eq(schema.bundleComponent.component_variant_id, raw),
          ),
        );
      const items = [];
      for (const row of rows) {
        const bundle = await invoke(
          handlers,
          variantGet,
          { id: variantId(row.bundle_variant_id) },
          context,
        );
        items.push({ bundle_product_id: bundle.product_id, bundle_variant_id: bundle.id });
      }
      return { items };
    }) satisfies OperationHandler<typeof bundleListContaining>,

    storefrontGet: (async (input, context) => {
      const environment = environmentOf(context);
      const shown = await invoke(
        handlers,
        storefrontProductGet,
        { id: input.id, channel: input.channel, locale: input.locale },
        context,
      );
      if (shown.product_type.kind !== 'bundle') throw invalid('id', 'not_a_bundle');
      const { id: rawChannelId, locale } = await resolveStorefrontChannel(context, {
        channel: input.channel,
        locale: input.locale,
      });
      const channelId = encodePublicId('chn', rawChannelId);
      const product = await loadProduct(handlers, shown.id, context);
      const productId = rawId('prd', product.id, 'id');
      const definition = await definitionOf(environment.id, productId);
      const groups = await groupsOf(environment.id, productId);
      const rules = await groupRules(groups, context, { cached: true });
      const translations = (await translationsOf(groups)).filter(
        (entry) => entry.locale === locale && entry.status === 'published',
      );
      const components = await componentsOf(
        environment.id,
        product.variants.map((variant) => rawId('var', variant.id, 'id')),
      );
      const item = storefrontItems(input.channel, input.locale, context);
      const variants = [];
      for (const visible of shown.variants) {
        const variant = product.variants.find((entry) => entry.id === visible.id);
        if (!variant) continue;
        const own = components.filter((row) => variantId(row.bundle_variant_id) === variant.id);
        let preview: BundlePrice | null = null;
        if (own.length > 0) {
          try {
            ({ preview } = await price(definition, variant, own, rules, channelId, null, context));
          } catch (error) {
            if (!(error instanceof BundleResolveError)) throw error;
          }
        }
        const fixed = [];
        for (const row of own) {
          if (row.component_variant_id === null) continue;
          fixed.push({
            ...(await item(variantId(row.component_variant_id))),
            quantity: row.quantity,
            is_optional: row.is_optional,
            default_selected: row.default_selected,
          });
        }
        variants.push({
          variant_id: variant.id,
          price: preview && {
            currency: preview.currency,
            unit_price: preview.unit_price,
            compare_at: preview.compare_at,
            savings: preview.savings,
          },
          components: fixed,
        });
      }
      const choiceGroups = [];
      for (const group of groups) {
        const options = [];
        for (const option of rules.get(bcg(group.id))?.options ?? []) {
          const found = await item(option);
          if (found.product) options.push(found);
        }
        const translation = translations.find((entry) => entry.bundle_choice_group_id === group.id);
        choiceGroups.push({
          id: bcg(group.id),
          name: translation?.name ?? group.name,
          description: translation?.description ?? group.description,
          min_choices: group.min_choices,
          max_choices: group.max_choices,
          options,
        });
      }
      const value = definition ?? DEFAULT_DEFINITION;
      return {
        product_id: product.id,
        bundle_kind: value.bundle_kind,
        price_strategy: value.price_strategy,
        variants,
        choice_groups: choiceGroups,
      };
    }) satisfies OperationHandler<typeof storefrontBundleGet>,

    /** §9.2.3: the price of the shopper's choices, as F15 step 1 charges it (F11.14). */
    storefrontPrice: (async (input, context) => {
      const environment = environmentOf(context);
      const shown = await invoke(
        handlers,
        storefrontProductGet,
        { id: input.id, channel: input.channel, locale: input.locale },
        context,
      );
      if (shown.product_type.kind !== 'bundle') throw invalid('id', 'not_a_bundle');
      const visible = shown.variants.find((entry) => entry.id === (input.variant_id ?? entry.id));
      if (!visible) throw notFound('variant_id');
      const channelId = encodePublicId(
        'chn',
        (await resolveStorefrontChannel(context, { channel: input.channel, locale: input.locale }))
          .id,
      );
      const product = await loadProduct(handlers, shown.id, context);
      const variant = product.variants.find((entry) => entry.id === visible.id);
      if (!variant) throw notFound('variant_id');
      const productId = rawId('prd', product.id, 'id');
      const definition = await definitionOf(environment.id, productId);
      const rules = await groupRules(await groupsOf(environment.id, productId), context, {
        cached: true,
      });
      const components = await componentsOf(environment.id, [rawId('var', variant.id, 'id')]);
      try {
        const { preview } = await price(
          definition,
          variant,
          components,
          rules,
          channelId,
          input.selections.length > 0 ? input.selections : null,
          context,
        );
        return {
          currency: preview.currency,
          unit_price: preview.unit_price,
          compare_at: preview.compare_at,
          savings: preview.savings,
        };
      } catch (error) {
        if (error instanceof BundleResolveError) {
          throw merchandisingError(error.code, 'selections', error.details);
        }
        throw error;
      }
    }) satisfies OperationHandler<typeof storefrontBundlePrice>,
  };

  async function groupById(environmentId: string, ref: string) {
    const id = decodePublicId('bcg', ref);
    if (!id) throw notFound('id');
    const [row] = await db
      .select()
      .from(schema.bundleChoiceGroup)
      .where(
        and(
          eq(schema.bundleChoiceGroup.environment_id, environmentId),
          eq(schema.bundleChoiceGroup.id, id),
        ),
      );
    if (!row) throw notFound('id');
    return row;
  }

  /** §5.8 checks and the stored form of a group's options (raw ids). */
  async function groupValues(
    input: {
      description?: string | null | undefined;
      option_source?: GroupRow['option_source'] | undefined;
      option_variant_ids?: string[] | undefined;
      option_product_id?: string | null | undefined;
      option_selector?: Record<string, unknown> | null | undefined;
      min_choices?: number | undefined;
      max_choices?: number | undefined;
      allow_duplicates?: boolean | undefined;
      option_surcharges?: Record<string, Record<string, string>> | undefined;
      sort_order?: number | undefined;
    },
    context: OperationContext,
  ) {
    const source = input.option_source ?? 'variants';
    const min = input.min_choices ?? 1;
    const max = input.max_choices ?? Math.max(min, 1);
    if (max < min) throw invalid('max_choices', 'below_min_choices');
    const options: string[] = [];
    for (const ref of input.option_variant_ids ?? []) {
      options.push(await assertComponentVariant(ref, context));
    }
    let optionProduct: string | null = null;
    let optionSelector: Record<string, unknown> | null = null;
    if (source === 'product_variants') {
      if (!input.option_product_id) throw invalid('option_product_id', 'required');
      const product = await loadProduct(handlers, input.option_product_id, context);
      if (product.product_type.kind === 'bundle') {
        throw merchandisingError('BUNDLE_NESTING_NOT_ALLOWED', 'option_product_id');
      }
      optionProduct = rawId('prd', product.id, 'option_product_id');
    } else if (source === 'selector') {
      if (!input.option_selector) throw invalid('option_selector', 'required');
      const checked = await deps.catalogue.validateSelector(
        input.option_selector,
        'option_selector',
      );
      if (checked.normalized === null) {
        const first = checked.errors[0];
        throw invalid(first?.path ?? 'option_selector', first?.reason ?? 'invalid_predicate', {
          issues: checked.errors,
        });
      }
      optionSelector = checked.normalized;
    } else if (options.length === 0) {
      throw invalid('option_variant_ids', 'required');
    }
    return {
      description: input.description ?? null,
      option_source: source,
      option_variant_ids: source === 'variants' ? options : [],
      option_product_id: optionProduct,
      option_selector: optionSelector,
      min_choices: min,
      max_choices: max,
      allow_duplicates: input.allow_duplicates ?? true,
      option_surcharges: input.option_surcharges ?? {},
      ...(input.sort_order === undefined ? {} : { sort_order: input.sort_order }),
    };
  }
}
