import {
  ApiError,
  checkoutError,
  decodePublicId,
  encodePublicId,
  MAX_LINE_QUANTITY,
  merchandisingError,
  type BundleSelection,
  type STOREFRONT_LINE_SOURCES,
} from '@commerce/contracts';
import { db, eq, inArray, schema, sql } from '@commerce/db';
import type { CheckoutSettings } from './settings.js';
import { openAmountOf, validateGiftCardLine } from '../discounts/gift-card-line.js';
import { actorColumns, assertStorefrontMetadata, type CheckoutRow, type LineRow } from './store.js';
import type { OperationContext } from '../gateway/handlers.js';
import type {
  CheckoutBundleChild,
  CheckoutBundles,
  CheckoutCatalog,
  CheckoutVariant,
} from './ports.js';

// F15 §8.3 line operations: add (with the §5.2 merge key), update (quantity, metadata, variant of
// the same product) and delete. Validation per BR-F15-02 (line count), BR-F15-03 (quantity) and
// BR-F15-04 (purchasable variant); prices are set by the recalculation that follows. A bundle
// variant becomes a `bundle_parent` line with one `bundle_component` child per component of its
// F11 composition (BR-F15-06); the children follow the parent's quantity.

export type LinesChanged = { added: string[]; removed: string[]; quantity_changed: string[] };

export const noLineChanges = (): LinesChanged => ({ added: [], removed: [], quantity_changed: [] });

export const hasLineChanges = (c: LinesChanged) =>
  c.added.length + c.removed.length + c.quantity_changed.length > 0;

type Metadata = Record<string, unknown>;

/** Canonical JSON (sorted keys): equal metadata compare equal (§5.2 merge key). */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.entries(value as Metadata)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
    .join(',')}}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type LineContext = {
  context: OperationContext;
  checkout: CheckoutRow;
  settings: CheckoutSettings;
  catalog: CheckoutCatalog;
  bundles: CheckoutBundles;
  now: Date;
};

/** BR-F15-04: the variant may be bought in the channel, else VARIANT_NOT_AVAILABLE. */
function assertPurchasable(variant: CheckoutVariant | undefined, field: string): CheckoutVariant {
  if (!variant) throw checkoutError('VARIANT_NOT_AVAILABLE', field, { reason: 'not_found' });
  if (variant.reason === 'early_access') {
    throw checkoutError('EARLY_ACCESS_REQUIRED', field, {
      tier: variant.earlyAccess?.tierName ?? null,
      opens_at: variant.earlyAccess?.opensAt ?? null,
    });
  }
  if (!variant.purchasable) {
    throw checkoutError('VARIANT_NOT_AVAILABLE', field, { reason: variant.reason });
  }
  return variant;
}

/** BR-F15-03 on input: min, increment and max (channel cap, variant max per checkout). */
export function assertQuantity(
  quantity: number,
  variant: CheckoutVariant,
  settings: CheckoutSettings,
  field: string,
): void {
  const max = Math.min(
    settings.max_quantity_per_line ?? MAX_LINE_QUANTITY,
    variant.maxQuantity ?? MAX_LINE_QUANTITY,
    MAX_LINE_QUANTITY,
  );
  const details = {
    min_quantity: variant.minQuantity,
    max_quantity: max,
    quantity_increment: variant.quantityIncrement,
  };
  if (quantity < variant.minQuantity) {
    throw checkoutError('QUANTITY_INVALID', field, { reason: 'below_minimum', ...details });
  }
  if (quantity > max) {
    throw checkoutError('QUANTITY_INVALID', field, { reason: 'above_maximum', ...details });
  }
  if (quantity % variant.quantityIncrement !== 0) {
    throw checkoutError('QUANTITY_INVALID', field, {
      reason: 'not_multiple_of_increment',
      ...details,
    });
  }
}

const decodeVariant = (ref: string): string | undefined => decodePublicId('var', ref);

/** What F13 checks a gift card line against (an open amount needs `metadata.gift_card.amount`). */
const giftCardTarget = (lc: LineContext, variant: CheckoutVariant) => ({
  variant,
  environmentId: lc.checkout.environment_id,
  currency: lc.checkout.currency,
});

/** The snapshot columns of a line from its variant (refreshed again on every recalculation). */
const snapshot = (variant: CheckoutVariant, metadata?: unknown) => ({
  variant_id: variant.variantId,
  product_id: variant.productId,
  product_name: variant.productName,
  variant_name: variant.variantName,
  sku: variant.sku,
  is_shipping_required: variant.isShippingRequired,
  unit_weight_grams: variant.weightGrams,
  tax_class_id: variant.taxClassId,
  thumbnail_asset_id: variant.thumbnailAssetId,
  compare_at_unit_price_amount: variant.compareAt,
  // An open-amount gift card costs the amount the shopper entered (F13 §8.11.5).
  base_unit_price_amount: variant.isOpenAmount
    ? (openAmountOf(metadata) ?? '0')
    : (variant.price ?? '0'),
});

