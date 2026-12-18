import {
  ApiError,
  assertExpectedVersion,
  attributeError,
  decodePublicId,
  encodePublicId,
  resolveList,
  type Attribute,
  type ListSpec,
  type attributeBulkCreate,
  type attributeBulkDelete,
  type attributeBulkTranslate,
  type attributeBulkUpdate,
  type attributeBulkUpsert,
  type attributeChangeSlug,
  type attributeCreate,
  type attributeDelete,
  type attributeGet,
  type attributeList,
  type attributeTranslate,
  type attributeUpdate,
} from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import type { AttributeDependencies } from './ports.js';
import {
  attributeSourceHash,
  loadAttributeTranslations,
  loadValueTranslations,
  presentAttribute,
  presentValue,
} from './present.js';
import {
  DEFAULT_ALLOWED_TYPES,
  DEFAULT_SEARCH_WEIGHT,
  FACET_DISPLAYS,
  FACETABLE_TYPES,
  freeSlug,
  groupFits,
  isPredefined,
  MAX_SLUG_LENGTH,
  parseInputConfig,
  readDefault,
  RESERVED_ATTRIBUTE_SLUGS,
  SLUG_FORMAT,
  slugBase,
  SUPPORTED_INPUT_TYPES,
  UNIQUE_ALLOWED_TYPES,
  isReferenceType,
  typeIdPrefix,
  unitIssue,
} from './rules.js';
import { predicateToSql, type FilterColumns } from './sql-filter.js';
import { uuidArray } from './assignment-store.js';
import { removeNameToken } from './templates.js';
import {
  assertFamilyPermission,
  diffFields,
  emit,
  environmentOf,
  findAttribute,
  invalid,
  notFound,
  runBulk,
  omit,
  valueEventData,
  writeAudit,
} from './support.js';
import { isOwnedType, applyUniqueness } from './owned.js';
import { unwrapEnvelope, validateOwnedValue } from './validation/validate.js';
import { insertChoiceValues } from './values.js';

type AttributeRow = schema.AttributeRow;
type ValueRow = schema.AttributeValueRow;
type CreateInput = Parameters<OperationHandler<typeof attributeCreate>>[0];
type UpdateInput = Parameters<OperationHandler<typeof attributeUpdate>>[0];

/** BR-F06-10 (plan-dependent once F03 supplies it). */
const MAX_ATTRIBUTES_PER_ENVIRONMENT = 2000;

const LIST_SPEC: ListSpec = {
  filters: {
    slug: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    name: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    attribute_type: ['eq', 'neq', 'in', 'nin'],
    input_type: ['eq', 'neq', 'in', 'nin'],
    group_id: ['eq', 'neq', 'in', 'nin', 'is_null'],
    filterable_in_storefront: ['eq'],
    filterable_in_dashboard: ['eq'],
    available_in_grid: ['eq'],
    visible_in_storefront: ['eq'],
    value_required: ['eq'],
    usage_count: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'nin'],
    assigned_type_count: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'nin'],
    value_count: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'nin'],
  },
  sortable: ['name', 'slug', 'created_at', 'updated_at', 'usage_count', 'input_type'],
  defaultSort: [{ field: 'name' }],
};

const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  name: sql`lower(name)`,
  slug: sql`slug`,
  created_at: sql`created_at`,
  updated_at: sql`updated_at`,
  usage_count: sql`usage_count`,
  input_type: sql`input_type`,
};
// Cursor values come from the row, so `name` must be exposed as the sort expression.
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'atr' },
  external_reference: { expr: sql`external_reference`, type: 'text' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  slug: { expr: sql`slug`, type: 'text' },
  name: { expr: sql`name`, type: 'text' },
  attribute_type: { expr: sql`attribute_type`, type: 'text' },
  input_type: { expr: sql`input_type`, type: 'text' },
  group_id: { expr: sql`attribute_group_id`, type: 'uuid', prefix: 'atg' },
  filterable_in_storefront: { expr: sql`filterable_in_storefront`, type: 'boolean' },
  filterable_in_dashboard: { expr: sql`filterable_in_dashboard`, type: 'boolean' },
  available_in_grid: { expr: sql`available_in_grid`, type: 'boolean' },
  visible_in_storefront: { expr: sql`visible_in_storefront`, type: 'boolean' },
  value_required: { expr: sql`value_required`, type: 'boolean' },
  usage_count: { expr: sql`usage_count`, type: 'number' },
  assigned_type_count: { expr: sql`assigned_type_count`, type: 'number' },
  value_count: { expr: sql`value_count`, type: 'number' },
};

/** Fields of an attribute row whose change is reported in `attribute.updated` (`changes`). */
const CHANGE_FIELDS = [
  'name',
  'slug',
  'description',
  'help_text',
  'placeholder',
  'attribute_group_id',
  'unit_system',
  'unit',
  'unit_label',
  'input_config',
  'default_value',
  'value_required',
  'visible_in_storefront',
  'filterable_in_storefront',
  'badge_in_storefront',
  'filterable_in_dashboard',
  'available_in_grid',
  'storefront_search_weight',
  'is_unique',
  'value_sort',
  'facet_display',
  'range_buckets',
  'external_reference',
  'entity_type',
  'reference_type_ids',
  'metadata',
] as const;

const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

/** B1A.4: a badge is a storefront display, so the attribute must be visible there. */
function badgeFor(badge: boolean, visible: boolean): boolean {
  if (badge && !visible) throw invalid('badge_in_storefront', 'requires_visible_in_storefront');
  return badge;
}

