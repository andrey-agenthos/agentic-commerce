import { ApiError, attributeError, encodePublicId, productError } from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import {
  presentMissing,
  type AttributeEntry,
  type AttributeOwner,
  type CatalogSettings,
  type ProductDependencies,
} from './ports.js';
import { selectionSignature } from './rules.js';
import { Issues } from './support.js';

type ProductRow = schema.ProductRow;
type VariantRow = schema.ProductVariantRow;
type TypeRow = schema.ProductTypeRow;

/**
 * Where F07 meets the F06 assignment service: writing values, the selection signature of
 * variants (BR-F07-04), the publish gate (BR-F07-10, 12, 45, 54, 56) and the
 * `missing_required_count` cache of the product.
 */
export function attributeIntegration(deps: ProductDependencies) {
  /** Replaces the owner's values for the attributes in `entries`; returns the owner's changes. */
  async function setValues(
    context: OperationContext,
    owner: AttributeOwner,
    entries: readonly AttributeEntry[] | undefined,
    options: { create?: boolean } = {},
  ): Promise<Record<string, [unknown, unknown]>> {
    if ((!entries || entries.length === 0) && options.create !== true) return {};
    return deps.assignments.set(owner, entries ?? [], context, options);
  }

  /**
   * Checks every variant holds a value for each selection attribute of the type, that no two
   * variants of the product share a combination, and stores the signature. Problems go to
   * `issues`, keyed by `prefix` (`variants[2]` or empty).
   */
  async function settleSelection(
    type: TypeRow,
    productId: string,
    variants: readonly { row: VariantRow; prefix: string }[],
    issues: Issues,
  ): Promise<void> {
    if (!type.has_variants || type.variant_selection_count === 0 || variants.length === 0) return;
    const states = await deps.assignments.selection(variants.map((entry) => entry.row.id));
    const seen = new Map<string, string>();
    for (const { row, prefix } of variants) {
      const field = prefix === '' ? 'attributes' : `${prefix}.attributes`;
      const state = states.get(row.id) ?? { axes: type.variant_selection_count, pairs: [] };
      if (state.pairs.length < state.axes) {
        issues.add(
          attributeError('VARIANT_SELECTION_INCOMPLETE', field, {
            missing: state.axes - state.pairs.length,
          }),
        );
        continue;
      }
      const signature = selectionSignature(state.pairs);
      if (signature === null) continue;
      const [other] = await db
        .select({ id: schema.productVariant.id })
        .from(schema.productVariant)
        .where(
          and(
            eq(schema.productVariant.product_id, productId),
            eq(schema.productVariant.selection_signature, signature),
            sql`${schema.productVariant.deleted_at} is null and ${schema.productVariant.id} <> ${row.id}`,
          ),
        )
        .limit(1);
      const conflicting = other?.id ?? seen.get(signature);
      if (conflicting) {
        issues.add(
          attributeError('DUPLICATE_VARIANT_COMBINATION', field, {
            existing_variant: encodePublicId('var', conflicting),
            conflicting_variant: encodePublicId('var', conflicting),
          }),
        );
        continue;
      }
      seen.set(signature, row.id);
      if (row.selection_signature !== signature) {
        await db
          .update(schema.productVariant)
          .set({ selection_signature: signature })
          .where(eq(schema.productVariant.id, row.id));
        row.selection_signature = signature;
      }
    }
  }

  /** Recounts the required attributes the product and its live variants lack. */
  async function refreshMissing(productId: string): Promise<number> {
    const variants = await db
      .select({ id: schema.productVariant.id })
      .from(schema.productVariant)
      .where(
        and(
          eq(schema.productVariant.product_id, productId),
          sql`${schema.productVariant.deleted_at} is null`,
        ),
      );
    const owners: AttributeOwner[] = [
      { kind: 'product', id: productId },
      ...variants.map((variant) => ({ kind: 'variant' as const, id: variant.id })),
    ];
    const count = (await deps.assignments.missingRequired(owners)).length;
    await db
      .update(schema.product)
      .set({ missing_required_count: count })
      .where(eq(schema.product.id, productId));
    return count;
  }

  /**
   * The publish gate for `draft → active` (F06 §8.5 `activate`) and, with `variantIds`, for
   * channel publication and purchasable variants (F07.3). Every problem is reported at once.
   */
  async function publishGate(
    product: Pick<ProductRow, 'id' | 'name' | 'slug' | 'primary_category_id'>,
    settings: CatalogSettings,
    scope: { variantIds?: readonly string[]; skipProduct?: boolean } = {},
  ): Promise<void> {
    const issues = new Issues();
    const checkProduct = scope.skipProduct !== true;
    if (checkProduct && product.name.trim() === '') {
      issues.add(new ApiError({ code: 'REQUIRED', field: 'name' }));
    }
    if (checkProduct && product.slug.trim() === '') {
      issues.add(new ApiError({ code: 'REQUIRED', field: 'slug' }));
    }
    if (checkProduct && settings.requireCategoryOnPublish && product.primary_category_id === null) {
      issues.add(productError('PRIMARY_CATEGORY_REQUIRED', 'primary_category'));
    }
    const variantIds = scope.variantIds ?? [];
    const owners: AttributeOwner[] = [
      ...(checkProduct ? [{ kind: 'product' as const, id: product.id }] : []),
      ...variantIds.map((id) => ({ kind: 'variant' as const, id })),
    ];
    const missing = await deps.assignments.missingRequired(owners);
    if (missing.length > 0) {
      issues.add(
        attributeError('REQUIRED_ATTRIBUTES_MISSING', 'attributes', {
          missing: missing.map(presentMissing),
        }),
      );
    }
    if (variantIds.length > 0) {
      const digital = await deps.checks.digitalContentMissing(variantIds);
      if (digital.length > 0) {
        issues.add(
          productError('DIGITAL_CONTENT_MISSING', 'variants', {
            variants: digital.map((id) => encodePublicId('var', id)),
          }),
        );
      }
      const bundles = await deps.checks.bundlesWithoutComponents(variantIds);
      if (bundles.length > 0) {
        issues.add(
          productError('BUNDLE_HAS_NO_COMPONENTS', 'variants', {
            variants: bundles.map((id) => encodePublicId('var', id)),
          }),
        );
      }
    }
    issues.throwIfAny();
  }

  return { setValues, settleSelection, refreshMissing, publishGate };
}
export type AttributeIntegration = ReturnType<typeof attributeIntegration>;