async function variantsOf(
  lc: LineContext,
  refs: readonly { ref: string }[],
): Promise<Map<string, CheckoutVariant>> {
  const ids = refs.flatMap(({ ref }) => {
    const id = decodeVariant(ref);
    return id === undefined ? [] : [id];
  });
  return lc.catalog.variants(
    lc.checkout.channel_id,
    [...new Set(ids)],
    lc.now,
    lc.checkout.customer_id,
  );
}

function lookup(
  variants: Map<string, CheckoutVariant>,
  ref: string,
  field: string,
): CheckoutVariant {
  const id = decodeVariant(ref);
  return assertPurchasable(id === undefined ? undefined : variants.get(id), field);
}

function assertLineCount(count: number, settings: CheckoutSettings): void {
  if (count > settings.max_lines) {
    throw checkoutError('MAX_LINES_REACHED', 'lines', { max_lines: settings.max_lines });
  }
}

/** What a child line keeps of its bundle (F15 §5 `bundle_component_ref`). */
type ComponentRef = {
  bundle_component_id: string;
  bundle_choice_group_id: string | null;
  allocation_weight: string;
  quantity_per_bundle: number;
};

type Bundle = {
  children: CheckoutBundleChild[];
  variants: Map<string, CheckoutVariant>;
  /** The normalized `bundle_choices` kept on the parent (null without choices). */
  choices: BundleSelection[] | null;
};

/** BR-F15-06: the F11 composition of a bundle variant, every component purchasable. */
async function bundleOf(
  lc: LineContext,
  variant: CheckoutVariant,
  choices: readonly BundleSelection[] | null,
  at: string,
): Promise<Bundle> {
  const field = `${at}.variant_id`;
  const variants = new Map<string, CheckoutVariant>();
  const composed = await lc.bundles.composition(
    lc.context,
    { variantId: variant.variantId, productId: variant.productId },
    async (ids) => {
      const found = await lc.catalog.variants(
        lc.checkout.channel_id,
        ids,
        lc.now,
        lc.checkout.customer_id,
      );
      for (const [id, child] of found) variants.set(id, child);
      return new Map(
        ids.map((id) => {
          const child = found.get(id);
          return [id, child && { price: child.price, productId: child.productId }];
        }),
      );
    },
    choices,
    `${at}.bundle_choices`,
  );
  const children = composed.children;
  if (children.length === 0) {
    throw merchandisingError('BUNDLE_COMPONENT_UNAVAILABLE', field, { reason: 'no_components' });
  }
  for (const child of children) {
    const found = variants.get(child.variantId);
    if (!found?.purchasable) {
      throw merchandisingError('BUNDLE_COMPONENT_UNAVAILABLE', field, {
        component_variant_id: encodePublicId('var', child.variantId),
        reason: found?.reason ?? 'not_found',
      });
    }
  }
  return { children, variants, choices: composed.choices };
}

/** Units of a child per one bundle (its `bundle_component_ref`, else from the stored quantities). */
export const perBundle = (child: LineRow, parent: LineRow): number => {
  const ref = child.bundle_component_ref as Partial<ComponentRef> | null;
  return ref?.quantity_per_bundle ?? Math.max(1, Math.round(child.quantity / parent.quantity));
};

/** BR-F15-06: a parent's quantity cascades to its children. */
async function cascadeQuantity(
  lc: LineContext,
  existing: readonly LineRow[],
  parent: LineRow,
  quantity: number,
  changed: LinesChanged,
): Promise<void> {
  for (const child of existing) {
    if (child.bundle_parent_line_id !== parent.id) continue;
    const next = perBundle(child, parent) * quantity;
    if (next === child.quantity) continue;
    await db
      .update(schema.checkoutLine)
      .set({
        quantity: next,
        ...actorColumns(lc.context, 'updated'),
        version: sql`${schema.checkoutLine.version} + 1`,
      })
      .where(eq(schema.checkoutLine.id, child.id));
    changed.quantity_changed.push(child.id);
  }
}

export type LineAddInput = {
  variant_id: string;
  quantity: number;
  metadata?: Metadata | undefined;
  force_new_line?: boolean | undefined;
  added_from?: (typeof STOREFRONT_LINE_SOURCES)[number] | undefined;
  recommendation_placement_id?: string | undefined;
  bundle_choices?: BundleSelection[] | undefined;
};

