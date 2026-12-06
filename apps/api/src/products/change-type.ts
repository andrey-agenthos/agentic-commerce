import {
  ApiError,
  attributeError,
  decodePublicId,
  encodePublicId,
  productError,
  type ChangeTypeImpact,
  type productChangeType,
} from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import type { OperationHandler } from '../gateway/handlers.js';
import { attributeIntegration } from './attribute-integration.js';
import { viewerOf } from './listings.js';
import type { AttributeEntry, AttributeOwner, HeldValue, ProductDependencies } from './ports.js';
import { selectionSignature } from './rules.js';
import { actorColumns, type ProductService } from './service.js';
import {
  emit,
  environmentOf,
  findProduct,
  findType,
  findVariant,
  invalid,
  Issues,
  typeOf,
  writeAudit,
} from './support.js';

type Kind = schema.ProductTypeRow['kind'];

/** BR-F07-47: the kind a product may move to. */
const KIND_CHANGES: Record<Kind, readonly Kind[]> = {
  standard: ['standard', 'digital', 'service'],
  digital: ['standard', 'digital', 'service'],
  service: ['standard', 'digital', 'service'],
  gift_card: ['gift_card'],
  bundle: ['bundle'],
};

type TypeAttribute = { id: string; slug: string; name: string; required: boolean };

async function productAttributesOf(typeId: string): Promise<TypeAttribute[]> {
  const rows = await db
    .select({
      id: schema.attribute.id,
      slug: schema.attribute.slug,
      name: schema.attribute.name,
      required: sql<boolean>`coalesce(${schema.productTypeAttribute.value_required_override}, ${schema.attribute.value_required})`,
    })
    .from(schema.productTypeAttribute)
    .innerJoin(schema.attribute, eq(schema.attribute.id, schema.productTypeAttribute.attribute_id))
    .where(eq(schema.productTypeAttribute.product_type_id, typeId))
    .orderBy(schema.productTypeAttribute.sort_order);
  return rows;
}

async function variantAttributesOf(typeId: string) {
  return db
    .select({
      id: schema.attribute.id,
      slug: schema.attribute.slug,
      name: schema.attribute.name,
      required: sql<boolean>`coalesce(${schema.productTypeVariantAttribute.value_required_override}, ${schema.attribute.value_required})`,
      selection: schema.productTypeVariantAttribute.is_variant_selection,
    })
    .from(schema.productTypeVariantAttribute)
    .innerJoin(
      schema.attribute,
      eq(schema.attribute.id, schema.productTypeVariantAttribute.attribute_id),
    )
    .where(eq(schema.productTypeVariantAttribute.product_type_id, typeId))
    .orderBy(schema.productTypeVariantAttribute.sort_order, schema.attribute.id);
}

