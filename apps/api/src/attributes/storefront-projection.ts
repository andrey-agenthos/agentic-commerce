import { encodePublicId } from '@commerce/contracts';
import { db, sql, type schema } from '@commerce/db';
import {
  DatabaseAssetDelivery,
  type AttributeOwner,
  type StorefrontAttribute,
  type StorefrontAxis,
  type StorefrontOptions,
  type StorefrontSelection,
} from '../products/ports.js';
import {
  allowedAttributes,
  heldRows,
  isMultiValued,
  selectionAxesOf,
  loadOwner,
  uuidArray,
  type HeldRow,
} from './assignment-store.js';
import type { AttributeDependencies, ReferenceEntity } from './ports.js';
import { REFERENCE_PREFIX } from './references.js';
import { orderValues, type Translated } from './storefront-order.js';
import { canonical, decimal } from './validation/decimal.js';
import {
  convert,
  displayUnitFor,
  formatWithUnit,
  isCatalogSystem,
  baseUnitOf,
  symbolOf,
} from './validation/units.js';

// F06 §9.1 and §9.3: what the storefront shows of the values an owner holds. Only attributes
// with `visible_in_storefront` appear (BR-F06-39), values and names come in the locale of the
// channel with the default as fallback, and reference targets only when they are visible in the
// channel.

type AttributeRow = schema.AttributeRow;
type ValueRow = schema.AttributeValueRow;

export const REFERENCE_FIELDS = [
  ['reference_product_id', 'product'],
  ['reference_variant_id', 'product_variant'],
  ['reference_category_id', 'category'],
  ['reference_collection_id', 'collection'],
  ['reference_page_id', 'page'],
  ['reference_brand_id', 'brand'],
] as const satisfies readonly (readonly [keyof ValueRow, ReferenceEntity])[];

/** Translated names of values, by value id, in `locale`. */
export async function valueNames(
  valueIds: readonly string[],
  locale: string | undefined,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (valueIds.length === 0 || locale === undefined) return out;
  const found = await db.execute<{ id: string; name: string | null }>(
    sql`select attribute_value_id as id, name from attribute_value_translation
      where attribute_value_id = any(${uuidArray(valueIds)}) and lower(locale) = ${locale.toLowerCase()}
        and status = 'published' and name is not null`,
  );
  for (const row of found.rows) if (row.name) out.set(row.id, row.name);
  return out;
}

type TranslatedText = Pick<ValueRow, 'name' | 'plain_text' | 'rich_text' | 'rich_text_plaintext'>;

/** Published translations of the texts owners hold, by value id, in `locale` (§5.13.5, §5.13.6). */
async function ownedTexts(
  rows: readonly HeldRow[],
  locale: string | undefined,
): Promise<Map<string, TranslatedText>> {
  const ids = rows.flatMap(({ value }) =>
    value.value_kind === 'plain_text' || value.value_kind === 'rich_text' ? [value.id] : [],
  );
  if (ids.length === 0 || locale === undefined) return new Map();
  const found = await db.execute<TranslatedText & { id: string }>(
    sql`select attribute_value_id as id, name, plain_text, rich_text, rich_text_plaintext
      from attribute_value_translation
      where attribute_value_id = any(${uuidArray(ids)}) and lower(locale) = ${locale.toLowerCase()}
        and status = 'published' and name is not null`,
  );
  return new Map(found.rows.map((row) => [row.id, row]));
}

/** Translated names and help texts of attributes, by attribute id. */
export async function attributeTexts(
  attributeIds: readonly string[],
  locale: string | undefined,
): Promise<Map<string, { name: string | null; helpText: string | null }>> {
  const out = new Map<string, { name: string | null; helpText: string | null }>();
  if (attributeIds.length === 0 || locale === undefined) return out;
  const found = await db.execute<{ id: string; name: string | null; help_text: string | null }>(
    sql`select attribute_id as id, name, help_text from attribute_translation
      where attribute_id = any(${uuidArray(attributeIds)}) and lower(locale) = ${locale.toLowerCase()}
        and status = 'published'`,
  );
  for (const row of found.rows) out.set(row.id, { name: row.name, helpText: row.help_text });
  return out;
}

