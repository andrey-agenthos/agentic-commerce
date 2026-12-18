import {
  ApiError,
  assertExpectedVersion,
  attributeError,
  decodePublicId,
  encodePublicId,
  MAX_KEY_SPECS,
  resolveList,
  type ImpactReport,
  type ListSpec,
  type ProductType,
  type productTypeAssignAttributes,
  type productTypeBulkDelete,
  type productTypeCreate,
  type productTypeDelete,
  type productTypeDuplicate,
  type productTypeGet,
  type productTypeList,
  type productTypeMoveAttributeLevel,
  type productTypeReorderAttributes,
  type productTypeUnassignAttributes,
  type productTypeUpdate,
  type productTypeUpdateAttributeAssignment,
} from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { DatabaseAttributeAssignments } from './assignments.js';
import type { AttributeDependencies, GroupInfo, TaxClassInfo } from './ports.js';
import { groupFits, freeSlug, MAX_SLUG_LENGTH, slugBase, SLUG_FORMAT } from './rules.js';
import { predicateToSql, type FilterColumns } from './sql-filter.js';
import {
  diffFields,
  emit,
  environmentOf,
  findAttribute,
  invalid,
  notFound,
  omit,
  writeAudit,
} from './support.js';
import { checkSkuTemplate, checkVariantNameTemplate, removeNameToken } from './templates.js';

// F06 §5.7–5.9, §6.3–6.4, §8.8, §9.2.4 product types (slice F06.5): settings, the attributes a
// type assigns at product and variant level, and the variant options among them. What products
// and variants hold (F07, assigned by F06.6) is reached through `ProductTypeOwners`.

type TypeRow = schema.ProductTypeRow;
type AttributeRow = schema.AttributeRow;
type Level = 'product' | 'variant';
type Warning = { code: string; details?: Record<string, unknown> };
type Outcome = {
  warnings: Warning[];
  assignments: number;
  ownedDeleted: number;
  /** Raw uuids of the attributes the change touches, for the references of the report. */
  attributeIds?: readonly string[];
  /** Active products that miss a required attribute once the change is made (§8.8.1). */
  becomingIncomplete?: number;
  /** `async`: the change was queued as a bulk operation and nothing was written (§7.2). */
  async?: { bulkOperationId?: string };
};

type CreateInput = Parameters<OperationHandler<typeof productTypeCreate>>[0];
type UpdateInput = Parameters<OperationHandler<typeof productTypeUpdate>>[0];
type AssignInput = Parameters<OperationHandler<typeof productTypeAssignAttributes>>[0];
type AssignItem = AssignInput['items'][number];
type MoveInput = Parameters<OperationHandler<typeof productTypeMoveAttributeLevel>>[0];

const MAX_PRODUCT_LEVEL = 200;
const MAX_VARIANT_LEVEL = 50;
const MAX_SELECTIONS = 5;
/** Input types that can be a variant option (BR-F06-21). */
const SELECTION_INPUT_TYPES: readonly schema.InputType[] = [
  'dropdown',
  'swatch',
  'boolean',
  'numeric',
];