/** The stored choices of a bundle parent (F15 build notes, `bundle_component_ref`). */
export function choicesOf(line: LineRow): BundleSelection[] | null {
  const ref = line.bundle_component_ref as { bundle_choices?: BundleSelection[] } | null;
  return line.line_kind === 'bundle_parent' ? (ref?.bundle_choices ?? null) : null;
}

/** The merge key of a line: its metadata and, for a bundle, its choices. */
const slotKey = (metadata: unknown, choices: readonly BundleSelection[] | null): string =>
  `${canonical(metadata)}|${canonical(choices)}`;

export type LineResult = { input_index: number; line_id: string; quantity_added: number };

type Slot = {
  /** The existing line, or null for a line this call creates. */
  line: LineRow | null;
  id: string | null;
  variant: CheckoutVariant;
  key: string;
  /** A slot of `force_new_line` never takes other inputs. */
  mergeable: boolean;
  quantity: number;
  input: LineAddInput | null;
  inputs: { index: number; quantity: number }[];
  /** The composition of a new bundle line (BR-F15-06). */
  bundle: Bundle | null;
};

/** §8.3 `lines_add`: all or nothing; inputs equal to a line (merge key) add to its quantity. */
export async function addLines(
  lc: LineContext,
  existing: readonly LineRow[],
  inputs: readonly LineAddInput[],
  changed: LinesChanged,
  field = 'lines',
): Promise<LineResult[]> {
  const variants = await variantsOf(
    lc,
    inputs.map((input) => ({ ref: input.variant_id })),
  );
  const slots: Slot[] = existing.flatMap((line) => {
    const variant = line.variant_id ? variants.get(line.variant_id) : undefined;
    const mergeable =
      (line.line_kind === 'standard' || line.line_kind === 'bundle_parent') &&
      line.price_override_amount === null &&
      line.bundle_parent_line_id === null;
    return variant && mergeable
      ? [
          {
            line,
            id: line.id,
            variant,
            key: slotKey(line.metadata, choicesOf(line)),
            mergeable,
            quantity: line.quantity,
            input: null,
            inputs: [],
            bundle: null,
          },
        ]
      : [];
  });
  let count = existing.length;
  const bundles = new Map<string, Bundle>();

  for (const [index, input] of inputs.entries()) {
    const at = `${field}.${String(index)}`;
    const variant = lookup(variants, input.variant_id, `${at}.variant_id`);
    const metadata = input.metadata ?? {};
    assertStorefrontMetadata(metadata, `${at}.metadata`);
    await validateGiftCardLine(metadata, `${at}.metadata`, lc.now, giftCardTarget(lc, variant));
    let bundle: Bundle | null = null;
    if (variant.productKind === 'bundle') {
      const cacheKey = `${variant.variantId}|${canonical(input.bundle_choices ?? null)}`;
      bundle =
        bundles.get(cacheKey) ?? (await bundleOf(lc, variant, input.bundle_choices ?? null, at));
      bundles.set(cacheKey, bundle);
    } else if (input.bundle_choices !== undefined) {
      throw new ApiError({
        code: 'INVALID',
        field: `${at}.bundle_choices`,
        details: { reason: 'not_a_bundle' },
      });
    }
    const key = slotKey(metadata, bundle?.choices ?? null);
    let slot =
      input.force_new_line === true
        ? undefined
        : slots.find(
            (s) => s.mergeable && s.variant.variantId === variant.variantId && s.key === key,
          );
    if (!slot) {
      slot = {
        line: null,
        id: null,
        variant,
        key,
        mergeable: input.force_new_line !== true,
        quantity: 0,
        input,
        inputs: [],
        bundle,
      };
      slots.push(slot);
      count += 1 + (bundle?.children.length ?? 0);
    }
    slot.quantity += input.quantity;
    slot.inputs.push({ index, quantity: input.quantity });
    assertQuantity(slot.quantity, variant, lc.settings, `${at}.quantity`);
  }
  assertLineCount(count, lc.settings);

  let sortIndex = existing.reduce((max, line) => Math.max(max, line.sort_index), -1);
  const results: LineResult[] = [];
  for (const slot of slots) {
    if (slot.inputs.length === 0) continue;
    if (slot.line) {
      await db
        .update(schema.checkoutLine)
        .set({
          quantity: slot.quantity,
          ...actorColumns(lc.context, 'updated'),
          version: sql`${schema.checkoutLine.version} + 1`,
        })
        .where(eq(schema.checkoutLine.id, slot.line.id));
      changed.quantity_changed.push(slot.line.id);
      if (slot.line.line_kind === 'bundle_parent') {
        await cascadeQuantity(lc, existing, slot.line, slot.quantity, changed);
      }
    } else {
      const input = slot.input as LineAddInput;
      const placement = input.recommendation_placement_id;
      sortIndex += 1;
      const [row] = await db
        .insert(schema.checkoutLine)
        .values({
          checkout_id: lc.checkout.id,
          ...snapshot(slot.variant, input.metadata),
          line_kind: slot.bundle ? 'bundle_parent' : 'standard',
          quantity: slot.quantity,
          sort_index: sortIndex,
          added_from: input.added_from ?? 'storefront',
          recommendation_placement_id: placement && UUID.test(placement) ? placement : null,
          metadata: input.metadata ?? {},
          bundle_component_ref: slot.bundle?.choices
            ? { bundle_choices: slot.bundle.choices }
            : null,
          ...actorColumns(lc.context, 'created'),
        })
        .returning({ id: schema.checkoutLine.id });
      slot.id = (row as { id: string }).id;
      changed.added.push(slot.id);
      for (const child of slot.bundle?.children ?? []) {
        sortIndex += 1;
        const ref: ComponentRef = {
          bundle_component_id: child.componentId,
          bundle_choice_group_id: child.choiceGroupId,
          allocation_weight: child.allocationWeight,
          quantity_per_bundle: child.quantityPerBundle,
        };
        const [component] = await db
          .insert(schema.checkoutLine)
          .values({
            checkout_id: lc.checkout.id,
            ...snapshot(slot.bundle?.variants.get(child.variantId) as CheckoutVariant),
            base_unit_price_amount: '0',
            line_kind: 'bundle_component',
            bundle_parent_line_id: slot.id,
            bundle_component_ref: ref,
            quantity: child.quantityPerBundle * slot.quantity,
            sort_index: sortIndex,
            added_from: input.added_from ?? 'storefront',
            metadata: {},
            ...actorColumns(lc.context, 'created'),
          })
          .returning({ id: schema.checkoutLine.id });
        changed.added.push((component as { id: string }).id);
      }
    }
    for (const entry of slot.inputs) {
      results.push({
        input_index: entry.index,
        line_id: slot.id as string,
        quantity_added: entry.quantity,
      });
    }
  }
  return results.sort((a, b) => a.input_index - b.input_index);
}

