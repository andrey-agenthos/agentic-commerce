import { ApiError, attributeError, decodePublicId, type ErrorItem } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import type { AttributeAssets } from './ports.js';
import {
  freeSlug,
  isPredefined,
  normalizeHex,
  normalizeName,
  slugBase,
  SLUG_FORMAT,
  MAX_SLUG_LENGTH,
} from './rules.js';
import { environmentOf, invalid, notFound } from './support.js';

type AttributeRow = schema.AttributeRow;
type ValueRow = schema.AttributeValueRow;

/** BR-F06-10. */
export const MAX_VALUES_PER_ATTRIBUTE = 10_000;

export type ValueInput = {
  name: string;
  slug?: string | undefined;
  swatch_hex?: string | undefined;
  swatch_asset?: string | undefined;
  external_reference?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
  private_metadata?: Record<string, unknown> | undefined;
};

export type SkippedValue = { index: number; name: string; existing_id: string };
export type RejectedValue = { index: number; errors: ErrorItem[] };

/** Checks the swatch fields against the attribute's `swatch_mode` (BR-F06-18, §5.13.3). */
export async function resolveSwatch(
  attribute: AttributeRow,
  input: { hex: string | null | undefined; asset: string | null | undefined },
  assets: AttributeAssets,
  prefix: string,
): Promise<{ hex: string | null; assetId: string | null }> {
  const mode = (attribute.input_config['swatch_mode'] as string | undefined) ?? 'color_or_image';
  let hex: string | null = null;
  if (input.hex !== undefined && input.hex !== null) {
    const normalized = normalizeHex(input.hex);
    if (!normalized) throw invalid(`${prefix}swatch_hex`, 'invalid_hex');
    hex = normalized;
  }
  let assetId: string | null = null;
  if (input.asset !== undefined && input.asset !== null) {
    const id = decodePublicId('ast', input.asset);
    if (!id) throw invalid(`${prefix}swatch_asset`, 'invalid_id');
    const info = await assets.lookup(id);
    if (!info) throw notFound(`${prefix}swatch_asset`);
    if (info.kind === 'other') throw invalid(`${prefix}swatch_asset`, 'not_an_image');
    if (!info.ready) throw attributeError('ASSET_NOT_READY', `${prefix}swatch_asset`);
    assetId = id;
  }
  if (mode === 'color' && hex === null) {
    throw attributeError('SWATCH_COLOR_REQUIRED', `${prefix}swatch_hex`);
  }
  if (mode === 'image' && assetId === null) {
    throw attributeError('SWATCH_IMAGE_REQUIRED', `${prefix}swatch_asset`);
  }
  if (mode === 'color_or_image' && hex === null && assetId === null) {
    throw attributeError('SWATCH_COLOR_REQUIRED', `${prefix}swatch_hex`);
  }
  return { hex, assetId };
}

type Existing = {
  id: string;
  name: string;
  slug: string | null;
  previous_slugs: string[];
};

export type InsertOptions = {
  /** 0-based insert position (single create); bulk inserts append. */
  position?: number | undefined;
  /** Skip a name or slug that exists (or repeats earlier in the list) instead of failing. */
  skipExisting: boolean;
  /** Prefix of error fields: `''` for one value, `items[3].` in a list. */
  fieldPrefix: (index: number) => string;
  /** Collect per-row errors instead of throwing the first. */
  collectErrors: boolean;
};

/**
 * Inserts choices of a dropdown, multiselect or swatch attribute (F06 §9.2.2): checks names and
 * slugs against the attribute's values, orders them densely and keeps `value_count`. Events and
 * audit are the caller's, which knows whether the values are part of an attribute create.
 */