const LIST_SPEC: ListSpec = {
  filters: {
    slug: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    name: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    kind: ['eq', 'neq', 'in', 'nin'],
    has_variants: ['eq'],
    is_shipping_required: ['eq'],
    tax_class_id: ['eq', 'neq', 'in', 'nin', 'is_null'],
    product_count: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'nin'],
  },
  sortable: ['name', 'product_count', 'created_at', 'updated_at'],
  defaultSort: [{ field: 'name' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  name: sql`lower(name)`,
  product_count: sql`product_count`,
  created_at: sql`created_at`,
  updated_at: sql`updated_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'pty' },
  external_reference: { expr: sql`external_reference`, type: 'text' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  slug: { expr: sql`slug`, type: 'text' },
  name: { expr: sql`name`, type: 'text' },
  kind: { expr: sql`kind`, type: 'text' },
  has_variants: { expr: sql`has_variants`, type: 'boolean' },
  is_shipping_required: { expr: sql`is_shipping_required`, type: 'boolean' },
  tax_class_id: { expr: sql`tax_class_id`, type: 'uuid', prefix: 'txc' },
  product_count: { expr: sql`product_count`, type: 'number' },
};

/** Fields of a type row whose change is reported in `product_type.updated`. */
const CHANGE_FIELDS = [
  'name',
  'slug',
  'description',
  'kind',
  'has_variants',
  'is_shipping_required',
  'tax_class_id',
  'default_weight_grams',
  'default_length_mm',
  'default_width_mm',
  'default_height_mm',
  'track_inventory_default',
  'variant_name_template',
  'sku_template',
  'external_reference',
  'metadata',
] as const;

const TABLE = { product: 'product_type_attribute', variant: 'product_type_variant_attribute' };
const uuidList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

/** Thrown inside a savepoint to undo a dry run and carry its report out. */
class DryRunRollback extends Error {
  constructor(readonly report: ImpactReport) {
    super('dry run');
  }
}

/** An assignment row of either level, with what presentation and the rules need of its attribute. */
type Assignment = {
  level: Level;
  type_id: string;
  attribute_id: string;
  sort_order: number;
  group_id: string | null;
  value_required_override: boolean | null;
  is_key_spec: boolean;
  is_variant_selection: boolean;
  selection_display: schema.SelectionDisplay;
  slug: string;
  name: string;
  input_type: schema.InputType;
  value_required: boolean;
  default_group_id: string | null;
};

type Prepared = {
  attribute: AttributeRow;
  reference: string;
  group_id: string | null;
  value_required_override: boolean | null;
  is_variant_selection: boolean;
  selection_display: schema.SelectionDisplay;
  position: number | undefined;
};

export function productTypeHandlers(deps: AttributeDependencies) {
  // -------------------------------------------------------------------------------------------
  // lookup and presentation

  /** `pty_…`, `slug:<slug>` or `ext:<external_reference>`. */
  async function findType(
    environmentId: string,
    ref: string,
    options: { lock?: boolean; field?: string } = {},
  ): Promise<TypeRow> {
    let where: ReturnType<typeof sql> | undefined;
    if (ref.startsWith('slug:')) where = sql`${schema.productType.slug} = ${ref.slice(5)}`;
    else if (ref.startsWith('ext:')) {
      where = sql`${schema.productType.external_reference} = ${ref.slice(4)}`;
    } else {
      const id = decodePublicId('pty', ref);
      if (id) where = sql`${schema.productType.id} = ${id}`;
    }
    if (!where) throw notFound(options.field);
    const query = db
      .select()
      .from(schema.productType)
      .where(and(eq(schema.productType.environment_id, environmentId), where))
      .limit(1);
    const row = (await (options.lock ? query.for('update') : query))[0];
    if (!row) throw notFound(options.field);
    return row;
  }

  async function loadAssignments(typeIds: readonly string[]): Promise<Map<string, Assignment[]>> {
    const byType = new Map<string, Assignment[]>();
    if (typeIds.length === 0) return byType;
    const ids = [...typeIds];
    const attr = schema.attribute;
    const product = await db
      .select({
        type_id: schema.productTypeAttribute.product_type_id,
        attribute_id: schema.productTypeAttribute.attribute_id,
        sort_order: schema.productTypeAttribute.sort_order,
        group_id: schema.productTypeAttribute.attribute_group_id,
        value_required_override: schema.productTypeAttribute.value_required_override,
        is_key_spec: schema.productTypeAttribute.is_key_spec,
        slug: attr.slug,
        name: attr.name,
        input_type: attr.input_type,
        value_required: attr.value_required,
        default_group_id: attr.attribute_group_id,
      })
      .from(schema.productTypeAttribute)
      .innerJoin(attr, eq(attr.id, schema.productTypeAttribute.attribute_id))
      .where(inArray(schema.productTypeAttribute.product_type_id, ids));
    const variant = await db
      .select({
        type_id: schema.productTypeVariantAttribute.product_type_id,
        attribute_id: schema.productTypeVariantAttribute.attribute_id,
        sort_order: schema.productTypeVariantAttribute.sort_order,
        group_id: schema.productTypeVariantAttribute.attribute_group_id,
        value_required_override: schema.productTypeVariantAttribute.value_required_override,
        is_key_spec: schema.productTypeVariantAttribute.is_key_spec,
        is_variant_selection: schema.productTypeVariantAttribute.is_variant_selection,
        selection_display: schema.productTypeVariantAttribute.selection_display,
        slug: attr.slug,
        name: attr.name,
        input_type: attr.input_type,
        value_required: attr.value_required,
        default_group_id: attr.attribute_group_id,
      })
      .from(schema.productTypeVariantAttribute)
      .innerJoin(attr, eq(attr.id, schema.productTypeVariantAttribute.attribute_id))
      .where(inArray(schema.productTypeVariantAttribute.product_type_id, ids));
    const push = (row: Assignment) => {
      const list = byType.get(row.type_id) ?? [];
      list.push(row);
      byType.set(row.type_id, list);
    };
    for (const row of product) {
      push({ ...row, level: 'product', is_variant_selection: false, selection_display: 'auto' });
    }
    for (const row of variant) push({ ...row, level: 'variant' });
    for (const list of byType.values()) {
      list.sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
    }
    return byType;
  }

  const assignmentsOf = (all: readonly Assignment[], level: Level) =>
    all.filter((row) => row.level === level);

  async function presentMany(
    rows: readonly TypeRow[],
    warnings: readonly Warning[] = [],
  ): Promise<ProductType[]> {
    const ids = rows.map((row) => row.id);
    const [assignments, counts] = await Promise.all([
      loadAssignments(ids),
      deps.owners.productCounts(ids),
    ]);
    const groupIds = new Set<string>();
    for (const list of assignments.values()) {
      for (const row of list) {
        const group = row.group_id ?? row.default_group_id;
        if (group) groupIds.add(group);
      }
    }
    const groups: ReadonlyMap<string, GroupInfo> =
      groupIds.size === 0 ? new Map() : await deps.groups.lookup([...groupIds]);
    const taxIds = [
      ...new Set(rows.flatMap((row) => (row.tax_class_id ? [row.tax_class_id] : []))),
    ];
    const taxClasses: ReadonlyMap<string, TaxClassInfo> =
      taxIds.length === 0 ? new Map() : await deps.taxClasses.lookup(taxIds);

    const shape = (row: Assignment) => {
      const groupId = row.group_id ?? row.default_group_id;
      const group = groupId ? groups.get(groupId) : undefined;
      return {
        attribute: {
          id: encodePublicId('atr', row.attribute_id),
          slug: row.slug,
          name: row.name,
          input_type: row.input_type,
        },
        sort_order: row.sort_order,
        group: group
          ? { id: encodePublicId('atg', group.id), slug: group.slug, name: group.name }
          : null,
        value_required_override: row.value_required_override,
        is_key_spec: row.is_key_spec,
        effective_required: row.is_variant_selection
          ? true
          : (row.value_required_override ?? row.value_required),
      };
    };
    return rows.map((row) => {
      const all = assignments.get(row.id) ?? [];
      const tax = row.tax_class_id ? taxClasses.get(row.tax_class_id) : undefined;
      return {
        id: encodePublicId('pty', row.id),
        name: row.name,
        slug: row.slug,
        description: row.description,
        kind: row.kind,
        has_variants: row.has_variants,
        is_shipping_required: row.is_shipping_required,
        tax_class: row.tax_class_id
          ? { id: encodePublicId('txc', row.tax_class_id), name: tax?.name ?? null }
          : null,
        default_weight_grams: row.default_weight_grams,
        default_length_mm: row.default_length_mm,
        default_width_mm: row.default_width_mm,
        default_height_mm: row.default_height_mm,
        track_inventory_default: row.track_inventory_default,
        variant_name_template: row.variant_name_template,
        sku_template: row.sku_template,
        product_attributes: assignmentsOf(all, 'product').map(shape),
        variant_attributes: assignmentsOf(all, 'variant').map((assignment) => ({
          ...shape(assignment),
          is_variant_selection: assignment.is_variant_selection,
          selection_display: assignment.selection_display,
        })),
        variant_selection_count: row.variant_selection_count,
        product_count: counts.get(row.id) ?? row.product_count,
        external_reference: row.external_reference,
        warnings: [...warnings],
        metadata: row.metadata,
        private_metadata: row.private_metadata,
        version: row.version,
        created_at: new Date(row.created_at).toISOString(),
        updated_at: new Date(row.updated_at).toISOString(),
      };
    });
  }

  async function presentOne(row: TypeRow, warnings: readonly Warning[] = []) {
    return (await presentMany([row], warnings))[0] as ProductType;
  }

  /** The event snapshot: the admin output without `private_metadata` and the call's warnings. */
  async function snapshotOf(row: TypeRow) {
    return omit(await presentOne(row), 'private_metadata', 'warnings');
  }

  const actorColumns = (context: OperationContext) => ({
    updated_by_type: context.principal.actor.type,
    updated_by_id: context.principal.actor.id,
  });

  // -------------------------------------------------------------------------------------------
  // field rules

  const normalizeName = (name: string) => name.normalize('NFC').trim().replaceAll(/\s+/g, ' ');

  async function nameTaken(environmentId: string, name: string, ignoreId?: string) {
    const rows = await db.execute(sql`select 1 from product_type
      where environment_id = ${environmentId} and lower(name) = lower(${name})
        ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }

  async function slugTaken(environmentId: string, slug: string, ignoreId?: string) {
    const rows = await db.execute(sql`select 1 from product_type
      where environment_id = ${environmentId} and slug = ${slug}
        ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }

  async function assertExternalFree(environmentId: string, value: string, ignoreId?: string) {
    const rows = await db.execute(sql`select 1 from product_type
      where environment_id = ${environmentId} and external_reference = ${value}
        ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    if (rows.rows.length > 0) throw new ApiError({ code: 'UNIQUE', field: 'external_reference' });
  }

  async function freeTypeSlug(environmentId: string, name: string, explicit: string | undefined) {
    if (explicit !== undefined) {
      if (!SLUG_FORMAT.test(explicit) || explicit.length > MAX_SLUG_LENGTH) {
        throw invalid('slug', 'invalid_slug');
      }
      if (await slugTaken(environmentId, explicit)) {
        throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      }
      return explicit;
    }
    return freeSlug(slugBase(name, 'product-type'), (candidate) =>
      slugTaken(environmentId, candidate),
    );
  }

  async function resolveTaxClass(taxClassId: string | null | undefined) {
    if (taxClassId === undefined || taxClassId === null) return taxClassId;
    const id = decodePublicId('txc', taxClassId);
    if (!id) throw invalid('tax_class_id', 'invalid_id');
    if (!(await deps.taxClasses.lookup([id])).has(id)) throw notFound('tax_class_id');
    return id;
  }

  const numeric = (value: number | null | undefined) =>
    value === undefined || value === null ? value : String(value);

  /** BR-F06-26: what the kind forces on shipping and inventory tracking. */
  function kindRules(
    kind: schema.ProductTypeKind,
    given: { shipping: boolean | undefined; track: boolean | null | undefined },
    fallback: { shipping: boolean; track: boolean | null },
  ): { shipping: boolean; track: boolean | null } {
    const noShipping = kind === 'digital' || kind === 'service';
    if (noShipping && given.shipping === true) {
      throw invalid('is_shipping_required', 'shipping_not_allowed_for_kind', { kind });
    }
    if (kind === 'service' && given.track === true) {
      throw invalid('track_inventory_default', 'tracking_not_allowed_for_kind', { kind });
    }
    return {
      shipping: noShipping ? false : (given.shipping ?? fallback.shipping),
      track: kind === 'service' ? false : given.track === undefined ? fallback.track : given.track,
    };
  }

  async function selectionSlugsOf(typeId: string): Promise<Set<string>> {
    const rows = await db
      .select({ slug: schema.attribute.slug })
      .from(schema.productTypeVariantAttribute)
      .innerJoin(
        schema.attribute,
        eq(schema.attribute.id, schema.productTypeVariantAttribute.attribute_id),
      )
      .where(
        and(
          eq(schema.productTypeVariantAttribute.product_type_id, typeId),
          eq(schema.productTypeVariantAttribute.is_variant_selection, true),
        ),
      );
    return new Set(rows.map((row) => row.slug));
  }

  /** §8.13 and §8.14: a template may only name the selection attributes of the type. */
  async function checkTemplates(
    typeId: string,
    templates: {
      variant_name_template?: string | null | undefined;
      sku_template?: string | null | undefined;
    },
  ) {
    const given = Object.entries(templates).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    );
    if (given.length === 0) return;
    const slugs = await selectionSlugsOf(typeId);
    for (const [field, template] of given) {
      const problem =
        field === 'variant_name_template'
          ? checkVariantNameTemplate(template, slugs)
          : checkSkuTemplate(template, slugs);
      if (problem) {
        throw invalid(field, 'invalid_template', {
          problem: problem.reason,
          ...(problem.token === undefined ? {} : { token: problem.token }),
        });
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // assignment storage

  /** Writes `sort_order` 0..n-1 in the given order. */
  async function renumber(typeId: string, level: Level, order: readonly string[]) {
    if (order.length === 0) return;
    await db.execute(sql`update ${sql.raw(TABLE[level])} t set sort_order = o.ord - 1
      from jsonb_array_elements_text(${JSON.stringify(order)}::jsonb) with ordinality as o(id, ord)
      where t.product_type_id = ${typeId} and t.attribute_id = o.id::uuid and t.sort_order <> o.ord - 1`);
  }

  /** The caches that follow the assignments: the option count of the type and `assigned_type_count`. */
  async function recount(typeId: string, attributeIds: readonly string[]) {
    await db.execute(sql`update product_type set
        variant_selection_count = (select count(*) from product_type_variant_attribute
          where product_type_id = ${typeId} and is_variant_selection)
      where id = ${typeId}`);
    if (attributeIds.length === 0) return;
    await db.execute(sql`update attribute a set assigned_type_count =
        (select count(*) from product_type_attribute x where x.attribute_id = a.id)
        + (select count(*) from product_type_variant_attribute y where y.attribute_id = a.id)
      where a.id in (${uuidList(attributeIds)})`);
  }

  function limitError(level: Level, max: number) {
    return new ApiError({ code: 'PLAN_LIMIT_EXCEEDED', details: { level, max } });
  }

  const defaultFor = (
    defaults: Record<string, unknown> | undefined,
    attribute: AttributeRow,
    reference: string,
  ): { value: unknown } | undefined => {
    if (!defaults) return undefined;
    for (const key of [
      reference,
      attribute.slug,
      `slug:${attribute.slug}`,
      encodePublicId('atr', attribute.id),
    ]) {
      if (Object.hasOwn(defaults, key)) return { value: defaults[key] };
    }
    return undefined;
  };

  /** Turning an attribute into an option: input type, `has_variants` and the limit (BR-F06-21). */
  function assertSelectable(
    type: TypeRow,
    attribute: Pick<AttributeRow, 'input_type' | 'slug'>,
    selectionsAfter: number,
    field: string,
  ) {
    if (!SELECTION_INPUT_TYPES.includes(attribute.input_type)) {
      throw attributeError('SELECTION_NOT_SUPPORTED_FOR_INPUT_TYPE', field, {
        input_type: attribute.input_type,
      });
    }
    if (!type.has_variants) throw attributeError('SELECTION_REQUIRES_VARIANTS', field);
    if (selectionsAfter > MAX_SELECTIONS) {
      throw attributeError('SELECTION_LIMIT_EXCEEDED', field, { max: MAX_SELECTIONS });
    }
  }

  function assertDisplay(
    attribute: Pick<AttributeRow, 'input_type'>,
    display: schema.SelectionDisplay,
    isSelection: boolean,
    field: string,
  ) {
    if (display === 'auto') return;
    if (!isSelection) throw invalid(field, 'selection_display_requires_option');
    if (display === 'swatch' && attribute.input_type !== 'swatch') {
      throw invalid(field, 'swatch_display_needs_swatch_attribute');
    }
  }

  async function resolveGroup(groupId: string | null | undefined, field: string) {
    if (groupId === undefined || groupId === null) return groupId;
    const id = decodePublicId('atg', groupId);
    if (!id) throw invalid(field, 'invalid_id');
    const group = (await deps.groups.lookup([id])).get(id);
    if (!group) throw notFound(field);
    if (!groupFits(group.appliesTo, 'product_type')) {
      throw invalid(field, 'group_not_applicable', { applies_to: group.appliesTo });
    }
    return id;
  }

  async function prepare(
    environmentId: string,
    item: AssignItem,
    level: Level,
    index: number,
    fieldPrefix: string,
  ): Promise<Prepared> {
    const field = `${fieldPrefix}[${String(index)}]`;
    const attribute = await findAttribute(environmentId, item.attribute, {
      field: `${field}.attribute`,
    });
    if (attribute.attribute_type !== 'product_type') {
      throw attributeError('ATTRIBUTE_TYPE_MISMATCH', `${field}.attribute`, {
        attribute_type: attribute.attribute_type,
      });
    }
    const isSelection = item.is_variant_selection === true;
    if (isSelection && level !== 'variant') {
      throw invalid(`${field}.is_variant_selection`, 'selection_requires_variant_level');
    }
    if (level === 'product' && item.selection_display !== undefined) {
      throw invalid(`${field}.selection_display`, 'selection_requires_variant_level');
    }
    const display = item.selection_display ?? 'auto';
    assertDisplay(attribute, display, isSelection, `${field}.selection_display`);
    return {
      attribute,
      reference: item.attribute,
      group_id: (await resolveGroup(item.group_id, `${field}.group_id`)) ?? null,
      value_required_override: item.value_required_override ?? null,
      is_variant_selection: isSelection,
      selection_display: display,
      position: item.position,
    };
  }

  /** The two levels of a type as attribute id → level (BR-F06-19). */
  async function assignedLevels(typeId: string): Promise<Map<string, Level>> {
    const levels = new Map<string, Level>();
    const [product, variant] = await Promise.all([
      db
        .select({ id: schema.productTypeAttribute.attribute_id })
        .from(schema.productTypeAttribute)
        .where(eq(schema.productTypeAttribute.product_type_id, typeId)),
      db
        .select({ id: schema.productTypeVariantAttribute.attribute_id })
        .from(schema.productTypeVariantAttribute)
        .where(eq(schema.productTypeVariantAttribute.product_type_id, typeId)),
    ]);
    for (const row of product) levels.set(row.id, 'product');
    for (const row of variant) levels.set(row.id, 'variant');
    return levels;
  }

  const isLevelConflict = (error: unknown): boolean => {
    const e = error as { code?: string; cause?: { code?: string } } | null;
    return e?.code === '23505' || e?.cause?.code === '23505';
  };

  /**
   * Adds attributes at one level (§8.8.1): the rules first, then the rows, the dense order, the
   * caches, and the defaults of new options for the variants that exist (BR-F06-23).
   */
  async function assign(
    context: OperationContext,
    type: TypeRow,
    level: Level,
    items: readonly AssignItem[],
    options: {
      defaults?: Record<string, unknown> | undefined;
      fieldPrefix?: string;
      applyDefaults?: boolean | undefined;
    },
  ): Promise<{ added: Prepared[]; outcome: Outcome }> {
    const environment = environmentOf(context);
    const fieldPrefix = options.fieldPrefix ?? 'items';
    const prepared: Prepared[] = [];
    for (const [index, item] of items.entries()) {
      prepared.push(await prepare(environment.id, item, level, index, fieldPrefix));
    }
    await deps.schemaChange.assertUnlocked(context, [
      { kind: 'product_type', id: type.id },
      ...prepared.map((entry) => ({ kind: 'attribute' as const, id: entry.attribute.id })),
    ]);
    const levels = await assignedLevels(type.id);
    const seen = new Set<string>();
    for (const [index, entry] of prepared.entries()) {
      const where = levels.get(entry.attribute.id);
      if (where !== undefined || seen.has(entry.attribute.id)) {
        throw attributeError(
          'ATTRIBUTE_ALREADY_ASSIGNED',
          `${fieldPrefix}[${String(index)}].attribute`,
          {
            level: where ?? level,
            attribute: encodePublicId('atr', entry.attribute.id),
          },
        );
      }
      seen.add(entry.attribute.id);
    }

    const existing = [...levels.values()].filter((value) => value === level).length;
    const max = level === 'product' ? MAX_PRODUCT_LEVEL : MAX_VARIANT_LEVEL;
    if (existing + prepared.length > max) throw limitError(level, max);

    const existingSelections = type.variant_selection_count;
    let selections = existingSelections;
    for (const [index, entry] of prepared.entries()) {
      if (!entry.is_variant_selection) continue;
      selections += 1;
      assertSelectable(
        type,
        entry.attribute,
        selections,
        `${fieldPrefix}[${String(index)}].is_variant_selection`,
      );
    }
    const newSelections = prepared.filter((entry) => entry.is_variant_selection);
    const variantCount = newSelections.length > 0 ? await deps.owners.variantCount(type.id) : 0;
    const defaults = new Map<string, unknown>();
    if (variantCount > 0) {
      for (const entry of newSelections) {
        const given = defaultFor(options.defaults, entry.attribute, entry.reference);
        if (!given) {
          throw attributeError('SELECTION_REQUIRES_DEFAULT', 'default_value_for_existing', {
            attribute: encodePublicId('atr', entry.attribute.id),
            variants: variantCount,
          });
        }
        defaults.set(entry.attribute.id, given.value);
      }
    }

    const current = (await loadAssignments([type.id])).get(type.id) ?? [];
    const order = assignmentsOf(current, level).map((row) => row.attribute_id);
    for (const entry of prepared) {
      const at =
        entry.position === undefined ? order.length : Math.min(entry.position, order.length);
      order.splice(at, 0, entry.attribute.id);
    }
    try {
      for (const entry of prepared) {
        const common = {
          environment_id: environment.id,
          product_type_id: type.id,
          attribute_id: entry.attribute.id,
          sort_order: order.indexOf(entry.attribute.id),
          attribute_group_id: entry.group_id,
          value_required_override: entry.value_required_override,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
        };
        if (level === 'product') {
          await db.insert(schema.productTypeAttribute).values(common);
        } else {
          await db.insert(schema.productTypeVariantAttribute).values({
            ...common,
            is_variant_selection: entry.is_variant_selection,
            selection_display: entry.selection_display,
          });
        }
      }
    } catch (error) {
      if (isLevelConflict(error)) throw attributeError('ATTRIBUTE_ALREADY_ASSIGNED', fieldPrefix);
      throw error;
    }
    await renumber(type.id, level, order);
    await recount(
      type.id,
      prepared.map((entry) => entry.attribute.id),
    );
    for (const entry of newSelections) {
      if (variantCount > 0) {
        await deps.owners.applySelectionDefault(
          type.id,
          entry.attribute.id,
          defaults.get(entry.attribute.id),
        );
      }
    }
    if (newSelections.length > 0) await deps.owners.recomputeSignatures(type.id);

    // §8.8.1: defaults of the other attributes reach the owners that hold nothing yet.
    let backfilled = 0;
    if (options.applyDefaults === true) {
      const assignments = new DatabaseAttributeAssignments(deps);
      for (const entry of prepared) {
        const fallback = entry.attribute.default_value;
        if (entry.is_variant_selection || fallback === null) continue;
        const owners = await db.execute<{ id: string }>(
          level === 'product'
            ? sql`select p.id from product p where p.product_type_id = ${type.id}::uuid and p.deleted_at is null
                and not exists (select 1 from product_attribute_value x where x.product_id = p.id
                  and x.attribute_id = ${entry.attribute.id}::uuid)`
            : sql`select v.id from product_variant v join product p on p.id = v.product_id
                where p.product_type_id = ${type.id}::uuid and v.deleted_at is null
                and not exists (select 1 from variant_attribute_value x where x.variant_id = v.id
                  and x.attribute_id = ${entry.attribute.id}::uuid)`,
        );
        for (const owner of owners.rows) {
          await assignments.set(
            { kind: level, id: owner.id },
            [{ ...fallback, attribute: encodePublicId('atr', entry.attribute.id) }],
            context,
          );
        }
        backfilled += owners.rows.length;
      }
    }
    // Active products miss a required attribute that has no default to fall back on.
    let becomingIncomplete = 0;
    const needsValue = prepared.filter(
      (entry) =>
        (entry.value_required_override ?? entry.attribute.value_required) &&
        entry.attribute.default_value === null,
    );
    if (needsValue.length > 0) {
      const active = await db.execute<{ n: number }>(
        sql`select count(*)::int as n from product
          where product_type_id = ${type.id}::uuid and status = 'active' and deleted_at is null`,
      );
      becomingIncomplete = active.rows[0]?.n ?? 0;
    }
    return {
      added: prepared,
      outcome: {
        warnings: [],
        assignments: backfilled,
        ownedDeleted: 0,
        attributeIds: prepared.map((entry) => entry.attribute.id),
        becomingIncomplete,
      },
    };
  }

  async function emitChanged(
    context: OperationContext,
    type: TypeRow,
    change: {
      added?: readonly { attribute_id: string; level: Level; is_variant_selection: boolean }[];
      removed?: readonly { attribute_id: string; level: Level }[];
      updated?: readonly { attribute_id: string; changes: Record<string, [unknown, unknown]> }[];
      reordered?: { product: boolean; variant: boolean };
    },
  ) {
    const selection = await selectionAxes(type.id);
    const products = (await deps.owners.productCounts([type.id])).get(type.id) ?? 0;
    const variants = await deps.owners.variantCount(type.id);
    await emit(context, 'product_type.attributes_changed', type.id, {
      product_type: { id: encodePublicId('pty', type.id), slug: type.slug },
      added: (change.added ?? []).map((entry) => ({
        ...entry,
        attribute_id: encodePublicId('atr', entry.attribute_id),
      })),
      removed: (change.removed ?? []).map((entry) => ({
        ...entry,
        attribute_id: encodePublicId('atr', entry.attribute_id),
      })),
      updated: (change.updated ?? []).map((entry) => ({
        ...entry,
        attribute_id: encodePublicId('atr', entry.attribute_id),
      })),
      reordered: change.reordered ?? { product: false, variant: false },
      selection_axes: selection.map((id) => encodePublicId('atr', id)),
      affected: { products, variants },
    });
  }

  /** The option attributes of a type in axis order. */
  async function selectionAxes(typeId: string): Promise<string[]> {
    const rows = await db
      .select({ id: schema.productTypeVariantAttribute.attribute_id })
      .from(schema.productTypeVariantAttribute)
      .where(
        and(
          eq(schema.productTypeVariantAttribute.product_type_id, typeId),
          eq(schema.productTypeVariantAttribute.is_variant_selection, true),
        ),
      )
      .orderBy(schema.productTypeVariantAttribute.sort_order);
    return rows.map((row) => row.id);
  }

  async function reload(typeId: string): Promise<TypeRow> {
    const [row] = await db
      .select()
      .from(schema.productType)
      .where(eq(schema.productType.id, typeId));
    if (!row) throw notFound();
    return row;
  }

  /** Bumps the type's version after a change to its attributes and returns the fresh row. */
  async function touch(context: OperationContext, typeId: string): Promise<TypeRow> {
    const [row] = await db
      .update(schema.productType)
      .set({ version: sql`${schema.productType.version} + 1`, ...actorColumns(context) })
      .where(eq(schema.productType.id, typeId))
      .returning();
    if (!row) throw notFound();
    return row;
  }

  /** BR-F06-28: drops the tokens of attributes that stopped being options from the name template. */
  async function rewriteNameTemplate(
    type: TypeRow,
    removedSlugs: readonly string[],
  ): Promise<Warning[]> {
    if (type.variant_name_template === null || removedSlugs.length === 0) return [];
    let template: string | null = type.variant_name_template;
    for (const slug of removedSlugs) {
      if (template !== null) template = removeNameToken(template, slug);
    }
    if (template === type.variant_name_template) return [];
    await db
      .update(schema.productType)
      .set({ variant_name_template: template })
      .where(eq(schema.productType.id, type.id));
    return [
      {
        code: 'variant_name_template_rewritten',
        details: { from: type.variant_name_template, to: template },
      },
    ];
  }

  // -------------------------------------------------------------------------------------------
  // dry runs (§8.8)

  async function reportFor(
    operation: string,
    type: TypeRow,
    outcome: Outcome,
    blocking: { code: string; details?: Record<string, unknown> }[],
  ): Promise<ImpactReport> {
    const [products, variants] = [
      (await deps.owners.productCounts([type.id])).get(type.id) ?? 0,
      await deps.owners.variantCount(type.id),
    ];
    const published = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from product
        where product_type_id = ${type.id}::uuid and status = 'active' and deleted_at is null`,
    );
    return {
      operation,
      blocked: blocking.length > 0,
      blocking_reasons: blocking,
      affected: {
        product_types: 1,
        products,
        variants,
        pages: 0,
        assignments: outcome.assignments,
        owned_values_deleted: outcome.ownedDeleted,
        published_products: published.rows[0]?.n ?? 0,
        products_becoming_incomplete: outcome.becomingIncomplete ?? 0,
      },
      references: await deps.schemaChange.references(
        type.environment_id,
        outcome.attributeIds ?? [],
      ),
      execution: outcome.async ? 'async' : 'sync',
      ...(outcome.async?.bulkOperationId
        ? { bulk_operation_id: outcome.async.bulkOperationId }
        : {}),
      warnings: outcome.warnings,
    };
  }

  /**
   * Runs the change for real, in a savepoint that is always rolled back, and reports what it did
   * or why it cannot be done. Nothing it writes survives, events and audit entries included.
   */
  async function dryRun(
    operation: string,
    type: TypeRow,
    run: () => Promise<Outcome>,
  ): Promise<ImpactReport> {
    try {
      await db.transaction(async () => {
        const outcome = await run();
        throw new DryRunRollback(await reportFor(operation, type, outcome, []));
      });
    } catch (error) {
      if (error instanceof DryRunRollback) return error.report;
      if (!(error instanceof ApiError)) throw error;
      const empty: Outcome = { warnings: [], assignments: 0, ownedDeleted: 0 };
      return reportFor(
        operation,
        type,
        empty,
        error.items.map((item) => ({
          code: item.code,
          ...(item.details ? { details: item.details } : {}),
        })),
      );
    }
    throw new ApiError({ code: 'INTERNAL' });
  }

  // -------------------------------------------------------------------------------------------
  // create / update / duplicate / delete

  async function createOne(input: CreateInput, context: OperationContext): Promise<TypeRow> {
    const environment = environmentOf(context);
    const name = normalizeName(input.name);
    if (name.length < 1 || name.length > 255) throw invalid('name', 'invalid_length');
    if (await nameTaken(environment.id, name))
      throw new ApiError({ code: 'UNIQUE', field: 'name' });
    const slug = await freeTypeSlug(environment.id, name, input.slug);
    if (input.external_reference)
      await assertExternalFree(environment.id, input.external_reference);
    const kind = input.kind ?? 'standard';
    const hasVariants = input.has_variants ?? true;
    const { shipping, track } = kindRules(
      kind,
      { shipping: input.is_shipping_required, track: input.track_inventory_default },
      // A gift card is an e-card unless the merchant says it is physical (§6.4).
      { shipping: kind !== 'gift_card', track: null },
    );
    const taxClassId = await resolveTaxClass(input.tax_class_id);
    if (!hasVariants && input.variant_attributes?.some((item) => item.is_variant_selection)) {
      throw attributeError('SELECTION_REQUIRES_VARIANTS', 'variant_attributes');
    }

    const [created] = await db
      .insert(schema.productType)
      .values({
        environment_id: environment.id,
        name,
        slug,
        description: input.description?.trim() || null,
        kind,
        has_variants: hasVariants,
        is_shipping_required: shipping,
        tax_class_id: taxClassId ?? null,
        default_weight_grams: numeric(input.default_weight_grams) ?? null,
        default_length_mm: numeric(input.default_length_mm) ?? null,
        default_width_mm: numeric(input.default_width_mm) ?? null,
        default_height_mm: numeric(input.default_height_mm) ?? null,
        track_inventory_default: track,
        external_reference: input.external_reference ?? null,
        ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
        ...(input.private_metadata === undefined
          ? {}
          : { private_metadata: input.private_metadata }),
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
        ...actorColumns(context),
      })
      .returning();
    if (!created) throw new ApiError({ code: 'INTERNAL' });

    const added: { attribute_id: string; level: Level; is_variant_selection: boolean }[] = [];
    for (const [level, items, prefix] of [
      ['product', input.product_attributes ?? [], 'product_attributes'],
      ['variant', input.variant_attributes ?? [], 'variant_attributes'],
    ] as const) {
      if (items.length === 0) continue;
      const result = await assign(context, await reload(created.id), level, items, {
        fieldPrefix: prefix,
      });
      for (const entry of result.added) {
        added.push({
          attribute_id: entry.attribute.id,
          level,
          is_variant_selection: entry.is_variant_selection,
        });
      }
    }
    await checkTemplates(created.id, {
      variant_name_template: input.variant_name_template,
      sku_template: input.sku_template,
    });
    await db
      .update(schema.productType)
      .set({
        variant_name_template: input.variant_name_template ?? null,
        sku_template: input.sku_template ?? null,
      })
      .where(eq(schema.productType.id, created.id));
    const row = await reload(created.id);
    await writeAudit(deps.audit, context, {
      operation: 'product_type.create',
      action: 'create',
      resource: { type: 'product_type', id: row.id, display: row.name },
      after: row,
    });
    await emit(context, 'product_type.created', row.id, await snapshotOf(row));
    return row;
  }

  async function updateOne(
    input: UpdateInput,
    context: OperationContext,
  ): Promise<{ row: TypeRow; warnings: Warning[] }> {
    const environment = environmentOf(context);
    const current = await findType(environment.id, input.id, { lock: true });
    assertExpectedVersion(current.version, input.expected_version);
    const changes: Partial<typeof schema.productType.$inferInsert> = {};
    const warnings: Warning[] = [];

    if (input.name !== undefined) {
      const name = normalizeName(input.name);
      if (name.length < 1 || name.length > 255) throw invalid('name', 'invalid_length');
      if (name.toLowerCase() !== current.name.toLowerCase() || name !== current.name) {
        if (await nameTaken(environment.id, name, current.id)) {
          throw new ApiError({ code: 'UNIQUE', field: 'name' });
        }
        changes.name = name;
      }
    }
    if (input.slug !== undefined && input.slug !== current.slug) {
      if (!SLUG_FORMAT.test(input.slug) || input.slug.length > MAX_SLUG_LENGTH) {
        throw invalid('slug', 'invalid_slug');
      }
      if (await slugTaken(environment.id, input.slug, current.id)) {
        throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      }
      changes.slug = input.slug;
    }
    if (input.description !== undefined) changes.description = input.description?.trim() || null;
    if (input.external_reference !== undefined) {
      if (
        input.external_reference !== null &&
        input.external_reference !== current.external_reference
      ) {
        await assertExternalFree(environment.id, input.external_reference, current.id);
      }
      changes.external_reference = input.external_reference;
    }
    if (input.tax_class_id !== undefined) {
      changes.tax_class_id = (await resolveTaxClass(input.tax_class_id)) ?? null;
    }
    if (input.default_weight_grams !== undefined) {
      changes.default_weight_grams = numeric(input.default_weight_grams) ?? null;
    }
    if (input.default_length_mm !== undefined) {
      changes.default_length_mm = numeric(input.default_length_mm) ?? null;
    }
    if (input.default_width_mm !== undefined) {
      changes.default_width_mm = numeric(input.default_width_mm) ?? null;
    }
    if (input.default_height_mm !== undefined) {
      changes.default_height_mm = numeric(input.default_height_mm) ?? null;
    }
    if (input.metadata !== undefined) changes.metadata = input.metadata;
    if (input.private_metadata !== undefined) changes.private_metadata = input.private_metadata;

    const kind = input.kind ?? current.kind;
    if (kind !== current.kind) {
      const products = (await deps.owners.productCounts([current.id])).get(current.id) ?? 0;
      if (products > 0) throw attributeError('KIND_LOCKED', 'kind', { product_count: products });
      changes.kind = kind;
    }
    const rules = kindRules(
      kind,
      { shipping: input.is_shipping_required, track: input.track_inventory_default },
      { shipping: current.is_shipping_required, track: current.track_inventory_default },
    );
    changes.is_shipping_required = rules.shipping;
    changes.track_inventory_default = rules.track;

    let clearedOptions: string[] = [];
    if (input.has_variants !== undefined && input.has_variants !== current.has_variants) {
      await deps.schemaChange.assertUnlocked(context, [{ kind: 'product_type', id: current.id }]);
      if (!input.has_variants) {
        const multi = await deps.owners.multiVariantProductCount(current.id);
        if (multi > 0)
          throw attributeError('HAS_VARIANTS_CHANGE_BLOCKED', 'has_variants', { count: multi });
        // BR-F06-25: the options stay as plain variant attributes, signatures go.
        clearedOptions = [...(await selectionSlugsOf(current.id))];
        await db.execute(sql`update product_type_variant_attribute
          set is_variant_selection = false, selection_display = 'auto'
          where product_type_id = ${current.id} and is_variant_selection`);
        changes.variant_selection_count = 0;
        await deps.owners.recomputeSignatures(current.id);
      }
      changes.has_variants = input.has_variants;
    }
    if (clearedOptions.length > 0) {
      warnings.push(...(await rewriteNameTemplate(current, clearedOptions)));
    }

    const templates = {
      ...(input.variant_name_template === undefined
        ? {}
        : { variant_name_template: input.variant_name_template }),
      ...(input.sku_template === undefined ? {} : { sku_template: input.sku_template }),
    };
    if (input.variant_name_template !== undefined) {
      changes.variant_name_template = input.variant_name_template;
    }
    if (input.sku_template !== undefined) changes.sku_template = input.sku_template;

    const [updated] = await db
      .update(schema.productType)
      .set({
        ...changes,
        version: sql`${schema.productType.version} + 1`,
        ...actorColumns(context),
      })
      .where(eq(schema.productType.id, current.id))
      .returning();
    if (!updated) throw notFound();
    await checkTemplates(updated.id, templates);
    await writeAudit(deps.audit, context, {
      operation: 'product_type.update',
      action: 'update',
      resource: { type: 'product_type', id: updated.id, display: updated.name },
      before: current,
      after: updated,
    });
    await emit(
      context,
      'product_type.updated',
      updated.id,
      await snapshotOf(updated),
      diffFields(current, updated, CHANGE_FIELDS),
    );
    if (clearedOptions.length > 0) {
      const slugs = new Set(clearedOptions);
      const rows = (await loadAssignments([updated.id])).get(updated.id) ?? [];
      await emitChanged(context, updated, {
        updated: rows
          .filter((row) => slugs.has(row.slug))
          .map((row) => ({
            attribute_id: row.attribute_id,
            changes: { is_variant_selection: [true, false] as [unknown, unknown] },
          })),
      });
    }
    return { row: updated, warnings };
  }

  async function deleteOne(ref: string, context: OperationContext): Promise<TypeRow> {
    const environment = environmentOf(context);
    const type = await findType(environment.id, ref, { lock: true });
    const products = (await deps.owners.productCounts([type.id])).get(type.id) ?? 0;
    if (products > 0) {
      throw new ApiError({ code: 'DEPENDENCY', details: { product_count: products } });
    }
    const assigned = [...(await assignedLevels(type.id)).keys()];
    await db.delete(schema.productType).where(eq(schema.productType.id, type.id));
    await recount(type.id, assigned);
    await writeAudit(deps.audit, context, {
      operation: 'product_type.delete',
      action: 'delete',
      resource: { type: 'product_type', id: type.id, display: type.name },
      before: type,
    });
    await emit(context, 'product_type.deleted', type.id, {
      id: encodePublicId('pty', type.id),
      slug: type.slug,
      name: type.name,
    });
    return type;
  }

  // -------------------------------------------------------------------------------------------
  // moving an attribute between levels (§8.8.4)

  /** A fingerprint of the content of a held value, to compare what variants hold (owned rows differ per owner). */
  const FINGERPRINT = sql`case when v.owner_product_id is null and v.owner_variant_id is null then v.id::text
    else md5(jsonb_build_object('p', v.plain_text, 'r', v.rich_text, 'n', v.numeric_value,
      'b', v.numeric_value_base, 'd', v.date_value, 't', v.date_time_value, 'f', v.file_asset_id,
      'u', v.url_value, 'e', v.email_value)::text) end`;

  async function moveLevel(
    context: OperationContext,
    type: TypeRow,
    input: MoveInput,
  ): Promise<Outcome> {
    const environment = environmentOf(context);
    const dry = input.dry_run === true;
    const attribute = await findAttribute(environment.id, input.attribute, { field: 'attribute' });
    const rows = (await loadAssignments([type.id])).get(type.id) ?? [];
    const current = rows.find((entry) => entry.attribute_id === attribute.id);
    if (!current) throw notFound('attribute');
    if (current.level === input.to) throw invalid('to', 'already_at_level');
    await deps.schemaChange.assertUnlocked(context, [
      { kind: 'product_type', id: type.id },
      { kind: 'attribute', id: attribute.id },
    ]);
    // BR-F06-19, 20: the limits of the level it moves to.
    const max = input.to === 'product' ? MAX_PRODUCT_LEVEL : MAX_VARIANT_LEVEL;
    if (assignmentsOf(rows, input.to).length + 1 > max) throw limitError(input.to, max);
    // Product level has no axes: turn the option off first (§8.8.4).
    if (input.to === 'product' && current.is_variant_selection) {
      throw attributeError('ATTRIBUTE_IN_USE_AS_SELECTION', 'attribute', {
        attribute: encodePublicId('atr', attribute.id),
        reason: 'is_variant_selection',
      });
    }
    const owners = await deps.owners.assignmentCount(type.id, attribute.id, current.level);
    if (owners > 0 && attribute.is_unique) {
      throw invalid('attribute', 'unique_values_cannot_change_level');
    }
    const attributeIds = [attribute.id];
    const strategy = input.strategy ?? 'require_identical';

    // variant to product: which variant's value each product keeps.
    const keep = new Map<string, string>();
    if (input.to === 'product' && owners > 0) {
      const held = await db.execute<{
        product_id: string;
        variant_id: string;
        fingerprint: string;
        is_default: boolean;
      }>(
        sql`select a.product_id, a.variant_id, ${FINGERPRINT} as fingerprint,
            (p.default_variant_id = a.variant_id) as is_default
          from variant_attribute_value a
          join attribute_value v on v.id = a.attribute_value_id
          join product p on p.id = a.product_id
          join product_variant pv on pv.id = a.variant_id and pv.deleted_at is null
          where p.product_type_id = ${type.id}::uuid and a.attribute_id = ${attribute.id}::uuid
          order by a.product_id, pv.sort_order, pv.created_at, a.variant_id, fingerprint`,
      );
      const byProduct = new Map<
        string,
        Map<string, { fingerprints: string[]; isDefault: boolean }>
      >();
      for (const row of held.rows) {
        const variants =
          byProduct.get(row.product_id) ??
          new Map<string, { fingerprints: string[]; isDefault: boolean }>();
        const entry = variants.get(row.variant_id) ?? {
          fingerprints: [],
          isDefault: row.is_default,
        };
        entry.fingerprints.push(row.fingerprint);
        variants.set(row.variant_id, entry);
        byProduct.set(row.product_id, variants);
      }
      const differing: string[] = [];
      for (const [productId, variants] of byProduct) {
        const entries = [...variants.entries()];
        const sets = new Set(entries.map(([, entry]) => [...entry.fingerprints].sort().join('|')));
        if (strategy === 'require_identical') {
          if (sets.size > 1) differing.push(encodePublicId('prd', productId));
          else if (entries[0]) keep.set(productId, entries[0][0]);
        } else if (strategy === 'take_default_variant') {
          const chosen = entries.find(([, entry]) => entry.isDefault);
          if (chosen) keep.set(productId, chosen[0]);
        } else if (entries[0]) {
          keep.set(productId, entries[0][0]);
        }
      }
      if (differing.length > 0) {
        throw attributeError('VALUES_DIFFER_ACROSS_VARIANTS', 'strategy', {
          attribute: encodePublicId('atr', attribute.id),
          products: differing.slice(0, 100),
        });
      }
    }

    if (owners > 0 && !dry) {
      if (deps.schemaChange.isAsync(context, owners) && input.confirm === true) {
        const bulkOperationId = await deps.schemaChange.queueChange(context, {
          operation: 'product_type.move_attribute_level',
          input: {
            id: input.id,
            attribute: input.attribute,
            to: input.to,
            ...(input.strategy ? { strategy: input.strategy } : {}),
          },
          scopes: [
            { kind: 'product_type', id: type.id },
            { kind: 'attribute', id: attribute.id },
          ],
          affected: owners,
        });
        return {
          warnings: [],
          assignments: owners,
          ownedDeleted: 0,
          attributeIds,
          async: { bulkOperationId },
        };
      }
      if (input.confirm !== true) {
        throw new ApiError({
          code: 'DEPENDENCY',
          details: { assignments: owners, confirm_required: true },
        });
      }
    }
    if (dry && deps.schemaChange.isAsync(context, owners)) {
      return { warnings: [], assignments: owners, ownedDeleted: 0, attributeIds, async: {} };
    }

    // The type row moves first, so the assignment service accepts the copies at the new level.
    const from = current.level;
    const old = rows.find((entry) => entry.attribute_id === attribute.id) as Assignment;
    await db.execute(sql`delete from ${sql.raw(TABLE[from])}
      where product_type_id = ${type.id} and attribute_id = ${attribute.id}`);
    const order = assignmentsOf(rows, input.to).map((entry) => entry.attribute_id);
    const common = {
      environment_id: environment.id,
      product_type_id: type.id,
      attribute_id: attribute.id,
      sort_order: order.length,
      attribute_group_id: old.group_id,
      value_required_override: old.value_required_override,
      is_key_spec: old.is_key_spec,
      created_by_type: context.principal.actor.type,
      created_by_id: context.principal.actor.id,
    };
    if (input.to === 'product') await db.insert(schema.productTypeAttribute).values(common);
    else await db.insert(schema.productTypeVariantAttribute).values(common);
    await renumber(
      type.id,
      from,
      assignmentsOf(rows, from)
        .map((entry) => entry.attribute_id)
        .filter((id) => id !== attribute.id),
    );

    if (owners > 0) {
      const assignments = new DatabaseAttributeAssignments(deps);
      if (input.to === 'variant') {
        const holders = await db.execute<{ product_id: string; variant_id: string }>(
          sql`select a.product_id, v.id as variant_id
            from (select distinct product_id from product_attribute_value
                  where attribute_id = ${attribute.id}::uuid) a
            join product p on p.id = a.product_id and p.product_type_id = ${type.id}::uuid
            join product_variant v on v.product_id = a.product_id and v.deleted_at is null`,
        );
        await assignments.copy(
          holders.rows.map((row) => ({
            from: { kind: 'product' as const, id: row.product_id },
            to: { kind: 'variant' as const, id: row.variant_id },
          })),
          context,
        );
      } else {
        await assignments.copy(
          [...keep].map(([productId, variantId]) => ({
            from: { kind: 'variant' as const, id: variantId },
            to: { kind: 'product' as const, id: productId },
          })),
          context,
        );
      }
      await deps.owners.deleteAssignments(type.id, [attribute.id], from);
    }
    await recount(type.id, attributeIds);
    const row = await touch(context, type.id);
    await writeAudit(deps.audit, context, {
      operation: 'product_type.move_attribute_level',
      action: 'update',
      resource: { type: 'product_type', id: type.id, display: type.name },
      context: { attribute: attribute.id, from, to: input.to, strategy, owners },
    });
    await emitChanged(context, row, {
      removed: [{ attribute_id: attribute.id, level: from }],
      added: [{ attribute_id: attribute.id, level: input.to, is_variant_selection: false }],
    });
    return { warnings: [], assignments: owners, ownedDeleted: 0, attributeIds };
  }

  // -------------------------------------------------------------------------------------------
  // handlers

  const handlers = {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'product_type.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const search = list.search
        ? sql`(name ilike ${`%${escapeLike(list.search)}%`} or slug ilike ${`%${escapeLike(list.search)}%`}
            or external_reference ilike ${`%${escapeLike(list.search)}%`})`
        : sql`true`;
      const found = await db.execute<TypeRow & { name_key: string }>(sql`
        select *, lower(name) as name_key from product_type
        where environment_id = ${environment.id}
          and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}
          and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const cursorSort = list.sort.map((key) =>
        key.field === 'name' ? { ...key, field: 'name_key' } : key,
      );
      const page = buildPage(
        found.rows,
        { ...list, sort: cursorSort },
        cursorQuery,
        context.cursors,
      );
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from product_type
            where environment_id = ${environment.id}
              and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: await presentMany(page.items),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof productTypeList>,

    get: (async (input, context) =>
      presentOne(await findType(environmentOf(context).id, input.id))) satisfies OperationHandler<
      typeof productTypeGet
    >,

    create: (async (input, context) =>
      presentOne(await createOne(input, context))) satisfies OperationHandler<
      typeof productTypeCreate
    >,

    update: (async (input, context) => {
      const { row, warnings } = await updateOne(input, context);
      return presentOne(row, warnings);
    }) satisfies OperationHandler<typeof productTypeUpdate>,

    assignAttributes: (async (input, context) => {
      const environment = environmentOf(context);
      const type = await findType(environment.id, input.id, { lock: true });
      const run = async (): Promise<Outcome> => {
        const { added, outcome } = await assign(context, type, input.level, input.items, {
          defaults: input.default_value_for_existing,
          applyDefaults: input.apply_default_to_existing,
        });
        const row = await touch(context, type.id);
        await writeAudit(deps.audit, context, {
          operation: 'product_type.assign_attributes',
          action: 'update',
          resource: { type: 'product_type', id: type.id, display: type.name },
          context: { level: input.level, items_count: added.length },
        });
        await emitChanged(context, row, {
          added: added.map((entry) => ({
            attribute_id: entry.attribute.id,
            level: input.level,
            is_variant_selection: entry.is_variant_selection,
          })),
        });
        return outcome;
      };
      if (input.dry_run === true) return dryRun('product_type.assign_attributes', type, run);
      await run();
      return presentOne(await reload(type.id));
    }) satisfies OperationHandler<typeof productTypeAssignAttributes>,

    unassignAttributes: (async (input, context) => {
      const environment = environmentOf(context);
      const type = await findType(environment.id, input.id, { lock: true });
      const dry = input.dry_run === true;
      const run = async (): Promise<Outcome> => {
        const rows = (await loadAssignments([type.id])).get(type.id) ?? [];
        const chosen: Assignment[] = [];
        for (const [index, ref] of input.attribute_ids.entries()) {
          const field = `attribute_ids[${String(index)}]`;
          const attribute = await findAttribute(environment.id, ref, { field });
          const found = rows.find((row) => row.attribute_id === attribute.id);
          if (!found) throw notFound(field);
          if (!chosen.includes(found)) chosen.push(found);
        }
        await deps.schemaChange.assertUnlocked(context, [
          { kind: 'product_type', id: type.id },
          ...chosen.map((row) => ({ kind: 'attribute' as const, id: row.attribute_id })),
        ]);
        // BR-F06-24: an option that tells variants apart stays while it does.
        for (const row of chosen.filter((entry) => entry.is_variant_selection)) {
          const colliding = await deps.owners.selectionCollisions(type.id, row.attribute_id);
          if (colliding.length > 0) {
            throw attributeError('ATTRIBUTE_IN_USE_AS_SELECTION', 'attribute_ids', {
              attribute: encodePublicId('atr', row.attribute_id),
              products: colliding.slice(0, 100),
            });
          }
        }
        let assignments = 0;
        for (const row of chosen) {
          assignments += await deps.owners.assignmentCount(type.id, row.attribute_id, row.level);
        }
        const attributeIds = chosen.map((row) => row.attribute_id);
        // §7.2: a change above the sync limit runs as a bulk operation under a lock.
        if (assignments > 0 && deps.schemaChange.isAsync(context, assignments)) {
          if (dry) {
            return {
              warnings: [],
              assignments,
              ownedDeleted: assignments,
              attributeIds,
              async: {},
            };
          }
          if (input.confirm === true) {
            const bulkOperationId = await deps.schemaChange.queueChange(context, {
              operation: 'product_type.unassign_attributes',
              input: { id: input.id, attribute_ids: input.attribute_ids },
              scopes: [
                { kind: 'product_type', id: type.id },
                ...attributeIds.map((id) => ({ kind: 'attribute' as const, id })),
              ],
              affected: assignments,
            });
            return {
              warnings: [],
              assignments,
              ownedDeleted: assignments,
              attributeIds,
              async: { bulkOperationId },
            };
          }
        }
        // BR-F06-29: holders' values go with the attribute, after confirmation.
        if (assignments > 0 && !dry) {
          if (input.confirm !== true) {
            throw new ApiError({
              code: 'DEPENDENCY',
              details: { assignments, confirm_required: true },
            });
          }
          if (!context.principal.permissions.has('products:write')) {
            throw new ApiError({
              code: 'PERMISSION_DENIED',
              details: { required: ['products:write'] },
            });
          }
        }
        for (const level of ['product', 'variant'] as const) {
          const ids = chosen.filter((row) => row.level === level).map((row) => row.attribute_id);
          if (ids.length === 0) continue;
          await deps.owners.deleteAssignments(type.id, ids, level);
          await db.execute(sql`delete from ${sql.raw(TABLE[level])}
            where product_type_id = ${type.id}
              and attribute_id in (${uuidList(ids)})`);
          const left = assignmentsOf(rows, level)
            .filter((row) => !ids.includes(row.attribute_id))
            .map((row) => row.attribute_id);
          await renumber(type.id, level, left);
        }
        await recount(
          type.id,
          chosen.map((row) => row.attribute_id),
        );
        const removedOptions = chosen.filter((row) => row.is_variant_selection);
        const warnings = await rewriteNameTemplate(
          type,
          removedOptions.map((row) => row.slug),
        );
        if (removedOptions.length > 0) await deps.owners.recomputeSignatures(type.id);
        const row = await touch(context, type.id);
        await writeAudit(deps.audit, context, {
          operation: 'product_type.unassign_attributes',
          action: 'update',
          resource: { type: 'product_type', id: type.id, display: type.name },
          context: { items_count: chosen.length, owner_values_deleted: assignments },
        });
        await emitChanged(context, row, {
          removed: chosen.map((entry) => ({
            attribute_id: entry.attribute_id,
            level: entry.level,
          })),
        });
        return { warnings, assignments, ownedDeleted: assignments, attributeIds };
      };
      if (dry) return dryRun('product_type.unassign_attributes', type, run);
      const outcome = await run();
      if (outcome.async) return reportFor('product_type.unassign_attributes', type, outcome, []);
      return presentOne(await reload(type.id), outcome.warnings);
    }) satisfies OperationHandler<typeof productTypeUnassignAttributes>,

    moveAttributeLevel: (async (input, context) => {
      const environment = environmentOf(context);
      const type = await findType(environment.id, input.id, { lock: true });
      if (input.dry_run === true) {
        return dryRun('product_type.move_attribute_level', type, () =>
          moveLevel(context, type, input),
        );
      }
      const outcome = await moveLevel(context, type, input);
      if (outcome.async) return reportFor('product_type.move_attribute_level', type, outcome, []);
      return presentOne(await reload(type.id));
    }) satisfies OperationHandler<typeof productTypeMoveAttributeLevel>,

    updateAttributeAssignment: (async (input, context) => {
      const environment = environmentOf(context);
      const type = await findType(environment.id, input.id, { lock: true });
      const run = async (): Promise<Outcome> => {
        const attribute = await findAttribute(environment.id, input.attribute, {
          field: 'attribute',
        });
        const rows = (await loadAssignments([type.id])).get(type.id) ?? [];
        const row = rows.find((entry) => entry.attribute_id === attribute.id);
        if (!row) throw notFound('attribute');
        await deps.schemaChange.assertUnlocked(context, [
          { kind: 'product_type', id: type.id },
          { kind: 'attribute', id: attribute.id },
        ]);
        const table =
          row.level === 'product'
            ? schema.productTypeAttribute
            : schema.productTypeVariantAttribute;
        const set: Record<string, unknown> = {};
        const changes: Record<string, [unknown, unknown]> = {};
        const warnings: Warning[] = [];

        if (input.group_id !== undefined) {
          const groupId = (await resolveGroup(input.group_id, 'group_id')) ?? null;
          set['attribute_group_id'] = groupId;
          changes['group_id'] = [row.group_id, groupId];
        }
        if (input.is_key_spec !== undefined && input.is_key_spec !== row.is_key_spec) {
          // B1A.4: at most six key specifications per type, across both levels.
          if (
            input.is_key_spec &&
            rows.filter((entry) => entry.is_key_spec).length >= MAX_KEY_SPECS
          ) {
            throw attributeError('KEY_SPEC_LIMIT_EXCEEDED', 'is_key_spec', { max: MAX_KEY_SPECS });
          }
          set['is_key_spec'] = input.is_key_spec;
          changes['is_key_spec'] = [row.is_key_spec, input.is_key_spec];
        }
        if (input.value_required_override !== undefined) {
          set['value_required_override'] = input.value_required_override;
          changes['value_required_override'] = [
            row.value_required_override,
            input.value_required_override,
          ];
        }
        if (row.level === 'product') {
          if (input.is_variant_selection !== undefined || input.selection_display !== undefined) {
            throw invalid(
              input.is_variant_selection === undefined
                ? 'selection_display'
                : 'is_variant_selection',
              'selection_requires_variant_level',
            );
          }
        } else {
          let selection = row.is_variant_selection;
          if (
            input.is_variant_selection !== undefined &&
            input.is_variant_selection !== selection
          ) {
            if (input.is_variant_selection) {
              assertSelectable(type, row, type.variant_selection_count + 1, 'is_variant_selection');
              const variants = await deps.owners.variantCount(type.id);
              if (variants > 0) {
                const given = defaultFor(
                  input.default_value_for_existing,
                  attribute,
                  input.attribute,
                );
                if (!given) {
                  throw attributeError('SELECTION_REQUIRES_DEFAULT', 'default_value_for_existing', {
                    attribute: encodePublicId('atr', attribute.id),
                    variants,
                  });
                }
                await deps.owners.applySelectionDefault(type.id, attribute.id, given.value);
              }
            } else {
              const colliding = await deps.owners.selectionCollisions(type.id, attribute.id);
              if (colliding.length > 0) {
                throw attributeError('ATTRIBUTE_IN_USE_AS_SELECTION', 'is_variant_selection', {
                  attribute: encodePublicId('atr', attribute.id),
                  products: colliding.slice(0, 100),
                });
              }
              set['selection_display'] = 'auto';
              warnings.push(...(await rewriteNameTemplate(type, [attribute.slug])));
            }
            selection = input.is_variant_selection;
            set['is_variant_selection'] = selection;
            changes['is_variant_selection'] = [row.is_variant_selection, selection];
          }
          if (input.selection_display !== undefined) {
            assertDisplay(row, input.selection_display, selection, 'selection_display');
            set['selection_display'] = input.selection_display;
            changes['selection_display'] = [row.selection_display, input.selection_display];
          }
        }
        if (Object.keys(set).length === 0) return { warnings, assignments: 0, ownedDeleted: 0 };
        await db
          .update(table)
          .set(set)
          .where(and(eq(table.product_type_id, type.id), eq(table.attribute_id, attribute.id)));
        await recount(type.id, []);
        if (changes['is_variant_selection'] !== undefined) {
          await deps.owners.recomputeSignatures(type.id);
        }
        const touched = await touch(context, type.id);
        await writeAudit(deps.audit, context, {
          operation: 'product_type.update_attribute_assignment',
          action: 'update',
          resource: { type: 'product_type', id: type.id, display: type.name },
          context: { attribute: attribute.id },
        });
        await emitChanged(context, touched, {
          updated: [{ attribute_id: attribute.id, changes }],
        });
        return { warnings, assignments: 0, ownedDeleted: 0 };
      };
      if (input.dry_run === true) {
        return dryRun('product_type.update_attribute_assignment', type, run);
      }
      const outcome = await run();
      return presentOne(await reload(type.id), outcome.warnings);
    }) satisfies OperationHandler<typeof productTypeUpdateAttributeAssignment>,

    reorderAttributes: (async (input, context) => {
      const environment = environmentOf(context);
      const type = await findType(environment.id, input.id, { lock: true });
      const rows = (await loadAssignments([type.id])).get(type.id) ?? [];
      const atLevel = assignmentsOf(rows, input.level);
      const known = new Set(atLevel.map((row) => row.attribute_id));
      const first: string[] = [];
      for (const [index, ref] of input.ordered_attribute_ids.entries()) {
        const field = `ordered_attribute_ids[${String(index)}]`;
        const attribute = await findAttribute(environment.id, ref, { field });
        if (!known.has(attribute.id)) throw invalid(field, 'not_assigned_at_level');
        if (first.includes(attribute.id)) throw invalid(field, 'duplicate');
        first.push(attribute.id);
      }
      const order = [
        ...first,
        ...atLevel.map((row) => row.attribute_id).filter((id) => !first.includes(id)),
      ];
      const before = atLevel.map((row) => row.attribute_id);
      if (order.join() !== before.join()) {
        await renumber(type.id, input.level, order);
        const touched = await touch(context, type.id);
        await writeAudit(deps.audit, context, {
          operation: 'product_type.reorder_attributes',
          action: 'update',
          resource: { type: 'product_type', id: type.id, display: type.name },
          context: { level: input.level, items_count: order.length },
        });
        await emitChanged(context, touched, {
          reordered: { product: input.level === 'product', variant: input.level === 'variant' },
        });
        return presentOne(touched);
      }
      return presentOne(type);
    }) satisfies OperationHandler<typeof productTypeReorderAttributes>,

    duplicate: (async (input, context) => {
      const environment = environmentOf(context);
      const source = await findType(environment.id, input.id, { lock: true });
      const name = normalizeName(input.name);
      if (name.length < 1 || name.length > 255) throw invalid('name', 'invalid_length');
      if (await nameTaken(environment.id, name))
        throw new ApiError({ code: 'UNIQUE', field: 'name' });
      const slug = await freeTypeSlug(environment.id, name, input.slug);
      const [copy] = await db
        .insert(schema.productType)
        .values({
          ...omit(
            source,
            'id',
            'created_at',
            'updated_at',
            'version',
            'external_reference',
            'product_count',
            'variant_selection_count',
            'private_metadata',
          ),
          name,
          slug,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          ...actorColumns(context),
        })
        .returning();
      if (!copy) throw new ApiError({ code: 'INTERNAL' });
      const actor = sql`${context.principal.actor.type}, ${context.principal.actor.id}`;
      await db.execute(sql`insert into product_type_attribute
          (environment_id, product_type_id, attribute_id, sort_order, attribute_group_id,
           value_required_override, is_key_spec, created_by_type, created_by_id)
        select environment_id, ${copy.id}, attribute_id, sort_order, attribute_group_id,
               value_required_override, is_key_spec, ${actor}
        from product_type_attribute where product_type_id = ${source.id}`);
      await db.execute(sql`insert into product_type_variant_attribute
          (environment_id, product_type_id, attribute_id, sort_order, is_variant_selection,
           selection_display, attribute_group_id, value_required_override, is_key_spec, created_by_type, created_by_id)
        select environment_id, ${copy.id}, attribute_id, sort_order, is_variant_selection,
               selection_display, attribute_group_id, value_required_override, is_key_spec, ${actor}
        from product_type_variant_attribute where product_type_id = ${source.id}`);
      await recount(copy.id, [...(await assignedLevels(copy.id)).keys()]);
      const row = await reload(copy.id);
      await writeAudit(deps.audit, context, {
        operation: 'product_type.duplicate',
        action: 'create',
        resource: { type: 'product_type', id: row.id, display: row.name },
        after: row,
        context: { source: source.id },
      });
      await emit(context, 'product_type.created', row.id, await snapshotOf(row));
      return presentOne(row);
    }) satisfies OperationHandler<typeof productTypeDuplicate>,

    delete: (async (input, context) => {
      await deleteOne(input.id, context);
      return { deleted: true };
    }) satisfies OperationHandler<typeof productTypeDelete>,

    bulkDelete: (async (input, context) => {
      const deleted: string[] = [];
      const blocked: { id: string; code: string }[] = [];
      for (const ref of input.ids) {
        try {
          await db.transaction(() => deleteOne(ref, context));
          deleted.push(ref);
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          blocked.push({ id: ref, code: error.items[0]?.code ?? 'INVALID' });
        }
      }
      return { deleted_ids: deleted, blocked };
    }) satisfies OperationHandler<typeof productTypeBulkDelete>,
  };

  // A queued change runs the same handler again, with the lock check off (§7.2).
  deps.schemaChange.register('product_type.unassign_attributes', (input, context) =>
    handlers.unassignAttributes(
      input as Parameters<typeof handlers.unassignAttributes>[0],
      context,
    ),
  );
  deps.schemaChange.register('product_type.move_attribute_level', (input, context) =>
    handlers.moveAttributeLevel(
      input as Parameters<typeof handlers.moveAttributeLevel>[0],
      context,
    ),
  );
  return handlers;
}
