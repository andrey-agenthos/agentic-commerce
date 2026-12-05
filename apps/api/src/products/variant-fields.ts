import { ApiError, productError, type VariantInputSchema } from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import type { CatalogSettings } from './ports.js';
import {
  MAX_WEIGHT_GRAMS,
  normalizeGtin,
  normalizeIsbn,
  normalizeText,
  quantityLimitProblem,
  SKU_FORMAT,
  toGrams,
  toMillimetres,
} from './rules.js';
import { invalid, type Issues } from './support.js';
import { encodePublicId } from '@commerce/contracts';

type VariantRow = schema.ProductVariantRow;
type TypeRow = schema.ProductTypeRow;
export type VariantInput = z.output<typeof VariantInputSchema>;
export type VariantColumns = Partial<typeof schema.productVariant.$inferInsert>;

const dotted = (prefix: string, field: string) => (prefix === '' ? field : `${prefix}.${field}`);

/** Kinds that are never shipped (BR-F07-53, BR-F07-54). */
const UNSHIPPED_KINDS: readonly string[] = ['service', 'digital'];

/** The track_inventory of a new variant: the type's default, else the store's (BR-F07-53/54/57). */
export function defaultTrackInventory(type: TypeRow, settings: CatalogSettings): boolean {
  if (type.track_inventory_default !== null) return type.track_inventory_default;
  if (type.kind === 'service' || type.kind === 'digital') return false;
  return settings.trackInventoryDefault;
}

/**
 * The columns a variant input sets, validated (BR-F07-21…27, 53). Problems go to `issues` with
 * the field path `<prefix>.<field>`; the caller throws them together.
 */
export function variantColumns(
  input: VariantInput,
  options: {
    prefix: string;
    type: TypeRow;
    settings: CatalogSettings;
    current?: VariantRow | undefined;
    now: Date;
    issues: Issues;
  },
): VariantColumns {
  const { prefix, type, settings, current, issues } = options;
  const field = (name: string) => dotted(prefix, name);
  const out: VariantColumns = {};

  if (input.sku !== undefined) {
    const sku = input.sku === null ? '' : input.sku.trim();
    if (sku === '') {
      if (settings.skuRequired) {
        issues.add(new ApiError({ code: 'REQUIRED', field: field('sku') }));
      } else out.sku = null;
    } else if (/\s/.test(sku) || !SKU_FORMAT.test(sku)) {
      issues.add(invalid(field('sku'), 'invalid_format'));
    } else out.sku = sku;
  } else if (current === undefined && settings.skuRequired) {
    issues.add(new ApiError({ code: 'REQUIRED', field: field('sku') }));
  }

  if (input.name !== undefined) {
    const name = input.name === null ? '' : normalizeText(input.name);
    out.name = name === '' ? null : name;
  }
  if (input.gtin !== undefined) {
    if (input.gtin === null || input.gtin.trim() === '') {
      out.gtin = null;
      out.gtin_format = null;
    } else {
      const gtin = issues.run(() => normalizeGtin(input.gtin as string, field('gtin')));
      if (gtin) {
        out.gtin = gtin.gtin;
        out.gtin_format = gtin.format;
      }
    }
  }
  if (input.isbn !== undefined) {
    if (input.isbn === null || input.isbn.trim() === '') out.isbn = null;
    else {
      const isbn = issues.run(() => normalizeIsbn(input.isbn as string, field('isbn')));
      if (isbn !== undefined) out.isbn = isbn;
    }
  }
  if (input.mpn !== undefined) {
    const mpn = input.mpn === null ? '' : normalizeText(input.mpn);
    out.mpn = mpn === '' ? null : mpn;
  }

  if (input.weight !== undefined) {
    if (input.weight === null) out.weight_grams = null;
    else {
      const grams = toGrams(input.weight.value, input.weight.unit);
      if (Number(grams) > MAX_WEIGHT_GRAMS) {
        issues.add(new ApiError({ code: 'OUT_OF_RANGE', field: field('weight') }));
      } else out.weight_grams = grams;
    }
  }
  if (input.dimensions !== undefined) {
    if (input.dimensions === null) {
      out.length_mm = null;
      out.width_mm = null;
      out.height_mm = null;
    } else {
      const { unit } = input.dimensions;
      if (input.dimensions.length !== undefined) {
        out.length_mm = toMillimetres(input.dimensions.length, unit);
      }
      if (input.dimensions.width !== undefined) {
        out.width_mm = toMillimetres(input.dimensions.width, unit);
      }
      if (input.dimensions.height !== undefined) {
        out.height_mm = toMillimetres(input.dimensions.height, unit);
      }
    }
  }

  if (input.track_inventory !== undefined) out.track_inventory = input.track_inventory;
  else if (current === undefined) out.track_inventory = defaultTrackInventory(type, settings);

  if (input.quantity_limits !== undefined || current === undefined) {
    const limits = input.quantity_limits ?? {};
    const merged = {
      min: limits.min_per_order ?? current?.min_quantity_per_order ?? 1,
      max:
        limits.max_per_order === undefined
          ? (current?.max_quantity_per_order ?? null)
          : limits.max_per_order,
      increment: limits.increment ?? current?.quantity_increment ?? 1,
      perCustomer:
        limits.max_per_customer === undefined
          ? (current?.max_quantity_per_customer ?? null)
          : limits.max_per_customer,
    };
    const problem = quantityLimitProblem(merged);
    if (problem) {
      issues.add(
        productError('INVALID_QUANTITY_LIMITS', field('quantity_limits'), { reason: problem }),
      );
    } else {
      out.min_quantity_per_order = merged.min;
      out.max_quantity_per_order = merged.max;
      out.quantity_increment = merged.increment;
      out.max_quantity_per_customer = merged.perCustomer;
    }
  }

  if (input.preorder !== undefined) {
    const preorder = input.preorder;
    if (preorder.enabled !== undefined) out.is_preorder = preorder.enabled;
    if (preorder.end_at !== undefined) {
      if (preorder.end_at === null) out.preorder_end_at = null;
      else {
        const end = new Date(preorder.end_at);
        if (end.getTime() <= options.now.getTime()) {
          issues.add(invalid(field('preorder.end_at'), 'must_be_in_the_future'));
        } else out.preorder_end_at = end;
      }
    }
    if (preorder.global_threshold !== undefined) {
      out.preorder_global_threshold = preorder.global_threshold;
    }
    if (preorder.ships_on !== undefined) out.preorder_ships_on = preorder.ships_on;
  }

  if (input.is_shipping_required !== undefined) {
    if (input.is_shipping_required === true && UNSHIPPED_KINDS.includes(type.kind)) {
      issues.add(invalid(field('is_shipping_required'), 'shipping_not_allowed_for_kind'));
    } else out.is_shipping_required = input.is_shipping_required;
  }
  if (input.is_open_amount !== undefined) {
    if (input.is_open_amount && type.kind !== 'gift_card') {
      issues.add(invalid(field('is_open_amount'), 'only_for_gift_cards'));
    } else out.is_open_amount = input.is_open_amount;
  }
  if (input.external_reference !== undefined) out.external_reference = input.external_reference;
  if (input.metadata !== undefined) out.metadata = input.metadata;
  if (input.private_metadata !== undefined) out.private_metadata = input.private_metadata;
  return out;
}