export function attributeHandlers(deps: AttributeDependencies) {
  // -------------------------------------------------------------------------------------------
  // helpers

  async function groupsFor(rows: readonly AttributeRow[]) {
    const ids = [
      ...new Set(rows.flatMap((r) => (r.attribute_group_id ? [r.attribute_group_id] : []))),
    ];
    return ids.length === 0 ? new Map() : deps.groups.lookup(ids);
  }

  async function presentOne(row: AttributeRow): Promise<Attribute> {
    const translations = await loadAttributeTranslations([row.id]);
    return presentAttribute(row, translations.get(row.id) ?? [], await groupsFor([row]));
  }

  /** The event snapshot: the admin output without `private_metadata`. */
  async function eventSnapshot(row: AttributeRow, values?: readonly ValueRow[]) {
    const view = await presentOne(row);
    const rest = omit(view, 'private_metadata');
    return values ? { ...rest, values: values.map(valueEventData) } : rest;
  }

  async function slugTaken(
    environmentId: string,
    slug: string,
    ignoreId?: string,
  ): Promise<boolean> {
    const rows = await db.execute<{ id: string }>(sql`select id from attribute
      where environment_id = ${environmentId}
        and (slug = ${slug} or ${slug} = any(previous_slugs))
        ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }

  async function assertExternalFree(environmentId: string, value: string, ignoreId?: string) {
    const rows = await db.execute(sql`select 1 from attribute
      where environment_id = ${environmentId} and external_reference = ${value}
        ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    if (rows.rows.length > 0) throw new ApiError({ code: 'UNIQUE', field: 'external_reference' });
  }

  function checkSlugFormat(slug: string) {
    if (!SLUG_FORMAT.test(slug) || slug.length > MAX_SLUG_LENGTH) {
      throw invalid('slug', 'invalid_slug');
    }
    if (RESERVED_ATTRIBUTE_SLUGS.has(slug)) throw invalid('slug', 'reserved');
  }

  /** A group id to its raw id; the group must exist and accept this attribute family (§5.5 `applies_to`). */
  async function resolveGroup(
    groupId: string | null | undefined,
    family: schema.AttributeType,
  ): Promise<string | null | undefined> {
    if (groupId === undefined || groupId === null) return groupId;
    const id = decodePublicId('atg', groupId);
    if (!id) throw invalid('group_id', 'invalid_id');
    const group = (await deps.groups.lookup([id])).get(id);
    if (!group) throw notFound('group_id');
    if (!groupFits(group.appliesTo, family)) {
      throw invalid('group_id', 'group_not_applicable', {
        applies_to: group.appliesTo,
        attribute_type: family,
      });
    }
    return id;
  }

  /** `pty_…` / `ptp_…` ids to raw ids, checked against the types that exist (§5.1 `reference_type_ids`). */
  async function resolveTypeIds(
    entityType: schema.EntityType | null,
    ids: readonly string[] | undefined,
  ): Promise<string[]> {
    if (ids === undefined || ids.length === 0) return [];
    const prefix = entityType === null ? undefined : typeIdPrefix(entityType);
    if (entityType === null || prefix === undefined) {
      throw invalid('reference_type_ids', 'not_applicable');
    }
    const raw: string[] = [];
    ids.forEach((id, index) => {
      const decoded = decodePublicId(prefix, id);
      if (!decoded) throw invalid(`reference_type_ids[${String(index)}]`, 'invalid_id');
      if (!raw.includes(decoded)) raw.push(decoded);
    });
    const existing = await deps.targets.existingTypes(entityType, raw);
    const missing = raw.filter((id) => !existing.has(id));
    if (missing.length > 0) {
      throw invalid('reference_type_ids', 'unknown_type', {
        ids: missing.map((id) => encodePublicId(prefix, id)),
      });
    }
    return raw;
  }

  type State = {
    attribute_type: schema.AttributeType;
    input_type: schema.InputType;
    entity_type: schema.EntityType | null;
    unit_system: schema.UnitSystem;
    unit: string | null;
    unit_label: string | null;
    input_config: Record<string, unknown>;
    value_required: boolean;
    visible_in_storefront: boolean;
    filterable_in_storefront: boolean;
    storefront_search_weight: schema.SearchWeight;
    is_unique: boolean;
    value_sort: schema.ValueSort;
    facet_display: schema.FacetDisplay;
    range_buckets: schema.RangeBucket[] | null;
    reference_type_ids: readonly string[];
  };

  /** The cross-field rules of §5.1 and BR-F06-05/06/41 on the state an attribute will have. */
  function validateState(state: State): Record<string, unknown> {
    const type = state.input_type;
    if (!SUPPORTED_INPUT_TYPES.has(type)) throw invalid('input_type', 'input_type_not_available');
    if (isReferenceType(type)) {
      const entity = state.entity_type;
      if (entity === null) throw invalid('entity_type', 'required_for_reference');
      // BR-F06-41: customers hold no category or collection references.
      if (
        state.attribute_type === 'customer_type' &&
        (entity === 'category' || entity === 'collection')
      ) {
        throw invalid('entity_type', 'not_allowed_for_customer_attribute');
      }
      if (state.reference_type_ids.length > 0 && typeIdPrefix(entity) === undefined) {
        throw invalid('reference_type_ids', 'not_applicable');
      }
    } else {
      if (state.entity_type !== null) throw invalid('entity_type', 'not_applicable');
      if (state.reference_type_ids.length > 0) {
        throw invalid('reference_type_ids', 'not_applicable');
      }
    }
    const parsed = parseInputConfig(type, state.input_config);
    if ('issues' in parsed) {
      throw new ApiError(
        parsed.issues.map((issue) => ({
          code: 'INVALID',
          field: issue.field,
          details: { reason: issue.reason },
        })),
      );
    }
    const unit = unitIssue({ ...state, input_type: type, input_config: parsed.config });
    if (unit) throw invalid(unit.field, unit.reason);
    if (state.filterable_in_storefront) {
      if (!FACETABLE_TYPES.includes(type)) {
        throw attributeError('NOT_FILTERABLE_TYPE', 'filterable_in_storefront');
      }
      if (!state.visible_in_storefront) {
        throw invalid('filterable_in_storefront', 'requires_visible_in_storefront');
      }
    }
    if (state.is_unique && !UNIQUE_ALLOWED_TYPES.includes(type)) {
      throw invalid('is_unique', 'unique_not_supported');
    }
    if (state.value_sort !== 'manual' && !isPredefined(type) && !type.endsWith('reference')) {
      throw invalid('value_sort', 'not_applicable');
    }
    if (!FACET_DISPLAYS[type].includes(state.facet_display)) {
      throw invalid('facet_display', 'not_compatible_with_input_type');
    }
    if (state.range_buckets !== null && !['numeric', 'date', 'date_time'].includes(type)) {
      throw invalid('range_buckets', 'not_applicable');
    }
    if (state.attribute_type === 'customer_type') {
      const offending =
        (state.filterable_in_storefront && 'filterable_in_storefront') ||
        (state.storefront_search_weight !== 'none' && 'storefront_search_weight') ||
        (state.facet_display !== 'auto' && 'facet_display') ||
        (state.range_buckets !== null && 'range_buckets');
      if (offending) throw attributeError('NOT_APPLICABLE_FOR_ATTRIBUTE_TYPE', offending);
    }
    if (type === 'file' && state.storefront_search_weight !== 'none') {
      throw invalid('storefront_search_weight', 'forced_none');
    }
    return parsed.config;
  }

  /** Resolves a `slug:`/`ext:`/`atv_` reference to the value's row of this attribute. */
  async function valueByRef(environmentId: string, attributeId: string, ref: string) {
    const clauses = ref.startsWith('slug:')
      ? sql`(slug = ${ref.slice(5)} or ${ref.slice(5)} = any(previous_slugs))`
      : ref.startsWith('ext:')
        ? sql`external_reference = ${ref.slice(4)}`
        : sql`id = ${decodePublicId('atv', ref) ?? '00000000-0000-0000-0000-000000000000'}`;
    const found = await db.execute<{ id: string; is_archived: boolean; slug: string | null }>(
      sql`select id, is_archived, slug from attribute_value
        where environment_id = ${environmentId} and attribute_id = ${attributeId} and ${clauses}
        order by (slug = ${ref.startsWith('slug:') ? ref.slice(5) : ''}) desc limit 1`,
    );
    return found.rows[0];
  }

  /** §5.1 `default_value`: references an existing, non-archived value; stored with public ids. */
  async function resolveDefault(
    environmentId: string,
    row: Pick<
      AttributeRow,
      | 'id'
      | 'slug'
      | 'input_type'
      | 'input_config'
      | 'is_unique'
      | 'unit_system'
      | 'unit'
      | 'unit_label'
      | 'visible_in_storefront'
    >,
    raw: Record<string, unknown> | null | undefined,
  ): Promise<Record<string, unknown> | null> {
    if (raw === null || raw === undefined) return null;
    const type = row.input_type;
    if (!DEFAULT_ALLOWED_TYPES.includes(type))
      throw invalid('default_value', 'not_allowed_for_type');
    if (row.is_unique) throw invalid('default_value', 'unique_attribute');
    if (isOwnedType(type)) {
      // §8.2: a default is an assignment of the attribute, so it passes the same validator.
      const ctx = {
        attribute: row,
        field: 'default_value',
        assets: deps.assets,
        store: deps.store,
      };
      const value = await validateOwnedValue(ctx, unwrapEnvelope(ctx, raw));
      return value.kind === 'clear' ? null : { [type]: value.normalized };
    }
    const shape = readDefault(type, raw);
    if (!shape) throw invalid('default_value', 'invalid_shape');
    if (shape.kind === 'boolean') return { boolean: shape.value };
    const max = (row.input_config['max_values'] as number | undefined) ?? 100;
    if (shape.refs.length > max) throw attributeError('TOO_MANY_VALUES', 'default_value', { max });
    const ids: string[] = [];
    for (const ref of shape.refs) {
      const found = await valueByRef(environmentId, row.id, ref);
      if (!found) throw invalid('default_value', 'unknown_value');
      if (found.is_archived) throw attributeError('VALUE_ARCHIVED', 'default_value');
      const id = encodePublicId('atv', found.id);
      if (!ids.includes(id)) ids.push(id);
    }
    return type === 'multiselect'
      ? { multiselect: { values: ids } }
      : { [type]: { value: ids[0] } };
  }

  // -------------------------------------------------------------------------------------------
  // create

  async function createOne(
    input: CreateInput,
    context: OperationContext,
  ): Promise<{ row: AttributeRow; values: ValueRow[] }> {
    const environment = environmentOf(context);
    assertFamilyPermission(context, input.attribute_type);
    const type = input.input_type;

    const referenceTypeIds = isReferenceType(type)
      ? await resolveTypeIds(input.entity_type ?? null, input.reference_type_ids)
      : (input.reference_type_ids ?? []);
    const state: State = {
      attribute_type: input.attribute_type,
      input_type: type,
      entity_type: input.entity_type ?? null,
      unit_system: input.unit_system ?? 'none',
      unit: input.unit ?? null,
      unit_label: input.unit_label ?? null,
      input_config: input.input_config ?? {},
      value_required: input.value_required ?? false,
      visible_in_storefront: input.visible_in_storefront ?? true,
      filterable_in_storefront: input.filterable_in_storefront ?? false,
      storefront_search_weight:
        input.storefront_search_weight ??
        (input.attribute_type === 'customer_type' ? 'none' : DEFAULT_SEARCH_WEIGHT[type]),
      is_unique: input.is_unique ?? false,
      value_sort: input.value_sort ?? 'manual',
      facet_display: input.facet_display ?? 'auto',
      range_buckets: input.range_buckets ?? null,
      reference_type_ids: referenceTypeIds,
    };
    const config = validateState(state);

    if (type === 'boolean' && (input.values?.length ?? 0) > 0) {
      throw attributeError('SYSTEM_VALUE', 'values');
    }
    if (type !== 'boolean' && !isPredefined(type) && (input.values?.length ?? 0) > 0) {
      throw invalid('values', 'values_are_not_predefined');
    }

    const count = await db.execute<{ n: string }>(
      sql`select count(*)::text as n from attribute where environment_id = ${environment.id}`,
    );
    if (Number(count.rows[0]?.n ?? 0) >= MAX_ATTRIBUTES_PER_ENVIRONMENT) {
      throw new ApiError({
        code: 'PLAN_LIMIT_EXCEEDED',
        details: { max: MAX_ATTRIBUTES_PER_ENVIRONMENT },
      });
    }

    let slug: string;
    if (input.slug !== undefined) {
      checkSlugFormat(input.slug);
      if (await slugTaken(environment.id, input.slug)) {
        throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      }
      slug = input.slug;
    } else {
      slug = await freeSlug(
        slugBase(input.name, 'attribute'),
        (candidate) => slugTaken(environment.id, candidate),
        RESERVED_ATTRIBUTE_SLUGS,
      );
    }
    if (input.external_reference)
      await assertExternalFree(environment.id, input.external_reference);
    const groupId = await resolveGroup(input.group_id, input.attribute_type);

    const actor = {
      created_by_type: context.principal.actor.type,
      created_by_id: context.principal.actor.id,
      updated_by_type: context.principal.actor.type,
      updated_by_id: context.principal.actor.id,
    };
    const [inserted] = await db
      .insert(schema.attribute)
      .values({
        environment_id: environment.id,
        attribute_type: state.attribute_type,
        input_type: type,
        entity_type: state.entity_type,
        reference_type_ids: [...state.reference_type_ids],
        name: input.name.trim(),
        slug,
        description: input.description ?? null,
        help_text: input.help_text ?? null,
        placeholder: input.placeholder ?? null,
        attribute_group_id: groupId ?? null,
        unit_system: state.unit_system,
        unit: state.unit,
        unit_label: state.unit_label,
        input_config: config,
        value_required: state.value_required,
        visible_in_storefront: state.visible_in_storefront,
        filterable_in_storefront: state.filterable_in_storefront,
        badge_in_storefront: badgeFor(
          input.badge_in_storefront ?? false,
          state.visible_in_storefront,
        ),
        filterable_in_dashboard: input.filterable_in_dashboard ?? true,
        available_in_grid: input.available_in_grid ?? true,
        storefront_search_weight: state.storefront_search_weight,
        is_unique: state.is_unique,
        value_sort: state.value_sort,
        facet_display: state.facet_display,
        range_buckets: state.range_buckets,
        external_reference: input.external_reference ?? null,
        metadata: input.metadata ?? {},
        private_metadata: input.private_metadata ?? {},
        ...actor,
      })
      .returning();
    if (!inserted) throw new ApiError({ code: 'INTERNAL' });
    let row: AttributeRow = inserted;

    let values: ValueRow[] = [];
    if (type === 'boolean') {
      values = await db
        .insert(schema.attributeValue)
        .values(
          [
            { slug: 'true', name: 'Yes', boolean_value: true, sort_order: 0 },
            { slug: 'false', name: 'No', boolean_value: false, sort_order: 1 },
          ].map((entry) => ({
            environment_id: environment.id,
            attribute_id: row.id,
            value_kind: 'boolean' as const,
            ...entry,
            ...actor,
          })),
        )
        .returning();
    } else if (input.values && input.values.length > 0) {
      const result = await insertChoiceValues(context, row, input.values, deps.assets, {
        skipExisting: false,
        fieldPrefix: (index) => `values[${String(index)}].`,
        collectErrors: false,
      });
      values = result.created;
    }
    const defaultValue = await resolveDefault(environment.id, row, input.default_value);
    const [finished] = await db
      .update(schema.attribute)
      .set({
        value_count: values.length,
        ...(defaultValue === null ? {} : { default_value: defaultValue }),
      })
      .where(eq(schema.attribute.id, row.id))
      .returning();
    if (finished) row = finished;

    await writeAudit(deps.audit, context, {
      operation: 'attribute.create',
      action: 'create',
      resource: { type: 'attribute', id: row.id, display: row.name },
      before: null,
      after: row,
      context: values.length > 0 ? { values_count: values.length } : {},
    });
    await emit(context, 'attribute.created', row.id, await eventSnapshot(row, values));
    return { row, values };
  }

  // -------------------------------------------------------------------------------------------
  // update

  function hasOwn(input: object, key: string): boolean {
    return Object.hasOwn(input, key) && (input as Record<string, unknown>)[key] !== undefined;
  }

  async function updateOne(
    input: UpdateInput & { expected_version?: number | undefined },
    context: OperationContext,
  ): Promise<AttributeRow> {
    const environment = environmentOf(context);
    const current = await findAttribute(environment.id, input.id, { lock: true });
    assertFamilyPermission(context, current.attribute_type);
    assertExpectedVersion(current.version, input.expected_version);

    const nullable = <T>(value: T | null | undefined, fallback: T | null): T | null =>
      value === undefined ? fallback : value;

    const referencing = isReferenceType(current.input_type);
    if (!referencing && (hasOwn(input, 'reference_type_ids') || hasOwn(input, 'entity_type'))) {
      throw invalid(
        hasOwn(input, 'entity_type') ? 'entity_type' : 'reference_type_ids',
        'not_applicable',
      );
    }
    // BR-F06-04: the target entity is fixed once a value row exists; the type filter may be narrowed or widened.
    let entityType = current.entity_type;
    if (
      referencing &&
      input.entity_type !== undefined &&
      input.entity_type !== current.entity_type
    ) {
      const held = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from attribute_value where attribute_id = ${current.id}`,
      );
      if (Number(held.rows[0]?.n) > 0) throw invalid('entity_type', 'locked_by_values');
      entityType = input.entity_type;
    }
    const typeIds = referencing
      ? hasOwn(input, 'reference_type_ids')
        ? await resolveTypeIds(entityType, input.reference_type_ids)
        : entityType === current.entity_type
          ? current.reference_type_ids
          : []
      : current.reference_type_ids;

    let visible = input.visible_in_storefront ?? current.visible_in_storefront;
    let filterable = input.filterable_in_storefront ?? current.filterable_in_storefront;
    // BR-F06-05: hiding an attribute from the storefront also takes it out of the filters.
    if (input.visible_in_storefront === false && input.filterable_in_storefront === undefined) {
      filterable = false;
    }
    visible = input.visible_in_storefront ?? visible;

    const next: State = {
      attribute_type: current.attribute_type,
      input_type: current.input_type,
      entity_type: entityType,
      unit_system: input.unit_system ?? current.unit_system,
      unit: nullable(input.unit, current.unit),
      unit_label: nullable(input.unit_label, current.unit_label),
      input_config: input.input_config ? { ...input.input_config } : current.input_config,
      value_required: input.value_required ?? current.value_required,
      visible_in_storefront: visible,
      filterable_in_storefront: filterable,
      storefront_search_weight: input.storefront_search_weight ?? current.storefront_search_weight,
      is_unique: input.is_unique ?? current.is_unique,
      value_sort: input.value_sort ?? current.value_sort,
      facet_display: input.facet_display ?? current.facet_display,
      range_buckets: nullable(input.range_buckets, current.range_buckets),
      reference_type_ids: typeIds,
    };
    const config = validateState(next);

    // BR-F06-18: tightening the swatch mode must not leave a value without what the mode needs.
    if (current.input_type === 'swatch' && input.input_config) {
      const mode = config['swatch_mode'];
      const missing =
        mode === 'color'
          ? sql`swatch_hex is null`
          : mode === 'image'
            ? sql`swatch_asset_id is null`
            : null;
      if (missing) {
        const bad = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from attribute_value where attribute_id = ${current.id} and ${missing}`,
        );
        if (Number(bad.rows[0]?.n) > 0) {
          throw attributeError(
            mode === 'color' ? 'SWATCH_COLOR_REQUIRED' : 'SWATCH_IMAGE_REQUIRED',
            'input_config.swatch_mode',
            { values: Number(bad.rows[0]?.n) },
          );
        }
      }
    }

    // §8.11: units change through attribute.change_unit (F06.8) once owners hold values.
    if (
      isOwnedType(current.input_type) &&
      (next.unit_system !== current.unit_system ||
        next.unit !== current.unit ||
        next.unit_label !== current.unit_label)
    ) {
      const held = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from attribute_value where attribute_id = ${current.id}`,
      );
      if (Number(held.rows[0]?.n) > 0) throw invalid('unit', 'use_change_unit');
    }
    // BR-F06-06: enabling uniqueness is checked against the values owners hold.
    if (next.is_unique !== current.is_unique) {
      await applyUniqueness(context, current, next.is_unique);
    }
    const changes: Partial<typeof schema.attribute.$inferInsert> = {};
    if (input.name !== undefined) changes.name = input.name.trim();
    if (input.slug !== undefined && input.slug !== current.slug) {
      // BR-F06-02: free while no type uses the attribute.
      if (current.assigned_type_count > 0) throw attributeError('SLUG_LOCKED', 'slug');
      checkSlugFormat(input.slug);
      if (await slugTaken(environment.id, input.slug, current.id)) {
        throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      }
      changes.slug = input.slug;
    }
    if (input.description !== undefined) changes.description = input.description;
    if (input.help_text !== undefined) changes.help_text = input.help_text;
    if (input.placeholder !== undefined) changes.placeholder = input.placeholder;
    if (input.group_id !== undefined)
      changes.attribute_group_id =
        (await resolveGroup(input.group_id, current.attribute_type)) ?? null;
    if (input.unit_system !== undefined) changes.unit_system = input.unit_system;
    if (input.unit !== undefined) changes.unit = input.unit;
    if (input.unit_label !== undefined) changes.unit_label = input.unit_label;
    if (input.input_config !== undefined) changes.input_config = config;
    if (input.value_required !== undefined) changes.value_required = input.value_required;
    if (input.visible_in_storefront !== undefined) changes.visible_in_storefront = visible;
    if (filterable !== current.filterable_in_storefront)
      changes.filterable_in_storefront = filterable;
    // B1A.4: hiding the attribute also takes its badge away, like the filter (BR-F06-05).
    const badge =
      input.visible_in_storefront === false && input.badge_in_storefront === undefined
        ? false
        : badgeFor(input.badge_in_storefront ?? current.badge_in_storefront, visible);
    if (badge !== current.badge_in_storefront) changes.badge_in_storefront = badge;
    if (input.filterable_in_dashboard !== undefined) {
      changes.filterable_in_dashboard = input.filterable_in_dashboard;
    }
    if (input.available_in_grid !== undefined) changes.available_in_grid = input.available_in_grid;
    if (input.storefront_search_weight !== undefined) {
      changes.storefront_search_weight = input.storefront_search_weight;
    }
    if (entityType !== current.entity_type) changes.entity_type = entityType;
    if (JSON.stringify(typeIds) !== JSON.stringify(current.reference_type_ids)) {
      changes.reference_type_ids = [...typeIds];
    }
    if (input.is_unique !== undefined) changes.is_unique = input.is_unique;
    if (input.value_sort !== undefined) changes.value_sort = input.value_sort;
    if (input.facet_display !== undefined) changes.facet_display = input.facet_display;
    if (input.range_buckets !== undefined) changes.range_buckets = input.range_buckets;
    if (input.external_reference !== undefined) {
      if (input.external_reference !== null) {
        await assertExternalFree(environment.id, input.external_reference, current.id);
      }
      changes.external_reference = input.external_reference;
    }
    if (input.metadata !== undefined) changes.metadata = input.metadata;
    if (input.private_metadata !== undefined) changes.private_metadata = input.private_metadata;

    // The default is validated against the state the attribute will have.
    if (input.default_value !== undefined || input.input_config !== undefined || input.is_unique) {
      const raw = input.default_value === undefined ? current.default_value : input.default_value;
      const resolved = await resolveDefault(
        environment.id,
        {
          ...current,
          input_config: config,
          is_unique: next.is_unique,
          unit_system: next.unit_system,
          unit: next.unit,
          unit_label: next.unit_label,
          visible_in_storefront: next.visible_in_storefront,
        },
        raw,
      );
      changes.default_value = resolved;
    }

    const merged = { ...current, ...changes } as AttributeRow;
    const delta = diffFields(current, merged, CHANGE_FIELDS);
    if (Object.keys(delta).length === 0) return current;

    const [updated] = await db
      .update(schema.attribute)
      .set({
        ...changes,
        version: sql`${schema.attribute.version} + 1`,
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .where(eq(schema.attribute.id, current.id))
      .returning();
    if (!updated) throw notFound();

    await writeAudit(deps.audit, context, {
      operation: 'attribute.update',
      action: 'update',
      resource: { type: 'attribute', id: updated.id, display: updated.name },
      before: current,
      after: updated,
    });
    const snapshot = await eventSnapshot(updated);
    await emit(context, 'attribute.updated', updated.id, snapshot, delta);
    return updated;
  }

  // -------------------------------------------------------------------------------------------
  // delete

  function impactOf(row: AttributeRow) {
    return {
      product_types: row.assigned_type_count,
      products: row.usage_count,
      variants: 0,
      pages: 0,
      values: row.value_count,
    };
  }

  /** The §8.8 report of deleting an attribute: who holds values, which types use it, what blocks. */
  async function deletePlan(row: AttributeRow) {
    const used = await db.execute<{
      products: number;
      variants: number;
      rows: number;
      published: number;
    }>(
      sql`select
        (select count(distinct product_id) from product_attribute_value where attribute_id = ${row.id}::uuid)::int as products,
        (select count(distinct variant_id) from variant_attribute_value where attribute_id = ${row.id}::uuid)::int as variants,
        ((select count(*) from product_attribute_value where attribute_id = ${row.id}::uuid)
          + (select count(*) from variant_attribute_value where attribute_id = ${row.id}::uuid))::int as rows,
        (select count(*) from product p where p.status = 'active' and p.id in (
            select product_id from product_attribute_value where attribute_id = ${row.id}::uuid
            union select product_id from variant_attribute_value where attribute_id = ${row.id}::uuid))::int as published`,
    );
    const types = await db.execute<{ product_type_id: string; selection: boolean }>(
      sql`select product_type_id, false as selection from product_type_attribute where attribute_id = ${row.id}::uuid
        union all select product_type_id, is_variant_selection from product_type_variant_attribute
          where attribute_id = ${row.id}::uuid`,
    );
    // BR-F06-24 for a delete: an option goes only where its products have no variants to tell apart.
    const blocking: { code: string; details?: Record<string, unknown> }[] = [];
    const colliding: string[] = [];
    for (const type of types.rows.filter((entry) => entry.selection)) {
      if ((await deps.owners.multiVariantProductCount(type.product_type_id)) > 0) {
        colliding.push(encodePublicId('pty', type.product_type_id));
      }
    }
    if (colliding.length > 0) {
      blocking.push({
        code: 'ATTRIBUTE_IN_USE_AS_SELECTION',
        details: { product_types: colliding },
      });
    }
    const counts = used.rows[0];
    return {
      types: types.rows,
      rows: counts?.rows ?? 0,
      blocking,
      report: {
        operation: 'attribute.delete',
        blocked: blocking.length > 0,
        blocking_reasons: blocking,
        affected: {
          product_types: types.rows.length,
          products: counts?.products ?? 0,
          variants: counts?.variants ?? 0,
          pages: 0,
          assignments: counts?.rows ?? 0,
          owned_values_deleted: 0,
          published_products: counts?.published ?? 0,
        },
        references: await deps.schemaChange.references(row.environment_id, [row.id]),
        execution: 'sync' as 'sync' | 'async',
        warnings: [] as { code: string; details?: Record<string, unknown> }[],
      },
    };
  }

  async function deleteOne(
    ref: string,
    flags: { dry_run?: boolean | undefined; confirm?: boolean | undefined },
    context: OperationContext,
  ): Promise<{
    deleted: boolean;
    impact: ReturnType<typeof impactOf>;
    report: Awaited<ReturnType<typeof deletePlan>>['report'];
  }> {
    const environment = environmentOf(context);
    const row = await findAttribute(environment.id, ref, { lock: true });
    assertFamilyPermission(context, row.attribute_type);
    await deps.schemaChange.assertUnlocked(context, [{ kind: 'attribute', id: row.id }]);
    const impact = impactOf(row);
    const plan = await deletePlan(row);
    const { report } = plan;
    if (deps.schemaChange.isAsync(context, plan.rows)) report.execution = 'async';
    if (flags.dry_run === true) return { deleted: false, impact, report };
    if (plan.blocking.length > 0) {
      throw attributeError('ATTRIBUTE_IN_USE_AS_SELECTION', undefined, plan.blocking[0]?.details);
    }
    if ((plan.types.length > 0 || plan.rows > 0) && flags.confirm !== true) {
      throw new ApiError({ code: 'DEPENDENCY', details: { impact, confirm_required: true } });
    }
    if (flags.confirm !== true) {
      throw new ApiError({ code: 'DEPENDENCY', details: { impact, confirm_required: true } });
    }
    if (deps.schemaChange.isAsync(context, plan.rows)) {
      const id = await deps.schemaChange.queueChange(context, {
        operation: 'attribute.delete',
        input: { id: ref },
        scopes: [{ kind: 'attribute', id: row.id }],
        affected: plan.rows,
      });
      return {
        deleted: false,
        impact,
        report: { ...report, bulk_operation_id: id } as typeof report,
      };
    }

    // The types keep working without it: templates lose the token, axes and order are recounted.
    const typeIds = [...new Set(plan.types.map((entry) => entry.product_type_id))];
    const optionTypes = plan.types
      .filter((entry) => entry.selection)
      .map((entry) => entry.product_type_id);
    for (const typeId of optionTypes) {
      const [type] = await db
        .select()
        .from(schema.productType)
        .where(eq(schema.productType.id, typeId));
      if (type?.variant_name_template) {
        await db
          .update(schema.productType)
          .set({ variant_name_template: removeNameToken(type.variant_name_template, row.slug) })
          .where(eq(schema.productType.id, typeId));
      }
    }
    const ownedFiles = await db.execute<{ id: string }>(
      sql`select id from attribute_value where attribute_id = ${row.id}::uuid and value_kind = 'file'`,
    );
    await db.delete(schema.attribute).where(eq(schema.attribute.id, row.id));
    for (const file of ownedFiles.rows) await deps.assets.recordFileUsage(file.id, null);
    if (typeIds.length > 0) {
      const ids = uuidArray(typeIds);
      for (const table of ['product_type_attribute', 'product_type_variant_attribute']) {
        await db.execute(
          sql`update ${sql.raw(table)} t set sort_order = r.pos
            from (select product_type_id, attribute_id,
                    row_number() over (partition by product_type_id order by sort_order) - 1 as pos
                  from ${sql.raw(table)} where product_type_id = any(${ids})) r
            where t.product_type_id = r.product_type_id and t.attribute_id = r.attribute_id
              and t.sort_order <> r.pos`,
        );
      }
      await db.execute(
        sql`update product_type set variant_selection_count =
            (select count(*) from product_type_variant_attribute x
              where x.product_type_id = product_type.id and x.is_variant_selection)
          where id = any(${ids})`,
      );
      for (const typeId of optionTypes) await deps.owners.recomputeSignatures(typeId);
    }
    await writeAudit(deps.audit, context, {
      operation: 'attribute.delete',
      action: 'delete',
      resource: { type: 'attribute', id: row.id, display: row.name },
      before: row,
      after: null,
      context: { affected: report.affected },
    });
    await emit(context, 'attribute.deleted', row.id, {
      id: encodePublicId('atr', row.id),
      slug: row.slug,
      input_type: row.input_type,
      attribute_type: row.attribute_type,
      affected: {
        product_types: report.affected.product_types,
        products: report.affected.products,
        variants: report.affected.variants,
        pages: report.affected.pages,
      },
    });
    return { deleted: true, impact, report };
  }

  // -------------------------------------------------------------------------------------------
  // translations

  async function translateOne(
    input: {
      id: string;
      locale: string;
      name?: string | null | undefined;
      help_text?: string | null | undefined;
      placeholder?: string | null | undefined;
      unit_label?: string | null | undefined;
      status?: 'draft' | 'published' | undefined;
      translated_by?: 'human' | 'machine' | undefined;
    },
    context: OperationContext,
  ) {
    const environment = environmentOf(context);
    const row = await findAttribute(environment.id, input.id);
    assertFamilyPermission(context, row.attribute_type);
    if (!(await deps.locales.isEnabled(input.locale)))
      throw invalid('locale', 'locale_not_enabled');
    const fields = ['name', 'help_text', 'placeholder', 'unit_label'] as const;
    const given = fields.filter((f) => input[f] !== undefined);
    if (given.length === 0) throw invalid('name', 'nothing_to_translate');
    if (
      input.unit_label !== undefined &&
      input.unit_label !== null &&
      row.unit_system !== 'custom'
    ) {
      throw invalid('unit_label', 'unit_not_custom');
    }
    const values = Object.fromEntries(given.map((f) => [f, input[f] ?? null]));
    const written = {
      ...values,
      status: input.status ?? 'published',
      translated_by: input.translated_by ?? 'human',
      source_hash: attributeSourceHash(row),
      updated_at: new Date(),
    };
    const [saved] = await db
      .insert(schema.attributeTranslation)
      .values({
        environment_id: environment.id,
        attribute_id: row.id,
        locale: input.locale,
        ...written,
      })
      .onConflictDoUpdate({
        target: [schema.attributeTranslation.attribute_id, schema.attributeTranslation.locale],
        set: written,
      })
      .returning();
    if (!saved) throw notFound();
    await writeAudit(deps.audit, context, {
      operation: 'attribute.translate',
      action: 'update',
      resource: { type: 'attribute', id: row.id, display: row.name },
      after: { locale: input.locale, ...values },
    });
    return {
      locale: saved.locale,
      name: saved.name,
      help_text: saved.help_text,
      placeholder: saved.placeholder,
      unit_label: saved.unit_label,
      status: saved.status,
      translated_by: saved.translated_by,
      is_outdated: false,
    };
  }

  // -------------------------------------------------------------------------------------------
  // handlers

  const deleteAttribute = (async (input, context) =>
    deleteOne(input.id, input, context)) satisfies OperationHandler<typeof attributeDelete>;
  deps.schemaChange.register('attribute.delete', (input, context) =>
    deleteAttribute(input as Parameters<typeof deleteAttribute>[0], context),
  );

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'attribute.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const search = list.search
        ? sql`(name ilike ${`%${escapeLike(list.search)}%`} or slug ilike ${`%${escapeLike(list.search)}%`}
            or external_reference ilike ${`%${escapeLike(list.search)}%`})`
        : sql`true`;
      const found = await db.execute<AttributeRow & { name_key: string }>(sql`
        select *, lower(name) as name_key from attribute
        where environment_id = ${environment.id}
          and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}
          and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      // The cursor of a `name` sort carries the lower-cased name the SQL sorted by.
      const rows = found.rows;
      const cursorSort = list.sort.map((key) =>
        key.field === 'name' ? { ...key, field: 'name_key' } : key,
      );
      const page = buildPage(rows, { ...list, sort: cursorSort }, cursorQuery, context.cursors);
      const translations = await loadAttributeTranslations(page.items.map((r) => r.id));
      const groups = await groupsFor(page.items);
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{
          n: string;
        }>(sql`select count(*)::text as n from attribute
          where environment_id = ${environment.id}
            and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}`);
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: page.items.map((row) =>
          presentAttribute(row, translations.get(row.id) ?? [], groups),
        ),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof attributeList>,

    get: (async (input, context) => {
      const row = await findAttribute(environmentOf(context).id, input.id);
      return presentOne(row);
    }) satisfies OperationHandler<typeof attributeGet>,

    create: (async (input, context) => {
      const { row, values } = await createOne(input, context);
      const translations = await loadValueTranslations(values.map((v) => v.id));
      return {
        ...(await presentOne(row)),
        values: values.map((value) => presentValue(value, translations.get(value.id) ?? [])),
      };
    }) satisfies OperationHandler<typeof attributeCreate>,

    update: (async (input, context) =>
      presentOne(await updateOne(input, context))) satisfies OperationHandler<
      typeof attributeUpdate
    >,

    changeSlug: (async (input, context) => {
      const environment = environmentOf(context);
      if (!input.confirm) throw new ApiError({ code: 'REQUIRED', field: 'confirm' });
      const current = await findAttribute(environment.id, input.id, { lock: true });
      assertFamilyPermission(context, current.attribute_type);
      checkSlugFormat(input.slug);
      if (input.slug === current.slug) return presentOne(current);
      if (await slugTaken(environment.id, input.slug, current.id)) {
        throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      }
      // The old slug moves to `previous_slugs` (max 10, oldest dropped); the new slug leaves it.
      const previous = [
        current.slug,
        ...current.previous_slugs.filter((s) => s !== input.slug),
      ].slice(0, 10);
      const [updated] = await db
        .update(schema.attribute)
        .set({
          slug: input.slug,
          previous_slugs: previous,
          version: sql`${schema.attribute.version} + 1`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.attribute.id, current.id))
        .returning();
      if (!updated) throw notFound();
      await writeAudit(deps.audit, context, {
        operation: 'attribute.change_slug',
        action: 'update',
        resource: { type: 'attribute', id: updated.id, display: updated.name },
        before: current,
        after: updated,
      });
      await emit(
        context,
        'attribute.updated',
        updated.id,
        await eventSnapshot(updated),
        diffFields(current, updated, ['slug', 'previous_slugs']),
      );
      return presentOne(updated);
    }) satisfies OperationHandler<typeof attributeChangeSlug>,

    delete: deleteAttribute,

    bulkCreate: (async (input, context) => {
      const out = await runBulk(input.items, input.error_policy, async (item) => {
        const { row } = await createOne(item, context);
        return presentOne(row);
      });
      return out;
    }) satisfies OperationHandler<typeof attributeBulkCreate>,

    bulkUpsert: (async (input, context) => {
      const environment = environmentOf(context);
      return runBulk(input.items, input.error_policy, async (item) => {
        let existing: AttributeRow | undefined;
        if (item.external_reference) {
          existing = (
            await db
              .select()
              .from(schema.attribute)
              .where(
                and(
                  eq(schema.attribute.environment_id, environment.id),
                  eq(schema.attribute.external_reference, item.external_reference),
                ),
              )
              .limit(1)
          )[0];
        }
        if (!existing && item.slug) {
          existing = (
            await db
              .select()
              .from(schema.attribute)
              .where(
                and(
                  eq(schema.attribute.environment_id, environment.id),
                  eq(schema.attribute.slug, item.slug),
                ),
              )
              .limit(1)
          )[0];
        }
        if (!existing) return presentOne((await createOne(item, context)).row);
        if (
          existing.input_type !== item.input_type ||
          existing.attribute_type !== item.attribute_type
        ) {
          throw attributeError('INPUT_TYPE_IMMUTABLE', 'input_type');
        }
        const { values, ...rest } = item;
        const fields = omit(rest, 'attribute_type', 'input_type', 'entity_type');
        const updated = await updateOne(
          { ...fields, id: encodePublicId('atr', existing.id) },
          context,
        );
        if (values && values.length > 0) {
          const present = await db
            .select({
              slug: schema.attributeValue.slug,
              external: schema.attributeValue.external_reference,
            })
            .from(schema.attributeValue)
            .where(eq(schema.attributeValue.attribute_id, updated.id));
          const slugs = new Set(present.map((p) => p.slug));
          const externals = new Set(present.map((p) => p.external));
          const fresh = values.filter((v) =>
            v.external_reference
              ? !externals.has(v.external_reference)
              : !slugs.has(v.slug ?? slugBase(v.name, 'value')),
          );
          if (fresh.length > 0) {
            const result = await insertChoiceValues(context, updated, fresh, deps.assets, {
              skipExisting: true,
              fieldPrefix: (index) => `values[${String(index)}].`,
              collectErrors: false,
            });
            for (const value of result.created) {
              await emit(context, 'attribute.value.created', value.id, {
                attribute: { id: encodePublicId('atr', updated.id), slug: updated.slug },
                value: valueEventData(value),
                source: 'import',
              });
            }
          }
        }
        const reread = await findAttribute(environment.id, encodePublicId('atr', updated.id));
        return presentOne(reread);
      });
    }) satisfies OperationHandler<typeof attributeBulkUpsert>,

    bulkUpdate: (async (input, context) =>
      runBulk(input.items, input.error_policy, async (item) =>
        presentOne(await updateOne(item, context)),
      )) satisfies OperationHandler<typeof attributeBulkUpdate>,

    bulkDelete: (async (input, context) => {
      const deleted: string[] = [];
      const blocked: { id: string; code: string }[] = [];
      const environment = environmentOf(context);
      for (const ref of input.ids) {
        try {
          if (!input.confirm) {
            // A preview: report what a confirmed call could not delete.
            const row = await findAttribute(environment.id, ref);
            if (row.assigned_type_count > 0) throw new ApiError({ code: 'DEPENDENCY' });
            continue;
          }
          const result = await db.transaction(() => deleteOne(ref, { confirm: true }, context));
          if (result.deleted) deleted.push(ref);
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          blocked.push({ id: ref, code: error.items[0]?.code ?? 'INVALID' });
        }
      }
      return { deleted_ids: deleted, blocked };
    }) satisfies OperationHandler<typeof attributeBulkDelete>,

    translate: (async (input, context) => translateOne(input, context)) satisfies OperationHandler<
      typeof attributeTranslate
    >,

    bulkTranslate: (async (input, context) =>
      runBulk(input.items, 'reject_failed_rows', (item) =>
        translateOne(item, context),
      )) satisfies OperationHandler<typeof attributeBulkTranslate>,
  };
}