export type GroupFacts = {
  slug: string;
  name: string;
  description: string | null;
  sort: number;
};

/** The storefront-visible groups among `ids`, with their texts in `locale`. */
export async function groupsOf(
  ids: readonly string[],
  locale: string | undefined,
): Promise<Map<string, GroupFacts>> {
  const out = new Map<string, GroupFacts>();
  if (ids.length === 0) return out;
  const found = await db.execute<{
    id: string;
    slug: string;
    name: string;
    description: string | null;
    sort_order: number;
    t_name: string | null;
    t_description: string | null;
  }>(
    sql`select g.id, g.slug, g.name, g.description, g.sort_order, t.name as t_name, t.description as t_description
      from attribute_group g
      left join attribute_group_translation t on t.attribute_group_id = g.id
        and lower(t.locale) = ${(locale ?? '').toLowerCase()} and t.status = 'published'
      where g.id = any(${uuidArray(ids)}) and g.visible_in_storefront`,
  );
  for (const row of found.rows) {
    out.set(row.id, {
      slug: row.slug,
      name: row.t_name ?? row.name,
      description: row.t_description ?? row.description,
      sort: row.sort_order,
    });
  }
  return out;
}

const OPTIONS: StorefrontOptions = {};

/** The value slug of a numeric axis value: the canonical number and the unit code (`16gb`). */
export function numericSlug(attribute: Pick<AttributeRow, 'unit'>, value: ValueRow): string {
  const number = value.numeric_value === null ? '' : canonical(decimal(value.numeric_value));
  return `${number}${attribute.unit ?? ''}`.toLowerCase();
}

type Projector = {
  deps: AttributeDependencies;
  options: StorefrontOptions;
  names: Map<string, string>;
  texts: Map<string, TranslatedText>;
  assets: Map<
    string,
    { url: string; width: number | null; height: number | null; alt: string | null }
  >;
  files: Map<string, { url: string; content_type: string; name: string; size: number }>;
  references: Map<string, { entity_type: string; id: string; slug: string; name: string }>;
};

function numericElement(attribute: AttributeRow, value: ValueRow, options: StorefrontOptions) {
  const system = attribute.unit_system;
  const places = Number(attribute.input_config['decimal_places'] ?? 0);
  const own = value.numeric_value === null ? decimal(0) : decimal(value.numeric_value);
  const base = value.numeric_value_base === null ? own : decimal(value.numeric_value_base);
  const display = formatWithUnit(own, places, system, attribute.unit, attribute.unit_label);
  let converted: { value: string; unit: string; display: string } | undefined;
  if (isCatalogSystem(system)) {
    const requested = options.units?.[system];
    const target =
      requested ??
      (options.unitSystem ? displayUnitFor(system, base, options.unitSystem) : undefined);
    if (target !== undefined && target !== attribute.unit) {
      try {
        const out = convert(base, system, baseUnitOf(system), target, Math.max(places, 2));
        converted = {
          value: canonical(out),
          unit: target,
          display: `${canonical(out)} ${symbolOf(target)}`,
        };
      } catch {
        converted = undefined;
      }
    }
  }
  return {
    value: value.numeric_value === null ? null : canonical(own),
    unit: attribute.unit,
    unit_system: system,
    base_value: value.numeric_value_base === null ? null : canonical(base),
    base_unit: isCatalogSystem(system) ? baseUnitOf(system) : null,
    display,
    ...(converted ? { converted } : {}),
  };
}