/**
 * SKU and external reference must be unique among non-deleted variants (BR-F07-21, 28): against
 * the database and against `batch`, the other variants of the same request.
 */
export async function checkVariantUniqueness(
  environmentId: string,
  columns: VariantColumns,
  options: {
    prefix: string;
    excludeId?: string | undefined;
    batchSkus?: Map<string, number>;
    batchReferences?: Map<string, number>;
    index?: number;
    issues: Issues;
  },
): Promise<void> {
  const field = (name: string) => dotted(options.prefix, name);
  const live = and(
    eq(schema.productVariant.environment_id, environmentId),
    sql`${schema.productVariant.deleted_at} is null`,
    options.excludeId ? sql`${schema.productVariant.id} <> ${options.excludeId}` : sql`true`,
  );
  if (typeof columns.sku === 'string') {
    const [found] = await db
      .select({ id: schema.productVariant.id })
      .from(schema.productVariant)
      .where(and(live, sql`${schema.productVariant.sku} = ${columns.sku}`))
      .limit(1);
    const key = columns.sku.toLowerCase();
    const other = options.batchSkus?.get(key);
    if (found || (other !== undefined && other !== options.index)) {
      options.issues.add(
        new ApiError({
          code: 'UNIQUE',
          field: field('sku'),
          ...(found ? { details: { conflicting_variant: encodePublicId('var', found.id) } } : {}),
        }),
      );
    }
  }
  if (typeof columns.external_reference === 'string') {
    const [found] = await db
      .select({ id: schema.productVariant.id })
      .from(schema.productVariant)
      .where(and(live, eq(schema.productVariant.external_reference, columns.external_reference)))
      .limit(1);
    const other = options.batchReferences?.get(columns.external_reference);
    if (found || (other !== undefined && other !== options.index)) {
      options.issues.add(new ApiError({ code: 'UNIQUE', field: field('external_reference') }));
    }
  }
}

/** BR-F07-24: another non-deleted variant with the same GTIN is a warning, not an error. */
export async function duplicateGtinWarning(
  environmentId: string,
  gtin: string | null | undefined,
  excludeId: string | undefined,
  field: string,
) {
  if (!gtin) return [];
  const [found] = await db
    .select({ id: schema.productVariant.id })
    .from(schema.productVariant)
    .where(
      and(
        eq(schema.productVariant.environment_id, environmentId),
        eq(schema.productVariant.gtin, gtin),
        sql`${schema.productVariant.deleted_at} is null`,
        excludeId ? sql`${schema.productVariant.id} <> ${excludeId}` : sql`true`,
      ),
    )
    .limit(1);
  return found
    ? [
        {
          code: 'DUPLICATE_GTIN',
          field,
          details: { conflicting_variant: encodePublicId('var', found.id) },
        },
      ]
    : [];
}
