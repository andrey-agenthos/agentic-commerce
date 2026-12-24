import { ApiError, decodePublicId, type ProductResultSchema } from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import type { OperationContext } from '../gateway/handlers.js';
import { normalizeRichText } from '../rich-text/rich-text.js';
import type { ProductDependencies } from './ports.js';
import { NO_VIEWER, type Viewer } from './listing-present.js';
import {
  loadAssigned,
  loadListings,
  loadVariants,
  presentProduct,
  presentVariant,
} from './present.js';
import {
  freeSlug,
  MAX_SLUG_LENGTH,
  MAX_WEIGHT_GRAMS,
  normalizeText,
  SLUG_FORMAT,
  toGrams,
} from './rules.js';
import { diffFields, emit, invalid, omit, typeOf, writeAudit, type Issues } from './support.js';

type ProductRow = schema.ProductRow;
type VariantRow = schema.ProductVariantRow;
type ProductResult = z.input<typeof ProductResultSchema>;

/** Product columns whose change is reported in `product.updated` (§10.1). */
export const PRODUCT_CHANGE_FIELDS = [
  'name',
  'slug',
  'short_description',
  'description_plaintext',
  'status',
  'primary_category_id',
  'brand_id',
  'tax_class_id',
  'default_variant_id',
  'weight_grams',
  'seo_title',
  'seo_description',
  'seo_keywords',
  'og_image_asset_id',
  'canonical_url',
  'noindex',
  'structured_data_overrides',
  'search_keywords',
  'search_boost',
  'is_gift_card_physical',
  'available_variant_count',
  'external_reference',
  'metadata',
] as const;

export const VARIANT_CHANGE_FIELDS = [
  'sku',
  'name',
  'sort_order',
  'selection_signature',
  'gtin',
  'isbn',
  'mpn',
  'weight_grams',
  'length_mm',
  'width_mm',
  'height_mm',
  'track_inventory',
  'min_quantity_per_order',
  'max_quantity_per_order',
  'quantity_increment',
  'max_quantity_per_customer',
  'is_preorder',
  'preorder_end_at',
  'preorder_global_threshold',
  'preorder_ships_on',
  'is_shipping_required',
  'is_open_amount',
  'external_reference',
  'deleted_at',
  'metadata',
] as const;

export const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

export const createdColumns = (context: OperationContext) => ({
  created_by_type: context.principal.actor.type,
  created_by_id: context.principal.actor.id,
  ...actorColumns(context),
});

export const deletedColumns = (context: OperationContext, at: Date) => ({
  deleted_at: at,
  deleted_by_type: context.principal.actor.type,
  deleted_by_id: context.principal.actor.id,
});

/** A prefixed id of another module's entity as its raw uuid; those modules verify existence later. */
export function rawReference(prefix: string, value: string | null | undefined, field: string) {
  if (value === null || value === undefined) return value;
  const id = decodePublicId(prefix, value);
  if (!id) throw invalid(field, 'invalid_reference');
  return id;
}

/** The product-level columns of an input (create and update share them). */
export type ProductFieldsInput = {
  short_description?: string | null | undefined;
  description?: Record<string, unknown> | null | undefined;
  primary_category?: string | null | undefined;
  brand?: string | null | undefined;
  tax_class?: string | null | undefined;
  weight?: { value: string; unit: string } | null | undefined;
  seo?:
    | {
        title?: string | null | undefined;
        description?: string | null | undefined;
        keywords?: string[] | undefined;
        og_image?: string | null | undefined;
        canonical_url?: string | null | undefined;
        noindex?: boolean | undefined;
        structured_data_overrides?: Record<string, unknown> | undefined;
      }
    | undefined;
  search_keywords?: string[] | undefined;
  search_boost?: number | undefined;
  is_gift_card_physical?: boolean | undefined;
  external_reference?: string | null | undefined;
  metadata?: Record<string, unknown> | undefined;
  private_metadata?: Record<string, unknown> | undefined;
};