export function elementOf(
  projector: Projector,
  attribute: AttributeRow,
  value: ValueRow,
): ({ slug: string | null; name: string } & Record<string, unknown>) | undefined {
  const name = projector.names.get(value.id) ?? value.name;
  switch (attribute.input_type) {
    case 'dropdown':
    case 'multiselect':
      return { id: encodePublicId('atv', value.id), slug: value.slug, name };
    case 'swatch': {
      const image = value.swatch_asset_id ? projector.assets.get(value.swatch_asset_id) : undefined;
      return {
        id: encodePublicId('atv', value.id),
        slug: value.slug,
        name,
        swatch: { hex: value.swatch_hex, image: image ?? null },
      };
    }
    case 'boolean':
      return {
        id: encodePublicId('atv', value.id),
        slug: value.slug,
        name,
        boolean: value.boolean_value === true,
      };
    case 'plain_text': {
      const text = projector.texts.get(value.id) ?? value;
      return { slug: null, name: text.name, plain_text: text.plain_text };
    }
    case 'rich_text': {
      const text = projector.texts.get(value.id) ?? value;
      return {
        slug: null,
        name: text.name,
        rich_text: text.rich_text,
        plaintext: text.rich_text_plaintext,
      };
    }
    case 'numeric': {
      const numeric = numericElement(attribute, value, projector.options);
      return { slug: null, name: numeric.display, numeric };
    }
    case 'date':
      return { slug: null, name: value.name, date: value.date_value };
    case 'date_time':
      return {
        slug: null,
        name: value.name,
        date_time: value.date_time_value?.toISOString() ?? null,
      };
    case 'file': {
      const file = value.file_asset_id ? projector.files.get(value.file_asset_id) : undefined;
      return file ? { slug: null, name: value.name, file } : undefined;
    }
    case 'url':
      return { slug: null, name: value.name, url: value.url_value };
    case 'email':
      return { slug: null, name: value.name, email: value.email_value };
    case 'reference':
    case 'multi_reference': {
      for (const [field, entity] of REFERENCE_FIELDS) {
        const target = value[field];
        if (!target) continue;
        const found = projector.references.get(`${entity}:${target}`);
        return found ? { slug: found.slug, name: found.name, reference: found } : undefined;
      }
      return undefined;
    }
  }
}

export function displayOf(
  attribute: AttributeRow,
  values: readonly ({ slug: string | null; name: string } & Record<string, unknown>)[],
): string {
  return values
    .map((value) => {
      const numeric = value['numeric'] as
        { display?: string; converted?: { display: string } } | undefined;
      return numeric?.converted?.display ?? numeric?.display ?? value.name;
    })
    .join(attribute.input_type === 'plain_text' ? ' ' : ', ');
}

/** Loads what the projection needs for the held rows: names, assets, files and references. */
export async function prepare(
  deps: AttributeDependencies,
  options: StorefrontOptions,
  attributes: ReadonlyMap<string, AttributeRow>,
  rows: readonly HeldRow[],
): Promise<Projector> {
  const names = await valueNames(
    rows.map((row) => row.value.id),
    options.locale,
  );
  const texts = await ownedTexts(rows, options.locale);
  const delivery = new DatabaseAssetDelivery();
  const swatchIds = rows.flatMap((row) =>
    row.value.swatch_asset_id ? [row.value.swatch_asset_id] : [],
  );
  const fileIds = rows.flatMap((row) => (row.value.file_asset_id ? [row.value.file_asset_id] : []));
  const delivered = await delivery.deliver([...swatchIds, ...fileIds]);
  const assets = new Map<
    string,
    { url: string; width: number | null; height: number | null; alt: string | null }
  >();
  for (const id of swatchIds) {
    const item = delivered.get(id);
    if (item)
      assets.set(id, { url: item.url, width: item.width, height: item.height, alt: item.alt });
  }
  const files = new Map<
    string,
    { url: string; content_type: string; name: string; size: number }
  >();
  for (const id of fileIds) {
    const item = delivered.get(id);
    const info = await deps.assets.lookupFile(id);
    if (item && info) {
      files.set(id, {
        url: item.url,
        content_type: info.mimeType,
        name: info.filename,
        size: info.bytes,
      });
    }
  }
  const references = new Map<
    string,
    { entity_type: string; id: string; slug: string; name: string }
  >();
  for (const [field, entity] of REFERENCE_FIELDS) {
    const ids = [
      ...new Set(
        rows.flatMap((row) => {
          const attribute = attributes.get(row.attributeId);
          const target = row.value[field];
          return attribute && target ? [target] : [];
        }),
      ),
    ];
    if (ids.length === 0) continue;
    const visible =
      options.channelId === undefined
        ? new Set(ids)
        : await deps.targets.visibleIn(entity, ids, options.channelId);
    const described = await deps.targets.describe(entity, ids);
    for (const id of ids) {
      const target = described.get(id);
      if (target && visible.has(id)) {
        references.set(`${entity}:${id}`, {
          entity_type: entity,
          id: encodePublicId(REFERENCE_PREFIX[entity], id),
          slug: target.slug,
          name: target.name,
        });
      }
    }
  }
  return { deps, options, names, texts, assets, files, references };
}