/** F07.9 `product.change_type` (§8.10, BR-F07-47). */
export function typeChanger(deps: ProductDependencies, service: ProductService) {
  const integration = attributeIntegration(deps);

  const change: OperationHandler<typeof productChangeType> = async (input, context) => {
    const environment = environmentOf(context);
    const product = await findProduct(environment.id, input.product, {
      lock: true,
      field: 'product',
    });
    const oldType = await typeOf(product.product_type_id);
    const newType = await findType(environment.id, input.product_type, 'product_type');
    if (newType.id === oldType.id) throw invalid('product_type', 'same_type');
    if (!KIND_CHANGES[oldType.kind].includes(newType.kind)) {
      throw productError('PRODUCT_KIND_CHANGE_NOT_ALLOWED', 'product_type', {
        from: oldType.kind,
        to: newType.kind,
      });
    }
    const variants = await db
      .select()
      .from(schema.productVariant)
      .where(
        and(
          eq(schema.productVariant.product_id, product.id),
          sql`${schema.productVariant.deleted_at} is null`,
        ),
      )
      .orderBy(schema.productVariant.sort_order, schema.productVariant.id);
    if (!newType.has_variants && variants.length > 1) {
      throw productError('TOO_MANY_VARIANTS_FOR_TYPE', 'product_type', {
        variants: variants.length,
      });
    }

    // What the types define and what the product holds.
    const [oldProduct, newProduct, oldVariant, newVariant] = await Promise.all([
      productAttributesOf(oldType.id),
      productAttributesOf(newType.id),
      variantAttributesOf(oldType.id),
      variantAttributesOf(newType.id),
    ]);
    const owners: AttributeOwner[] = [
      { kind: 'product', id: product.id },
      ...variants.map((variant) => ({ kind: 'variant' as const, id: variant.id })),
    ];
    const held = await deps.assignments.held(owners);
    const productHeld = held.filter((value) => value.owner.kind === 'product');
    const variantHeld = held.filter((value) => value.owner.kind === 'variant');
    const names = new Map(
      [...oldProduct, ...newProduct, ...oldVariant, ...newVariant].map((a) => [a.id, a.name]),
    );
    const ref = (id: string) => encodePublicId('atr', id);
    const newProductIds = new Set(newProduct.map((a) => a.id));
    const newVariantIds = new Set(newVariant.map((a) => a.id));

    const productRemoved = productHeld.filter((value) => !newProductIds.has(value.attribute));
    const variantRemovedIds = [
      ...new Set(
        variantHeld.filter((value) => !newVariantIds.has(value.attribute)).map((v) => v.attribute),
      ),
    ];
    const heldProductIds = new Set(productHeld.map((value) => value.attribute));

    // The selection attributes of the new type: kept, mapped or missing per variant.
    const selection = newVariant.filter((attribute) => attribute.selection);
    const mappingFor = async (attribute: string, variantRow: schema.ProductVariantRow) => {
      const entries = (input.selection_value_mapping ?? []).filter(
        (item) =>
          (item.attribute === ref(attribute) ||
            item.attribute === `slug:${selection.find((s) => s.id === attribute)?.slug ?? ''}`) &&
          true,
      );
      for (const entry of entries) {
        if (entry.variant === undefined) continue;
        const id =
          decodePublicId('var', entry.variant) ??
          (await findVariant(environment.id, entry.variant, { field: 'selection_value_mapping' }))
            .id;
        if (id === variantRow.id) return entry.value ?? entry.default;
      }
      return (
        entries.find((entry) => entry.variant === undefined)?.default ??
        entries.find((entry) => entry.variant === undefined)?.value
      );
    };
    const resolved = new Map<string, { key: string | null; name: string; entry: AttributeEntry }>();
    const resolve = async (attribute: string, token: string) => {
      const cacheKey = `${attribute}|${token}`;
      let found = resolved.get(cacheKey);
      if (!found) {
        const axis = await deps.assignments.resolveAxis(
          { attribute: ref(attribute), values: [token] },
          context,
          { create: false },
        );
        const value = axis.values[0];
        if (!value) throw invalid('selection_value_mapping', 'value_not_found');
        found = { key: value.key, name: value.name, entry: value.entry };
        resolved.set(cacheKey, found);
      }
      return found;
    };
    const impactSelection: ChangeTypeImpact['selection'] = [];
    const mappedEntries = new Map<string, AttributeEntry[]>();
    const keysByVariant = new Map<string, { attributeId: string; key: string }[] | null>();
    for (const variant of variants) {
      const pairs: { attributeId: string; key: string }[] = [];
      let complete = true;
      for (const attribute of selection) {
        const own = variantHeld.find(
          (value) => value.owner.id === variant.id && value.attribute === attribute.id,
        );
        if (own?.key) {
          impactSelection.push({
            variant: encodePublicId('var', variant.id),
            attribute: ref(attribute.id),
            status: 'kept',
            value: own.preview,
          });
          pairs.push({ attributeId: attribute.id, key: own.key });
          continue;
        }
        const token = await mappingFor(attribute.id, variant);
        if (token === undefined) {
          impactSelection.push({
            variant: encodePublicId('var', variant.id),
            attribute: ref(attribute.id),
            status: 'missing',
            value: null,
          });
          complete = false;
          continue;
        }
        const value = await resolve(attribute.id, token);
        impactSelection.push({
          variant: encodePublicId('var', variant.id),
          attribute: ref(attribute.id),
          status: 'mapped',
          value: value.name,
        });
        mappedEntries.set(variant.id, [...(mappedEntries.get(variant.id) ?? []), value.entry]);
        if (value.key === null) complete = false;
        else pairs.push({ attributeId: attribute.id, key: value.key });
      }
      keysByVariant.set(variant.id, complete && pairs.length > 0 ? pairs : null);
    }
    const bySignature = new Map<string, string[]>();
    for (const variant of variants) {
      const pairs = keysByVariant.get(variant.id);
      if (!pairs) continue;
      const signature = selectionSignature(pairs);
      if (signature === null) continue;
      bySignature.set(signature, [
        ...(bySignature.get(signature) ?? []),
        encodePublicId('var', variant.id),
      ]);
    }
    const collisions = [...bySignature.values()].filter((group) => group.length > 1);

    const variantRemoved = variantRemovedIds.map((attribute) => ({
      attribute: ref(attribute),
      name: names.get(attribute) ?? '',
      variants_with_value: new Set(
        variantHeld.filter((value) => value.attribute === attribute).map((v) => v.owner.id),
      ).size,
    }));
    const removedValueCount =
      productRemoved.length +
      variantHeld.filter((value) => variantRemovedIds.includes(value.attribute)).length;
    const impact: ChangeTypeImpact = {
      old_type: {
        id: encodePublicId('pty', oldType.id),
        name: oldType.name,
        kind: oldType.kind,
      },
      new_type: {
        id: encodePublicId('pty', newType.id),
        name: newType.name,
        kind: newType.kind,
      },
      product_attributes_kept: newProduct
        .filter((attribute) => oldProduct.some((other) => other.id === attribute.id))
        .map((attribute) => ({ attribute: ref(attribute.id), name: attribute.name })),
      product_attributes_removed: productRemoved.map((value) => ({
        attribute: ref(value.attribute),
        name: names.get(value.attribute) ?? '',
        value_preview: value.preview,
      })),
      product_attributes_missing_required: newProduct
        .filter((attribute) => attribute.required && !heldProductIds.has(attribute.id))
        .map((attribute) => ({ attribute: ref(attribute.id), name: attribute.name })),
      variant_attributes_kept: newVariant
        .filter((attribute) => oldVariant.some((other) => other.id === attribute.id))
        .map((attribute) => ({ attribute: ref(attribute.id), name: attribute.name })),
      variant_attributes_removed: variantRemoved,
      selection: impactSelection,
      signature_collisions: collisions,
      shipping_change: { from: oldType.is_shipping_required, to: newType.is_shipping_required },
      tax_class_change: oldType.tax_class_id !== newType.tax_class_id,
      kind_change: oldType.kind === newType.kind ? null : { from: oldType.kind, to: newType.kind },
      // `digital_content` (F07.11) is not built, so there is nothing to remove yet.
      digital_content_to_remove: 0,
      removed_value_count: removedValueCount,
    };
    if (input.dry_run) return { dry_run: true, impact, product: null };

    if (impactSelection.some((item) => item.status === 'missing')) {
      throw attributeError('VARIANT_SELECTION_INCOMPLETE', 'selection_value_mapping', {
        selection: impactSelection.filter((item) => item.status === 'missing'),
      });
    }
    if (collisions.length > 0) {
      throw attributeError('DUPLICATE_VARIANT_COMBINATION', 'selection_value_mapping', {
        collisions,
      });
    }
    if ((removedValueCount > 0 || impact.digital_content_to_remove > 0) && !input.confirm) {
      throw new ApiError(
        {
          code: 'CONFIRMATION_REQUIRED',
          field: 'confirm',
          details: impact as unknown as Record<string, unknown>,
        },
        { status: 409 },
      );
    }

    // Apply: values first, then the type, the signatures and the gate.
    if (productRemoved.length > 0) {
      await deps.assignments.remove(
        { kind: 'product', id: product.id },
        productRemoved.map((value: HeldValue) => value.attribute),
        context,
      );
    }
    if (variantRemovedIds.length > 0) {
      for (const variant of variants) {
        await deps.assignments.remove(
          { kind: 'variant', id: variant.id },
          variantRemovedIds,
          context,
        );
      }
    }
    for (const [variantId, entries] of mappedEntries) {
      await integration.setValues(context, { kind: 'variant', id: variantId }, entries);
    }
    const before = new Map(variants.map((variant) => [variant.id, variant.selection_signature]));
    await db
      .update(schema.productVariant)
      .set({ selection_signature: null })
      .where(
        and(
          eq(schema.productVariant.product_id, product.id),
          sql`${schema.productVariant.deleted_at} is null`,
        ),
      );
    const changes: Partial<typeof schema.product.$inferInsert> = {};
    await db
      .update(schema.product)
      .set({ product_type_id: newType.id })
      .where(eq(schema.product.id, product.id));
    const fresh = variants.map((variant) => ({ ...variant, selection_signature: null }));
    const selectionIssues = new Issues();
    await integration.settleSelection(
      newType,
      product.id,
      fresh.map((row) => ({ row, prefix: 'selection_value_mapping' })),
      selectionIssues,
    );
    selectionIssues.throwIfAny();
    await integration.refreshMissing(product.id);

    const warnings: { code: string; field?: string }[] = [];
    if (oldType.kind !== newType.kind && product.status === 'active') {
      try {
        await integration.publishGate({ ...product }, await deps.settings.read(environment.id));
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        Object.assign(changes, {
          status: 'draft' as const,
          status_changed_at: deps.now(),
          archived_at: null,
        });
        warnings.push({ code: 'STATUS_REVERTED_TO_DRAFT', field: 'status' });
      }
    }
    const after = await service.patchProduct(
      context,
      { ...product, product_type_id: oldType.id },
      { ...changes, ...actorColumns(context) },
      {
        audit: 'product.change_type',
        extraChanges: {
          product_type_id: [encodePublicId('pty', oldType.id), encodePublicId('pty', newType.id)],
        },
      },
    );
    await writeAudit(deps.audit, context, {
      operation: 'product.change_type',
      action: 'execute',
      resource: { type: 'product', id: after.id, display: after.name },
      context: { impact },
    });
    for (const variant of fresh) {
      const [row] = await db
        .select()
        .from(schema.productVariant)
        .where(eq(schema.productVariant.id, variant.id))
        .limit(1);
      if (row && row.selection_signature !== (before.get(variant.id) ?? null)) {
        await emit(context, 'variant.updated', row.id, await service.variantSnapshot(row, after), {
          selection_signature: [before.get(variant.id) ?? null, row.selection_signature],
        });
      }
    }
    await emit(context, 'product.type_changed', after.id, {
      product_id: encodePublicId('prd', after.id),
      old_product_type_id: encodePublicId('pty', oldType.id),
      new_product_type_id: encodePublicId('pty', newType.id),
      removed_attributes: [
        ...new Set([...productRemoved.map((value) => value.attribute), ...variantRemovedIds]),
      ].map(ref),
    });
    return {
      dry_run: false,
      impact,
      product: await service.present(after, viewerOf(context)),
      warnings,
    };
  };

  return { change };
}