export async function productFieldColumns(
  environmentId: string,
  input: ProductFieldsInput,
  type: schema.ProductTypeRow,
  issues: Issues,
): Promise<Partial<typeof schema.product.$inferInsert>> {
  const out: Partial<typeof schema.product.$inferInsert> = {};
  if (input.short_description !== undefined) {
    const text = input.short_description === null ? '' : normalizeText(input.short_description);
    out.short_description = text === '' ? null : text;
  }
  if (input.description !== undefined) {
    if (input.description === null) {
      out.description = null;
      out.description_plaintext = null;
    } else {
      try {
        const normalized = await normalizeRichText({
          document: input.description,
          policy: 'product.description',
          prefix: 'description',
          canWriteHtml: false,
        });
        out.description = normalized.document;
        out.description_plaintext = normalized.plaintext.slice(0, 100_000) || null;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        issues.add(error);
      }
    }
  }
  for (const [key, prefix, column] of [
    ['primary_category', 'cat', 'primary_category_id'],
    ['brand', 'brd', 'brand_id'],
    ['tax_class', 'txc', 'tax_class_id'],
  ] as const) {
    const value = input[key];
    if (value !== undefined) {
      const id = issues.run(() => rawReference(prefix, value, key));
      if (id !== undefined || value === null) out[column] = id ?? null;
    }
  }
  if (input.weight !== undefined) {
    if (input.weight === null) out.weight_grams = null;
    else {
      const grams = toGrams(input.weight.value, input.weight.unit);
      if (Number(grams) > MAX_WEIGHT_GRAMS) {
        issues.add(new ApiError({ code: 'OUT_OF_RANGE', field: 'weight' }));
      } else out.weight_grams = grams;
    }
  }
  if (input.seo !== undefined) {
    const seo = input.seo;
    if (seo.title !== undefined)
      out.seo_title = seo.title === null ? null : seo.title.trim() || null;
    if (seo.description !== undefined) {
      out.seo_description = seo.description === null ? null : seo.description.trim() || null;
    }
    if (seo.keywords !== undefined) out.seo_keywords = [...new Set(seo.keywords)];
    if (seo.canonical_url !== undefined) out.canonical_url = seo.canonical_url;
    if (seo.noindex !== undefined) out.noindex = seo.noindex;
    if (seo.structured_data_overrides !== undefined) {
      const size = JSON.stringify(seo.structured_data_overrides).length;
      if (size > 16 * 1024)
        issues.add(new ApiError({ code: 'TOO_LONG', field: 'seo.structured_data_overrides' }));
      else if (
        '@context' in seo.structured_data_overrides ||
        '@type' in seo.structured_data_overrides
      ) {
        issues.add(invalid('seo.structured_data_overrides', 'reserved_key'));
      } else out.structured_data_overrides = seo.structured_data_overrides;
    }
    if (seo.og_image !== undefined) {
      if (seo.og_image === null) out.og_image_asset_id = null;
      else {
        const id = issues.run(() => rawReference('ast', seo.og_image, 'seo.og_image'));
        if (id) {
          const [asset] = await db
            .select({ id: schema.asset.id })
            .from(schema.asset)
            .where(and(eq(schema.asset.environment_id, environmentId), eq(schema.asset.id, id)))
            .limit(1);
          if (asset) out.og_image_asset_id = id;
          else issues.add(new ApiError({ code: 'NOT_FOUND', field: 'seo.og_image' }));
        }
      }
    }
  }
  if (input.search_keywords !== undefined)
    out.search_keywords = [...new Set(input.search_keywords)];
  if (input.search_boost !== undefined) out.search_boost = input.search_boost;
  if (input.is_gift_card_physical !== undefined) {
    if (input.is_gift_card_physical && type.kind !== 'gift_card') {
      issues.add(invalid('is_gift_card_physical', 'only_for_gift_cards'));
    } else out.is_gift_card_physical = input.is_gift_card_physical;
  }
  if (input.external_reference !== undefined) out.external_reference = input.external_reference;
  if (input.metadata !== undefined) out.metadata = input.metadata;
  if (input.private_metadata !== undefined) out.private_metadata = input.private_metadata;
  return out;
}