/** `AttributeAssignmentOutput[]` of the owner for the storefront (§9.1), in the type's order. */
export async function storefrontAttributesOf(
  deps: AttributeDependencies,
  owner: AttributeOwner,
  options: StorefrontOptions = OPTIONS,
): Promise<StorefrontAttribute[]> {
  const info = await loadOwner(owner);
  if (!info) return [];
  const found = await storefrontAttributesByOwner(
    deps,
    owner.kind,
    info.typeId,
    [owner.id],
    options,
  );
  return found.get(owner.id) ?? [];
}

/** The same for several owners of one type, in one set of reads; owners without values are left out. */
export async function storefrontAttributesByOwner(
  deps: AttributeDependencies,
  kind: AttributeOwner['kind'],
  typeId: string,
  ownerIds: readonly string[],
  options: StorefrontOptions = OPTIONS,
): Promise<Map<string, StorefrontAttribute[]>> {
  const out = new Map<string, StorefrontAttribute[]>();
  if (ownerIds.length === 0) return out;
  const allowed = await allowedAttributes(kind, typeId);
  const visible = [...allowed.values()]
    .filter(
      (entry) =>
        entry.attribute.visible_in_storefront &&
        entry.attribute.attribute_type === (kind === 'page' ? 'page_type' : 'product_type'),
    )
    .filter((entry) => !options.onlySelection || entry.selection)
    .sort((a, b) => a.sort - b.sort);
  if (visible.length === 0) return out;
  const held = await heldRows(
    kind,
    ownerIds,
    visible.map((entry) => entry.attribute.id),
  );
  const rows = [...held.values()].flat();
  const attributes = new Map(visible.map((entry) => [entry.attribute.id, entry.attribute]));
  const projector = await prepare(deps, options, attributes, rows);
  const texts = await attributeTexts(
    visible.map((entry) => entry.attribute.id),
    options.locale,
  );
  const groupIds = await groupAssignments(kind, typeId);
  // The override of the assignment, else the default group of the attribute: load both.
  const groups = await groupsOf(
    [
      ...new Set(
        [
          ...groupIds.values(),
          ...visible.map((entry) => entry.attribute.attribute_group_id),
        ].flatMap((id) => (id ? [id] : [])),
      ),
    ],
    options.locale,
  );
  for (const [ownerId, ownRows] of held) {
    const list: StorefrontAttribute[] = [];
    for (const entry of visible) {
      const attribute = entry.attribute;
      const own = ownRows.filter((row) => row.attributeId === attribute.id);
      const values = own.flatMap((row) => {
        const element = elementOf(projector, attribute, row.value);
        return element ? [element] : [];
      });
      if (values.length === 0) continue;
      const groupId = groupIds.get(attribute.id) ?? attribute.attribute_group_id;
      const group = groupId ? groups.get(groupId) : undefined;
      const text = texts.get(attribute.id);
      list.push({
        attribute: {
          slug: attribute.slug,
          name: text?.name ?? attribute.name,
          inputType: attribute.input_type,
          group: group?.name ?? null,
          groupInfo: group ?? null,
          unit: attribute.unit,
          helpText: text?.helpText ?? attribute.help_text,
          ...(kind === 'variant'
            ? { isVariantSelection: entry.selection, selectionDisplay: null }
            : {}),
          required: entry.override ?? attribute.value_required,
          keySpec: entry.keySpec,
          badge: attribute.badge_in_storefront,
        },
        values: isMultiValued(attribute.input_type) ? values : values.slice(0, 1),
        displayValue: displayOf(attribute, values),
      });
    }
    if (list.length > 0) out.set(ownerId, list);
  }
  return out;
}

