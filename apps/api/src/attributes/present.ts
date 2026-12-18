import { createHash } from 'node:crypto';
import {
  encodePublicId,
  type Attribute,
  type AttributeGroup,
  type AttributeValue,
} from '@commerce/contracts';
import { db, inArray, schema } from '@commerce/db';
import type { GroupInfo } from './ports.js';

type AttributeRow = schema.AttributeRow;
type ValueRow = schema.AttributeValueRow;
type AttributeTranslationRow = typeof schema.attributeTranslation.$inferSelect;
type ValueTranslationRow = typeof schema.attributeValueTranslation.$inferSelect;

const iso = (value: Date | string) => new Date(value).toISOString();
const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** F06 §5.2 `source_hash`: the default-locale texts a translation was made from. */
export const attributeSourceHash = (
  row: Pick<AttributeRow, 'name' | 'help_text' | 'placeholder' | 'unit_label'>,
) => sha256([row.name, row.help_text, row.placeholder, row.unit_label]);

/** F06 §5.4 `source_hash` of a value. */
export const valueSourceHash = (row: Pick<ValueRow, 'name' | 'plain_text' | 'rich_text'>) =>
  sha256([row.name, row.plain_text, row.rich_text]);

export async function loadAttributeTranslations(
  ids: readonly string[],
): Promise<Map<string, AttributeTranslationRow[]>> {
  const map = new Map<string, AttributeTranslationRow[]>();
  if (ids.length === 0) return map;
  const rows = await db
    .select()
    .from(schema.attributeTranslation)
    .where(inArray(schema.attributeTranslation.attribute_id, [...ids]));
  for (const row of rows) {
    const list = map.get(row.attribute_id) ?? [];
    list.push(row);
    map.set(row.attribute_id, list);
  }
  return map;
}

export async function loadValueTranslations(
  ids: readonly string[],
): Promise<Map<string, ValueTranslationRow[]>> {
  const map = new Map<string, ValueTranslationRow[]>();
  if (ids.length === 0) return map;
  const rows = await db
    .select()
    .from(schema.attributeValueTranslation)
    .where(inArray(schema.attributeValueTranslation.attribute_value_id, [...ids]));
  for (const row of rows) {
    const list = map.get(row.attribute_value_id) ?? [];
    list.push(row);
    map.set(row.attribute_value_id, list);
  }
  return map;
}