const decodeLine = (lines: readonly LineRow[], ref: string, field: string): LineRow => {
  const id = decodePublicId('chl', ref);
  const line = id === undefined ? undefined : lines.find((l) => l.id === id);
  if (!line) throw checkoutError('LINE_NOT_FOUND', field);
  return line;
};

/** Gift lines belong to the pipeline (BR-F15-05), components to their bundle (BR-F15-06). */
const assertEditable = (line: LineRow, field: string) => {
  if (line.is_gift || line.line_kind === 'bundle_component') {
    throw checkoutError('LINE_NOT_EDITABLE', field, { line_kind: line.line_kind });
  }
};

export type LineUpdateInput = {
  line_id: string;
  quantity?: number | undefined;
  metadata?: Metadata | undefined;
  variant_id?: string | undefined;
};

/** §8.3 `lines_update`: quantity (0 deletes), metadata, variant of the same product. */
export async function updateLines(
  lc: LineContext,
  existing: readonly LineRow[],
  inputs: readonly LineUpdateInput[],
  changed: LinesChanged,
): Promise<void> {
  const targets = inputs.map((input, index) => {
    const at = `lines.${String(index)}`;
    const line = decodeLine(existing, input.line_id, `${at}.line_id`);
    assertEditable(line, `${at}.line_id`);
    return { input, line, at };
  });
  const refs = targets.flatMap(({ input, line }) => [
    ...(input.variant_id ? [{ ref: input.variant_id }] : []),
    ...(line.variant_id ? [{ ref: encodePublicId('var', line.variant_id) }] : []),
  ]);
  const variants = await variantsOf(lc, refs);
  const removed: string[] = [];
  for (const { input, line, at } of targets) {
    if (input.quantity === 0) {
      removed.push(line.id);
      continue;
    }
    let variant = line.variant_id ? variants.get(line.variant_id) : undefined;
    const wasOpenAmount = variant?.isOpenAmount === true;
    const set: Partial<typeof schema.checkoutLine.$inferInsert> = {};
    if (input.variant_id !== undefined && line.line_kind === 'bundle_parent') {
      // BR-F15-06: another bundle variant is another composition; remove and add instead.
      if (input.variant_id !== encodePublicId('var', line.variant_id ?? '')) {
        throw checkoutError('LINE_NOT_EDITABLE', `${at}.variant_id`, { line_kind: line.line_kind });
      }
    }
    if (input.variant_id !== undefined) {
      const next = lookup(variants, input.variant_id, `${at}.variant_id`);
      if (next.productId !== line.product_id) {
        throw checkoutError('VARIANT_NOT_AVAILABLE', `${at}.variant_id`, {
          reason: 'other_product',
        });
      }
      if (next.variantId !== line.variant_id) {
        Object.assign(set, snapshot(next, input.metadata ?? line.metadata));
      }
      variant = next;
    }
    const quantity = input.quantity ?? line.quantity;
    if (input.quantity !== undefined || input.variant_id !== undefined) {
      assertQuantity(
        quantity,
        assertPurchasable(variant, `${at}.line_id`),
        lc.settings,
        `${at}.quantity`,
      );
    }
    if (quantity !== line.quantity) {
      set.quantity = quantity;
      changed.quantity_changed.push(line.id);
      if (line.line_kind === 'bundle_parent') {
        await cascadeQuantity(lc, existing, line, quantity, changed);
      }
    }
    if (input.metadata !== undefined) assertStorefrontMetadata(input.metadata, `${at}.metadata`);
    // Open-amount gift cards: the amount is checked again when the metadata or the variant changes.
    const openAmount = wasOpenAmount || variant?.isOpenAmount === true;
    if (input.metadata !== undefined || (openAmount && input.variant_id !== undefined)) {
      const metadata = input.metadata ?? line.metadata;
      await validateGiftCardLine(
        metadata,
        `${at}.metadata`,
        lc.now,
        variant && giftCardTarget(lc, variant),
      );
      if (input.metadata !== undefined) set.metadata = input.metadata;
      if (variant?.isOpenAmount) set.base_unit_price_amount = openAmountOf(metadata) ?? '0';
    }
    if (Object.keys(set).length === 0) continue;
    await db
      .update(schema.checkoutLine)
      .set({
        ...set,
        ...actorColumns(lc.context, 'updated'),
        version: sql`${schema.checkoutLine.version} + 1`,
      })
      .where(eq(schema.checkoutLine.id, line.id));
  }
  await removeLines(lc, existing, removed, changed);
}