export function productService(deps: ProductDependencies) {
  async function slugTaken(environmentId: string, slug: string, ignoreId?: string) {
    const rows = await db.execute(sql`select 1 from product
      where environment_id = ${environmentId} and slug = ${slug} and deleted_at is null
        ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }

  /** A slug given by the caller: its form and that nobody else has it (BR-F07-20). */
  async function checkSlug(environmentId: string, slug: string, ignoreId?: string) {
    if (!SLUG_FORMAT.test(slug) || slug.length > MAX_SLUG_LENGTH)
      throw invalid('slug', 'invalid_slug');
    if (await slugTaken(environmentId, slug, ignoreId)) {
      throw new ApiError({ code: 'UNIQUE', field: 'slug' });
    }
  }

  const generateSlug = (environmentId: string, base: string, ignoreId?: string, suffix = '') =>
    freeSlug(base, (candidate) => slugTaken(environmentId, candidate, ignoreId), suffix);

  async function externalReferenceTaken(
    environmentId: string,
    reference: string,
    ignoreId?: string,
  ) {
    const rows = await db.execute(sql`select 1 from product
      where environment_id = ${environmentId} and external_reference = ${reference}
        and deleted_at is null ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }

  async function present(
    row: ProductRow,
    viewer: Viewer = NO_VIEWER,
  ): Promise<ReturnType<typeof presentProduct>> {
    const [type, variants, settings] = await Promise.all([
      typeOf(row.product_type_id),
      loadVariants(row.id),
      deps.settings.read(row.environment_id),
    ]);
    const listings = await loadListings(
      row.id,
      variants.rows.map((variant) => variant.id),
      deps.now(),
      viewer,
    );
    const attributes = await loadAssigned(deps.assignments, row.product_type_id, {
      products: [row.id],
      variants: variants.rows.map((variant) => variant.id),
    });
    return presentProduct({
      row,
      type,
      variants: variants.rows,
      variantsCount: variants.count,
      weightUnit: settings.weightUnit,
      attributes,
      listings,
    });
  }

  /** The event snapshot: no private metadata; variants only as ids. */
  async function snapshot(row: ProductRow) {
    const product = await present(row);
    return {
      ...omit(product, 'private_metadata', 'variants'),
      variant_ids: product.variants.map((variant) => variant.id),
    };
  }

  async function variantSnapshot(row: VariantRow, product: ProductRow) {
    const type = await typeOf(product.product_type_id);
    const listings = await loadListings(product.id, [row.id], deps.now(), NO_VIEWER);
    const attributes = await loadAssigned(deps.assignments, type.id, { variants: [row.id] });
    return omit(presentVariant(row, { product, type }, attributes, listings), 'private_metadata');
  }

  async function result(
    row: ProductRow,
    warnings: ProductResult['warnings'] = [],
    viewer: Viewer = NO_VIEWER,
  ) {
    return { ...(await present(row, viewer)), warnings };
  }

  /** Recounts non-deleted variants into `available_variant_count`. */
  async function countVariants(product: string): Promise<number> {
    const [row] = await db
      .select({ n: sql<string>`count(*)::text` })
      .from(schema.productVariant)
      .where(
        sql`${schema.productVariant.product_id} = ${product} and ${schema.productVariant.deleted_at} is null`,
      );
    return Number(row?.n ?? 0);
  }

  /** Writes product columns, bumps the version and emits `product.updated` when something changed. */
  async function patchProduct(
    context: OperationContext,
    before: ProductRow,
    changes: Partial<typeof schema.product.$inferInsert>,
    options: {
      audit: string;
      /** The event type; `product.updated` by default. */
      event?: string;
      /** Changes of values that are not columns of the product (attributes). */
      extraChanges?: Record<string, [unknown, unknown]>;
    },
  ): Promise<ProductRow> {
    const [after] = await db
      .update(schema.product)
      .set({
        ...changes,
        version: sql`${schema.product.version} + 1`,
        ...actorColumns(context),
      })
      .where(eq(schema.product.id, before.id))
      .returning();
    if (!after) throw new ApiError({ code: 'NOT_FOUND' });
    const diff = { ...diffFields(before, after, PRODUCT_CHANGE_FIELDS), ...options.extraChanges };
    await writeAudit(deps.audit, context, {
      operation: options.audit,
      action: 'update',
      resource: { type: 'product', id: after.id, display: after.name },
      before,
      after,
    });
    if (Object.keys(diff).length > 0) {
      await emit(
        context,
        options.event ?? 'product.updated',
        after.id,
        await snapshot(after),
        diff,
      );
    }
    return after;
  }

  /** After a variant was added or removed: recount, repair the default, emit. */
  async function variantsChanged(
    context: OperationContext,
    product: ProductRow,
  ): Promise<ProductRow> {
    const count = await countVariants(product.id);
    const [first] = await db
      .select({ id: schema.productVariant.id })
      .from(schema.productVariant)
      .where(
        sql`${schema.productVariant.product_id} = ${product.id} and ${schema.productVariant.deleted_at} is null`,
      )
      .orderBy(schema.productVariant.sort_order, schema.productVariant.id)
      .limit(1);
    let defaultId = product.default_variant_id;
    if (defaultId !== null) {
      const [held] = await db
        .select({ id: schema.productVariant.id })
        .from(schema.productVariant)
        .where(
          sql`${schema.productVariant.id} = ${defaultId} and ${schema.productVariant.deleted_at} is null`,
        );
      if (!held) defaultId = null;
    }
    defaultId ??= first?.id ?? null;
    return patchProduct(
      context,
      product,
      { available_variant_count: count, default_variant_id: defaultId },
      { audit: 'product.update' },
    );
  }

  return {
    slugTaken,
    checkSlug,
    generateSlug,
    externalReferenceTaken,
    present,
    snapshot,
    variantSnapshot,
    result,
    countVariants,
    patchProduct,
    variantsChanged,
  };
}
export type ProductService = ReturnType<typeof productService>;