export async function insertChoiceValues(
  context: OperationContext,
  attribute: AttributeRow,
  items: readonly ValueInput[],
  assets: AttributeAssets,
  options: InsertOptions,
): Promise<{ created: ValueRow[]; skipped: SkippedValue[]; rejected: RejectedValue[] }> {
  const environment = environmentOf(context);
  const type = attribute.input_type;
  if (type === 'boolean') throw attributeError('SYSTEM_VALUE');
  if (!isPredefined(type)) throw invalid('attribute', 'values_are_not_predefined');

  const existing: Existing[] = await db
    .select({
      id: schema.attributeValue.id,
      name: schema.attributeValue.name,
      slug: schema.attributeValue.slug,
      previous_slugs: schema.attributeValue.previous_slugs,
    })
    .from(schema.attributeValue)
    .where(sql`${schema.attributeValue.attribute_id} = ${attribute.id}`);

  const byName = new Map(existing.map((v) => [normalizeName(v.name), v.id]));
  const bySlug = new Map<string, string>();
  const byExternal = new Set<string>();
  for (const v of existing) if (v.slug) bySlug.set(v.slug, v.id);
  const staleSlugOwners = new Set<string>();

  const externals = await db
    .select({ external_reference: schema.attributeValue.external_reference })
    .from(schema.attributeValue)
    .where(
      sql`${schema.attributeValue.attribute_id} = ${attribute.id} and ${schema.attributeValue.external_reference} is not null`,
    );
  for (const e of externals) if (e.external_reference) byExternal.add(e.external_reference);

  if (existing.length + items.length > MAX_VALUES_PER_ATTRIBUTE) {
    throw new ApiError({
      code: 'PLAN_LIMIT_EXCEEDED',
      field: 'items',
      details: { max: MAX_VALUES_PER_ATTRIBUTE },
    });
  }

  const skipped: SkippedValue[] = [];
  const rejected: RejectedValue[] = [];
  const rows: (typeof schema.attributeValue.$inferInsert)[] = [];
  const rowItemIndex: number[] = [];
  const startOrder = existing.length;
  const position = Math.min(options.position ?? startOrder, startOrder);
  const actor = {
    created_by_type: context.principal.actor.type,
    created_by_id: context.principal.actor.id,
    updated_by_type: context.principal.actor.type,
    updated_by_id: context.principal.actor.id,
  };

  for (const [index, item] of items.entries()) {
    const prefix = options.fieldPrefix(index);
    try {
      const name = item.name.normalize('NFC').trim().replace(/\s+/g, ' ');
      if (name === '') throw invalid(`${prefix}name`, 'blank');
      const norm = normalizeName(name);
      const explicitSlug = item.slug?.trim();
      if (
        explicitSlug !== undefined &&
        (!SLUG_FORMAT.test(explicitSlug) || explicitSlug.length > MAX_SLUG_LENGTH)
      ) {
        throw invalid(`${prefix}slug`, 'invalid_slug');
      }
      const duplicateId = byName.get(norm) ?? (explicitSlug ? bySlug.get(explicitSlug) : undefined);
      if (duplicateId !== undefined) {
        if (options.skipExisting) {
          skipped.push({ index, name: item.name, existing_id: duplicateId });
          continue;
        }
        throw new ApiError({
          code: 'UNIQUE',
          field: `${prefix}${byName.has(norm) ? 'name' : 'slug'}`,
        });
      }
      const slug = explicitSlug ?? (await freeSlug(slugBase(name, 'value'), (s) => bySlug.has(s)));
      if (item.external_reference !== undefined && byExternal.has(item.external_reference)) {
        throw new ApiError({ code: 'UNIQUE', field: `${prefix}external_reference` });
      }
      let swatch: { hex: string | null; assetId: string | null } = { hex: null, assetId: null };
      if (type === 'swatch') {
        swatch = await resolveSwatch(
          attribute,
          { hex: item.swatch_hex, asset: item.swatch_asset },
          assets,
          prefix,
        );
      } else if (item.swatch_hex !== undefined || item.swatch_asset !== undefined) {
        throw invalid(`${prefix}swatch_hex`, 'not_a_swatch_attribute');
      }

      // E26: a current slug takes precedence over an old one of another value.
      for (const v of existing) if (v.previous_slugs.includes(slug)) staleSlugOwners.add(slug);

      const placeholderId = `pending-${String(index)}`;
      byName.set(norm, placeholderId);
      bySlug.set(slug, placeholderId);
      if (item.external_reference !== undefined) byExternal.add(item.external_reference);
      rowItemIndex.push(index);
      rows.push({
        environment_id: environment.id,
        attribute_id: attribute.id,
        value_kind: type,
        name: name.slice(0, 255),
        slug,
        swatch_hex: swatch.hex,
        swatch_asset_id: swatch.assetId,
        external_reference: item.external_reference ?? null,
        metadata: item.metadata ?? {},
        private_metadata: item.private_metadata ?? {},
        sort_order: 0,
        ...actor,
      });
    } catch (error) {
      if (!options.collectErrors || !(error instanceof ApiError)) throw error;
      rejected.push({ index, errors: [...error.items] });
    }
  }

  if (rows.length === 0) return { created: [], skipped, rejected };

  if (options.position !== undefined && position < startOrder) {
    await db.execute(sql`update attribute_value set sort_order = sort_order + ${rows.length}
      where attribute_id = ${attribute.id} and sort_order >= ${position}`);
  }
  rows.forEach((row, offset) => {
    row.sort_order = position + offset;
  });
  for (const slug of staleSlugOwners) {
    await db.execute(sql`update attribute_value set previous_slugs = array_remove(previous_slugs, ${slug})
      where attribute_id = ${attribute.id} and ${slug} = any(previous_slugs)`);
  }
  const created = await db.insert(schema.attributeValue).values(rows).returning();
  // A repeat inside the list points at the row created for its first occurrence.
  const createdByItem = new Map(
    created.map((row, i) => [`pending-${String(rowItemIndex[i])}`, row.id]),
  );
  for (const entry of skipped) {
    entry.existing_id = createdByItem.get(entry.existing_id) ?? entry.existing_id;
  }
  await db.execute(
    sql`update attribute set value_count = value_count + ${created.length} where id = ${attribute.id}`,
  );
  for (const row of created) {
    if (row.swatch_asset_id) await assets.recordUsage(row.id, row.swatch_asset_id);
  }
  return { created, skipped, rejected };
}

/** Rewrites `sort_order` as 0..n-1 in the current order (after a delete). */
export async function renumberValues(attributeId: string): Promise<void> {
  await db.execute(sql`update attribute_value v set sort_order = r.pos
    from (select id, row_number() over (order by sort_order, created_at, id) - 1 as pos
            from attribute_value where attribute_id = ${attributeId}) r
    where v.id = r.id and v.sort_order <> r.pos`);
}