/** The group each attribute sits in on the type (the assignment overrides the attribute's default). */
export async function groupAssignments(
  kind: AttributeOwner['kind'],
  typeId: string,
): Promise<Map<string, string | null>> {
  const [table, type] =
    kind === 'page'
      ? ['page_type_attribute', 'page_type_id']
      : [
          kind === 'product' ? 'product_type_attribute' : 'product_type_variant_attribute',
          'product_type_id',
        ];
  const found = await db.execute<{ attribute_id: string; attribute_group_id: string | null }>(
    sql`select attribute_id, attribute_group_id from ${sql.raw(table)} where ${sql.raw(type)} = ${typeId}`,
  );
  return new Map(found.rows.map((row) => [row.attribute_id, row.attribute_group_id]));
}

/** The selection axes of the type and the values the given variants hold for them (§9.3). */
export async function storefrontSelectionOf(
  deps: AttributeDependencies,
  typeId: string,
  variantIds: readonly string[],
  options: StorefrontOptions = OPTIONS,
): Promise<StorefrontSelection> {
  const axes = await selectionAxesOf(typeId);
  const byVariant = new Map<string, Record<string, string>>();
  if (axes.length === 0 || variantIds.length === 0) return { axes: [], byVariant };
  const held = await heldRows(
    'variant',
    variantIds,
    axes.map((axis) => axis.attribute.id),
  );
  const rows = [...held.values()].flat();
  const attributes = new Map(axes.map((axis) => [axis.attribute.id, axis.attribute]));
  const projector = await prepare(deps, options, attributes, rows);
  const texts = await attributeTexts(
    axes.map((axis) => axis.attribute.id),
    options.locale,
  );
  const out: StorefrontAxis[] = [];
  for (const axis of axes) {
    const attribute = axis.attribute;
    if (!attribute.visible_in_storefront) continue;
    const seen = new Map<string, ValueRow>();
    for (const variantId of variantIds) {
      const row = (held.get(variantId) ?? []).find((entry) => entry.attributeId === attribute.id);
      if (!row) continue;
      const slug =
        attribute.input_type === 'numeric' ? numericSlug(attribute, row.value) : row.value.slug;
      if (slug === null) continue;
      seen.set(slug, row.value);
      byVariant.set(variantId, { ...(byVariant.get(variantId) ?? {}), [attribute.slug]: slug });
    }
    const items: Translated<{ slug: string; name: string; swatchHex: string | null }>[] = [
      ...seen.entries(),
    ].map(([slug, value]) => ({
      slug,
      name:
        attribute.input_type === 'numeric'
          ? numericElement(attribute, value, projector.options).display
          : (projector.names.get(value.id) ?? value.name),
      swatchHex: value.swatch_hex,
      sortOrder: value.sort_order,
      numeric: value.numeric_value_base === null ? null : Number(value.numeric_value_base),
    }));
    out.push({
      slug: attribute.slug,
      name: texts.get(attribute.id)?.name ?? attribute.name,
      inputType: attribute.input_type,
      display: displayOfSelection(axis.display, attribute.input_type),
      values: orderValues(items, attribute.value_sort, options.locale).map((item) => ({
        slug: item.slug,
        name: item.name,
        swatchHex: item.swatchHex,
      })),
    });
  }
  return { axes: out, byVariant };
}

/** `auto` follows the input type: swatches show as swatches, dropdowns as dropdowns, the rest as buttons. */
function displayOfSelection(display: string, inputType: schema.InputType): string {
  if (display !== 'auto') return display;
  if (inputType === 'swatch') return 'swatch';
  return inputType === 'dropdown' ? 'dropdown' : 'buttons';
}