export function presentAttribute(
  row: AttributeRow,
  translations: readonly AttributeTranslationRow[] = [],
  groups: ReadonlyMap<string, GroupInfo> = new Map(),
): Attribute {
  const hash = attributeSourceHash(row);
  const group = row.attribute_group_id ? groups.get(row.attribute_group_id) : undefined;
  return {
    id: encodePublicId('atr', row.id),
    attribute_type: row.attribute_type,
    input_type: row.input_type,
    entity_type: row.entity_type,
    reference_type_ids: row.reference_type_ids.map((id) =>
      encodePublicId(row.entity_type === 'page' ? 'ptp' : 'pty', id),
    ),
    name: row.name,
    slug: row.slug,
    previous_slugs: row.previous_slugs,
    description: row.description,
    help_text: row.help_text,
    placeholder: row.placeholder,
    group: group
      ? { id: encodePublicId('atg', group.id), slug: group.slug, name: group.name }
      : null,
    unit_system: row.unit_system,
    unit: row.unit,
    unit_label: row.unit_label,
    input_config: row.input_config,
    default_value: row.default_value,
    value_required: row.value_required,
    visible_in_storefront: row.visible_in_storefront,
    filterable_in_storefront: row.filterable_in_storefront,
    badge_in_storefront: row.badge_in_storefront,
    filterable_in_dashboard: row.filterable_in_dashboard,
    available_in_grid: row.available_in_grid,
    storefront_search_weight: row.storefront_search_weight,
    is_unique: row.is_unique,
    value_sort: row.value_sort,
    facet_display: row.facet_display,
    range_buckets: row.range_buckets,
    external_reference: row.external_reference,
    value_count: row.value_count,
    usage_count: row.usage_count,
    assigned_type_count: row.assigned_type_count,
    translations: [...translations]
      .sort((a, b) => a.locale.localeCompare(b.locale))
      .map((t) => ({
        locale: t.locale,
        name: t.name,
        help_text: t.help_text,
        placeholder: t.placeholder,
        unit_label: t.unit_label,
        status: t.status,
        translated_by: t.translated_by,
        is_outdated: t.source_hash !== hash,
      })),
    metadata: row.metadata,
    private_metadata: row.private_metadata,
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

export function presentValue(
  row: ValueRow,
  translations: readonly ValueTranslationRow[] = [],
): AttributeValue {
  const hash = valueSourceHash(row);
  const isSwatch = row.value_kind === 'swatch';
  return {
    id: encodePublicId('atv', row.id),
    attribute_id: encodePublicId('atr', row.attribute_id),
    name: row.name,
    slug: row.slug,
    previous_slugs: row.previous_slugs,
    sort_order: row.sort_order,
    is_archived: row.is_archived,
    swatch: isSwatch
      ? {
          hex: row.swatch_hex,
          asset: row.swatch_asset_id ? encodePublicId('ast', row.swatch_asset_id) : null,
        }
      : null,
    external_reference: row.external_reference,
    usage_count: row.usage_count,
    translations: [...translations]
      .sort((a, b) => a.locale.localeCompare(b.locale))
      .map((t) => ({
        locale: t.locale,
        name: t.name,
        status: t.status,
        translated_by: t.translated_by,
        is_outdated: t.source_hash !== hash,
      })),
    metadata: row.metadata,
    private_metadata: row.private_metadata,
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

// ---------------------------------------------------------------------------------------------
// Attribute groups (F06.4)

type GroupRow = schema.AttributeGroupRow;
type GroupTranslationRow = typeof schema.attributeGroupTranslation.$inferSelect;

/** F06 §5.6 `source_hash`: the default-locale texts a group translation was made from. */
export const groupSourceHash = (row: Pick<GroupRow, 'name' | 'description'>) =>
  sha256([row.name, row.description]);

export async function loadGroupTranslations(
  ids: readonly string[],
): Promise<Map<string, GroupTranslationRow[]>> {
  const map = new Map<string, GroupTranslationRow[]>();
  if (ids.length === 0) return map;
  const rows = await db
    .select()
    .from(schema.attributeGroupTranslation)
    .where(inArray(schema.attributeGroupTranslation.attribute_group_id, [...ids]));
  for (const row of rows) {
    const list = map.get(row.attribute_group_id) ?? [];
    list.push(row);
    map.set(row.attribute_group_id, list);
  }
  return map;
}

export const presentGroupTranslation = (t: GroupTranslationRow, hash: string) => ({
  locale: t.locale,
  name: t.name,
  description: t.description,
  status: t.status,
  translated_by: t.translated_by,
  is_outdated: t.source_hash !== hash,
});

export function presentGroup(
  row: GroupRow,
  translations: readonly GroupTranslationRow[] = [],
  attributeCount = 0,
): AttributeGroup {
  const hash = groupSourceHash(row);
  return {
    id: encodePublicId('atg', row.id),
    name: row.name,
    slug: row.slug,
    description: row.description,
    sort_order: row.sort_order,
    is_collapsed_by_default: row.is_collapsed_by_default,
    visible_in_storefront: row.visible_in_storefront,
    applies_to: row.applies_to,
    attribute_count: attributeCount,
    translations: [...translations]
      .sort((a, b) => a.locale.localeCompare(b.locale))
      .map((t) => presentGroupTranslation(t, hash)),
    metadata: row.metadata,
    private_metadata: row.private_metadata,
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}