/** §8.3 `lines_delete`. A deleted gift line declines its rule (BR-F15-05). */
export async function deleteLines(
  lc: LineContext,
  existing: readonly LineRow[],
  refs: readonly string[],
  changed: LinesChanged,
): Promise<void> {
  const ids = refs.map((ref, index) => {
    const line = decodeLine(existing, ref, `line_ids.${String(index)}`);
    // A voucher's gift goes with its code (`promo_code_remove`), a loyalty gift with its reward
    // (`loyalty_reward_remove`); only rule gifts can be declined.
    if (
      line.line_kind === 'bundle_component' ||
      line.gift_voucher_id !== null ||
      line.gift_loyalty_redemption_id !== null
    ) {
      throw checkoutError('LINE_NOT_EDITABLE', `line_ids.${String(index)}`, {
        line_kind: line.line_kind,
      });
    }
    return line.id;
  });
  await removeLines(lc, existing, [...new Set(ids)], changed);
}

async function removeLines(
  lc: LineContext,
  existing: readonly LineRow[],
  ids: readonly string[],
  changed: LinesChanged,
): Promise<void> {
  if (ids.length === 0) return;
  const declined = existing
    .filter((line) => ids.includes(line.id) && line.is_gift && line.gift_promotion_rule_id)
    .map((line) => line.gift_promotion_rule_id as string);
  // Components go with their parent (FK cascade).
  const gone = existing
    .filter(
      (line) =>
        ids.includes(line.id) ||
        (line.bundle_parent_line_id !== null && ids.includes(line.bundle_parent_line_id)),
    )
    .map((line) => line.id);
  await db.delete(schema.checkoutLine).where(inArray(schema.checkoutLine.id, [...ids]));
  changed.removed.push(...gone);
  changed.quantity_changed = changed.quantity_changed.filter((id) => !gone.includes(id));
  if (declined.length > 0) {
    const merged = [...new Set([...lc.checkout.declined_gift_rule_ids, ...declined])];
    await db
      .update(schema.checkout)
      .set({ declined_gift_rule_ids: merged })
      .where(eq(schema.checkout.id, lc.checkout.id));
    lc.checkout.declined_gift_rule_ids = merged;
  }
}
