import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  resolveList,
  warehouseError,
  type ListSpec,
  type Predicate,
  type Warehouse,
  type warehouseApplyHolidayTemplate,
  type warehouseBulkDelete,
  type warehouseCreate,
  type warehouseDelete,
  type warehouseGeocode,
  type warehouseGet,
  type warehouseList,
  type warehouseSetActive,
  type warehouseTranslate,
  type warehouseUpdate,
} from '@commerce/contracts';
import { and, db, eq, newId, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { freeSlug, slugBase } from '../attributes/rules.js';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../attributes/support.js';
import { checkName, checkSlug } from '../categories/rules.js';
import {
  addWarehouses,
  emitWarehousesChanged,
  findChannelRow,
} from '../inventory/channel-assignment.js';
import { enqueueForWarehouse } from '../inventory/availability-queue.js';
import { releaseWarehouseReservations } from '../inventory/reservations.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import type { WarehouseBlocker, WarehouseDependencies } from './ports.js';
import {
  assertPickupReady,
  checkCutoff,
  checkEmail,
  checkHolidays,
  checkOpeningHours,
  checkTimezone,
  holidayTemplate,
  normalizeBusinessDays,
  normalizePhone,
  textOrNull,
  type OpeningHours,
} from './rules.js';

// F10 §5.1, §5.2, §6.1, §9.2 warehouses (slice F10.1): CRUD, activation, soft delete with
// blockers, translations, holiday templates, geocoding.

type WarehouseRow = schema.WarehouseRow;
type Insert = typeof schema.warehouse.$inferInsert;
type CreateInput = Parameters<OperationHandler<typeof warehouseCreate>>[0];
type UpdateInput = Parameters<OperationHandler<typeof warehouseUpdate>>[0];
type TranslateInput = Parameters<OperationHandler<typeof warehouseTranslate>>[0];

const whId = (id: string) => encodePublicId('wh', id);

export const WAREHOUSE_CHANGE_FIELDS = [
  'name',
  'slug',
  'description',
  'address',
  'latitude',
  'longitude',
  'email',
  'phone',
  'is_active',
  'is_private',
  'is_shipping_enabled',
  'click_and_collect_option',
  'pickup_instructions',
  'pickup_ready_minutes',
  'pickup_hold_days',
  'opening_hours',
  'timezone',
  'fulfillment_cutoff_time',
  'processing_days',
  'business_days',
  'holidays',
  'external_reference',
  'metadata',
] as const;

const LIST_SPEC: ListSpec = {
  filters: {
    is_active: ['eq'],
    is_private: ['eq'],
    is_shipping_enabled: ['eq'],
    click_and_collect_option: ['eq', 'neq', 'in', 'nin'],
    country: ['eq', 'neq', 'in', 'nin'],
    name: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    slug: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    channel_id: ['eq', 'in'],
    has_stock_of_variant_id: ['eq'],
  },
  sortable: ['name', 'created_at', 'updated_at'],
  defaultSort: [{ field: 'name' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  name: sql`lower(name)`,
  created_at: sql`created_at`,
  updated_at: sql`updated_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'wh' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  is_active: { expr: sql`is_active`, type: 'boolean' },
  is_private: { expr: sql`is_private`, type: 'boolean' },
  is_shipping_enabled: { expr: sql`is_shipping_enabled`, type: 'boolean' },
  click_and_collect_option: { expr: sql`click_and_collect_option`, type: 'text' },
  country: { expr: sql`country`, type: 'text' },
  name: { expr: sql`name`, type: 'text' },
  slug: { expr: sql`slug`, type: 'text' },
  external_reference: { expr: sql`external_reference`, type: 'text' },
};

/** Filters that are subqueries (F10.2 `channel_id`, F10.3 `has_stock_of_variant_id`), not columns. */
const RELATION_FILTERS = {
  channel_id: { prefix: 'chn' },
  has_stock_of_variant_id: { prefix: 'var' },
} as const;
type RelationFilter = keyof typeof RELATION_FILTERS;

/**
 * Splits the relation filters (`eq`/`in` on `channel_id`, `has_stock_of_variant_id`) off a list
 * predicate. They work as top-level conditions (alone or inside an `and`).
 */
function splitRelationFilters(predicate: Predicate | undefined): {
  rest: Predicate | undefined;
  relations: { field: RelationFilter; ids: string[] }[];
} {
  const relations: { field: RelationFilter; ids: string[] }[] = [];
  const take = (node: Predicate): Predicate | undefined => {
    if (node.kind === 'compare' && node.path in RELATION_FILTERS) {
      const field = node.path as RelationFilter;
      if (node.op !== 'eq' && node.op !== 'in')
        throw invalid(`filter.${node.path}`, 'operator_not_supported');
      const values = (Array.isArray(node.value) ? node.value : [node.value]).map((value) => {
        const text = String(value);
        const id =
          decodePublicId(RELATION_FILTERS[field].prefix, text) ??
          (/^[0-9a-f-]{36}$/i.test(text) ? text : undefined);
        if (id === undefined) throw invalid(`filter.${node.path}`, 'invalid_id');
        return id;
      });
      relations.push({ field, ids: values });
      return undefined;
    }
    if (node.kind === 'and') {
      const kept = node.items.map(take).filter((item): item is Predicate => item !== undefined);
      return kept.length === 0 ? undefined : { kind: 'and', items: kept };
    }
    if (
      JSON.stringify(node).includes('"path":"channel_id"') ||
      JSON.stringify(node).includes('"path":"has_stock_of_variant_id"')
    ) {
      throw invalid('filter', 'relation_filter_must_be_top_level');
    }
    return node;
  };
  const rest = predicate === undefined ? undefined : take(predicate);
  return { rest, relations };
}

function relationSql(relations: { field: RelationFilter; ids: string[] }[]) {
  return relations.map(({ field, ids }) => {
    const list = sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    return field === 'channel_id'
      ? sql`id in (select warehouse_id from channel_warehouse where channel_id in (${list}))`
      : sql`id in (select warehouse_id from stock where variant_id in (${list}) and quantity_on_hand > 0)`;
  });
}
const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

function uniqueViolation(error: unknown, field: string): unknown {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth += 1) {
    if ((current as { code?: unknown }).code === '23505') {
      return new ApiError({ code: 'UNIQUE', field });
    }
    current = (current as { cause?: unknown }).cause;
  }
  return error;
}

export function warehouseSourceHash(row: WarehouseRow): string {
  return JSON.stringify([row.name, row.pickup_instructions, row.opening_hours['note'] ?? null]);
}

/** `wh_…`, `slug:` or `ext:` → the live row (NOT_FOUND otherwise, also when soft-deleted). */
export async function findWarehouse(
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<WarehouseRow> {
  let where;
  if (ref.startsWith('slug:')) where = eq(schema.warehouse.slug, ref.slice(5));
  else if (ref.startsWith('ext:')) where = eq(schema.warehouse.external_reference, ref.slice(4));
  else {
    const id = decodePublicId('wh', ref);
    if (id === undefined) throw notFound(options.field);
    where = eq(schema.warehouse.id, id);
  }
  const query = db
    .select()
    .from(schema.warehouse)
    .where(
      and(
        eq(schema.warehouse.environment_id, environmentId),
        sql`${schema.warehouse.deleted_at} is null`,
        where,
      ),
    )
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field);
  return row;
}

export async function presentWarehouses(rows: readonly WarehouseRow[]): Promise<Warehouse[]> {
  if (rows.length === 0) return [];
  const translations = await db
    .select()
    .from(schema.warehouseTranslation)
    .where(
      sql`${schema.warehouseTranslation.warehouse_id} in (${sql.join(
        rows.map((row) => sql`${row.id}::uuid`),
        sql`, `,
      )})`,
    )
    .orderBy(schema.warehouseTranslation.locale);
  const byWarehouse = new Map<string, schema.WarehouseTranslationRow[]>();
  for (const row of translations) {
    const list = byWarehouse.get(row.warehouse_id) ?? [];
    list.push(row);
    byWarehouse.set(row.warehouse_id, list);
  }
  const ids = sql.join(
    rows.map((row) => sql`${row.id}::uuid`),
    sql`, `,
  );
  const assigned = await db.execute<{ warehouse_id: string; channel_id: string; sort: number }>(
    sql`select warehouse_id, channel_id, sort from channel_warehouse
      where warehouse_id in (${ids}) order by channel_id, sort`,
  );
  const channelsOf = new Map<string, { id: string; sort: number }[]>();
  for (const entry of assigned.rows) {
    const list = channelsOf.get(entry.warehouse_id) ?? [];
    list.push({ id: encodePublicId('chn', entry.channel_id), sort: entry.sort });
    channelsOf.set(entry.warehouse_id, list);
  }
  // F10.3: Σ over the stock rows of live variants (BR-F10-06: hidden once the variant is deleted).
  const summaries = await db.execute<{
    warehouse_id: string;
    sku_count: string;
    units_on_hand: string;
    units_allocated: string;
  }>(sql`select s.warehouse_id, count(*)::text as sku_count,
      coalesce(sum(s.quantity_on_hand), 0)::text as units_on_hand,
      coalesce(sum(s.quantity_allocated), 0)::text as units_allocated
    from stock s join product_variant v on v.id = s.variant_id and v.deleted_at is null
    where s.warehouse_id in (${ids}) group by s.warehouse_id`);
  const summaryOf = new Map(summaries.rows.map((entry) => [entry.warehouse_id, entry]));
  const number = (value: string | null) => (value === null ? null : Number(value));
  return rows.map((row) => ({
    id: whId(row.id),
    name: row.name,
    slug: row.slug,
    description: row.description,
    address: row.address,
    country: row.country,
    country_area: row.country_area,
    postal_code: row.postal_code,
    latitude: number(row.latitude),
    longitude: number(row.longitude),
    email: row.email,
    phone: row.phone,
    is_active: row.is_active,
    is_private: row.is_private,
    is_shipping_enabled: row.is_shipping_enabled,
    click_and_collect_option: row.click_and_collect_option,
    pickup_instructions: row.pickup_instructions,
    pickup_ready_minutes: row.pickup_ready_minutes,
    pickup_hold_days: row.pickup_hold_days,
    opening_hours: row.opening_hours,
    timezone: row.timezone,
    fulfillment_cutoff_time: row.fulfillment_cutoff_time?.slice(0, 5) ?? null,
    processing_days: row.processing_days,
    business_days: row.business_days,
    holidays: row.holidays,
    external_reference: row.external_reference,
    translations: (byWarehouse.get(row.id) ?? []).map((t) => ({
      locale: t.locale,
      name: t.name,
      pickup_instructions: t.pickup_instructions,
      opening_hours_note: t.opening_hours_note,
      translated_by: t.translated_by,
      status: t.status,
      is_outdated: t.source_hash !== warehouseSourceHash(row),
    })),
    channels: channelsOf.get(row.id) ?? [],
    // BR-F10-07a needs F17 shipping zones; no warnings until they exist.
    readiness: { warnings: [] },
    stock_summary: {
      sku_count: Number(summaryOf.get(row.id)?.sku_count ?? 0),
      units_on_hand: Number(summaryOf.get(row.id)?.units_on_hand ?? 0),
      units_allocated: Number(summaryOf.get(row.id)?.units_allocated ?? 0),
    },
    metadata: row.metadata,
    private_metadata: row.private_metadata,
    version: row.version,
    deleted_at: row.deleted_at ? new Date(row.deleted_at).toISOString() : null,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  }));
}

/** The event payload: the admin shape without private metadata, readiness and stock summary. */
async function snapshotOf(row: WarehouseRow) {
  const [presented] = await presentWarehouses([row]);
  if (!presented) throw new ApiError({ code: 'INTERNAL' });
  /* eslint-disable @typescript-eslint/no-unused-vars -- these three are left out of events */
  const {
    private_metadata: _p,
    readiness: _r,
    stock_summary: _s,
    channels: _c,
    ...rest
  } = presented;
  /* eslint-enable @typescript-eslint/no-unused-vars -- end of the block above */
  return rest;
}

const PRECISION = 1_000_000;
const coordinate = (value: number) => String(Math.round(value * PRECISION) / PRECISION);

export function warehouseHandlers(deps: WarehouseDependencies) {
  async function taken(
    column: 'slug' | 'external_reference' | 'name',
    environmentId: string,
    value: string,
    ignoreId?: string,
  ) {
    const lhs = column === 'name' ? sql`lower(name)` : sql.raw(column);
    const rhs = column === 'name' ? sql`lower(${value})` : sql`${value}`;
    const rows = await db.execute(sql`select 1 from warehouse
      where environment_id = ${environmentId} and deleted_at is null and ${lhs} = ${rhs}
        ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }

  /** Cleans the address VO; `country` must be a known country (F10 §5.1). */
  async function cleanAddress(raw: Record<string, unknown>) {
    const text = (key: string, max: number, required: boolean) => {
      const value = raw[key];
      const clean = typeof value === 'string' ? value.normalize('NFC').trim() : '';
      if (clean === '') {
        if (required) throw invalid(`address.${key}`, 'required');
        return undefined;
      }
      if (clean.length > max) throw invalid(`address.${key}`, 'too_long');
      return clean;
    };
    const country = (text('country', 2, true) ?? '').toUpperCase();
    if (!/^[A-Z]{2}$/.test(country) || !(await deps.references.countryExists(country))) {
      throw invalid('address.country', 'unknown_country');
    }
    const postal = text('postal_code', 20, false);
    if (postal !== undefined && !/^[A-Za-z0-9][A-Za-z0-9 -]{0,19}$/.test(postal)) {
      throw invalid('address.postal_code', 'invalid_postal_code');
    }
    const entries: [string, string | undefined][] = [
      ['street_address_1', text('street_address_1', 256, true)],
      ['street_address_2', text('street_address_2', 256, false)],
      ['city', text('city', 256, true)],
      ['city_area', text('city_area', 128, false)],
      ['postal_code', postal],
      ['country', country],
      ['country_area', text('country_area', 128, false)],
    ];
    return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
  }

  /** The columns an input sets, validated against the row it changes (BR-F10-02, -03, -05, -07). */
  async function fieldColumns(
    input: CreateInput | UpdateInput,
    current: WarehouseRow | undefined,
    environmentId: string,
  ): Promise<Partial<Insert>> {
    const out: Partial<Insert> = {};
    if (input.description !== undefined) {
      const description = textOrNull(input.description);
      if (description !== null && description.length > 2000) {
        throw invalid('description', 'too_long');
      }
      out.description = description;
    }
    if (input.address !== undefined) out.address = await cleanAddress(input.address);
    if (input.latitude !== undefined)
      out.latitude = input.latitude === null ? null : coordinate(input.latitude);
    if (input.longitude !== undefined)
      out.longitude = input.longitude === null ? null : coordinate(input.longitude);
    const latitude = out.latitude === undefined ? (current?.latitude ?? null) : out.latitude;
    const longitude = out.longitude === undefined ? (current?.longitude ?? null) : out.longitude;
    if ((latitude === null) !== (longitude === null)) {
      throw invalid(latitude === null ? 'latitude' : 'longitude', 'coordinates_pair');
    }
    if (input.email !== undefined) {
      out.email = input.email === null ? null : checkEmail(input.email);
    }
    if (input.phone !== undefined) {
      out.phone = input.phone === null ? null : normalizePhone(input.phone);
    }
    if (input.is_active !== undefined) out.is_active = input.is_active;
    if (input.is_private !== undefined) out.is_private = input.is_private;
    if (input.is_shipping_enabled !== undefined)
      out.is_shipping_enabled = input.is_shipping_enabled;
    if (input.click_and_collect_option !== undefined) {
      out.click_and_collect_option = input.click_and_collect_option;
    }
    if (input.pickup_instructions !== undefined) {
      out.pickup_instructions = textOrNull(input.pickup_instructions);
    }
    if (input.pickup_ready_minutes !== undefined) {
      out.pickup_ready_minutes = input.pickup_ready_minutes;
    }
    if (input.pickup_hold_days !== undefined) out.pickup_hold_days = input.pickup_hold_days;
    let hours: OpeningHours | undefined;
    if (input.opening_hours !== undefined) {
      hours = checkOpeningHours(input.opening_hours);
      out.opening_hours = hours;
    }
    if (input.timezone !== undefined) out.timezone = checkTimezone(input.timezone);
    if (input.fulfillment_cutoff_time !== undefined) {
      out.fulfillment_cutoff_time =
        input.fulfillment_cutoff_time === null ? null : checkCutoff(input.fulfillment_cutoff_time);
    }
    if (input.processing_days !== undefined) out.processing_days = input.processing_days;
    if (input.business_days !== undefined) {
      out.business_days = normalizeBusinessDays(input.business_days);
    }
    if (input.holidays !== undefined) {
      out.holidays = checkHolidays(input.holidays);
    }
    if (input.external_reference !== undefined) {
      const reference = textOrNull(input.external_reference);
      if (reference !== null && reference.length > 255)
        throw invalid('external_reference', 'too_long');
      if (
        reference !== null &&
        reference !== current?.external_reference &&
        (await taken('external_reference', environmentId, reference, current?.id))
      ) {
        throw new ApiError({ code: 'UNIQUE', field: 'external_reference' });
      }
      out.external_reference = reference;
    }
    if (input.metadata !== undefined) out.metadata = input.metadata;
    if (input.private_metadata !== undefined) out.private_metadata = input.private_metadata;

    // Cross-field rules on the resulting row.
    const isPrivate = out.is_private ?? current?.is_private ?? false;
    const option = out.click_and_collect_option ?? current?.click_and_collect_option ?? 'disabled';
    if (isPrivate && option !== 'disabled') {
      throw invalid(
        input.click_and_collect_option !== undefined ? 'click_and_collect_option' : 'is_private',
        'private_warehouse_no_pickup',
      );
    }
    assertPickupReady({
      option,
      address: out.address ?? current?.address ?? {},
      latitude: latitude === null ? null : Number(latitude),
      longitude: longitude === null ? null : Number(longitude),
      openingHours: hours ?? current?.opening_hours ?? {},
    });
    return out;
  }

  async function writeTranslation(
    environmentId: string,
    row: WarehouseRow,
    input: Pick<
      TranslateInput,
      'locale' | 'name' | 'pickup_instructions' | 'opening_hours_note' | 'translated_by' | 'status'
    >,
    field = '',
  ): Promise<void> {
    if (!(await deps.locales.isTranslatable(input.locale))) {
      throw invalid(`${field}locale`, 'locale_not_enabled');
    }
    const values: Partial<typeof schema.warehouseTranslation.$inferInsert> = {};
    if (input.name !== undefined)
      values.name = input.name === null ? null : checkName(input.name, `${field}name`);
    if (input.pickup_instructions !== undefined) {
      values.pickup_instructions = textOrNull(input.pickup_instructions);
    }
    if (input.opening_hours_note !== undefined) {
      values.opening_hours_note = textOrNull(input.opening_hours_note);
    }
    const written = {
      ...values,
      ...(input.status === undefined ? {} : { status: input.status }),
      ...(input.translated_by === undefined ? {} : { translated_by: input.translated_by }),
      source_hash: warehouseSourceHash(row),
      updated_at: new Date(),
    };
    await db
      .insert(schema.warehouseTranslation)
      .values({
        environment_id: environmentId,
        warehouse_id: row.id,
        locale: input.locale,
        ...written,
      })
      .onConflictDoUpdate({
        target: [schema.warehouseTranslation.warehouse_id, schema.warehouseTranslation.locale],
        set: written,
      });
  }

  async function createOne(input: CreateInput, context: OperationContext): Promise<WarehouseRow> {
    const environment = environmentOf(context);
    const name = checkName(input.name);
    if (await taken('name', environment.id, name)) {
      throw new ApiError({ code: 'UNIQUE', field: 'name' });
    }
    let slug: string;
    if (input.slug !== undefined) {
      checkSlug(input.slug);
      if (await taken('slug', environment.id, input.slug)) {
        throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      }
      slug = input.slug;
    } else {
      slug = await freeSlug(slugBase(name, 'warehouse'), (candidate) =>
        taken('slug', environment.id, candidate),
      );
    }
    const fields = await fieldColumns(input, undefined, environment.id);
    const timezone = fields.timezone ?? (await deps.references.storeTimezone(environment.id));
    let row: WarehouseRow | undefined;
    try {
      [row] = await db
        .insert(schema.warehouse)
        .values({
          ...fields,
          address: fields.address ?? {},
          id: newId(),
          environment_id: environment.id,
          name,
          slug,
          timezone,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          ...actorColumns(context),
        })
        .returning();
    } catch (error) {
      throw uniqueViolation(error, 'name');
    }
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    const seen = new Set<string>();
    for (const [index, translation] of (input.translations ?? []).entries()) {
      const field = `translations[${String(index)}].`;
      if (seen.has(translation.locale)) throw invalid(`${field}locale`, 'duplicate');
      seen.add(translation.locale);
      await writeTranslation(environment.id, row, translation, field);
    }
    // F10.2: `channel_ids[]` appends the warehouse last in each channel (needs `channels:write`).
    if ((input.channel_ids ?? []).length > 0) {
      if (!context.principal.permissions.has('channels:write')) {
        throw new ApiError({
          code: 'PERMISSION_DENIED',
          details: { required: ['channels:write'] },
        });
      }
      for (const [index, ref] of (input.channel_ids ?? []).entries()) {
        const channel = await findChannelRow(ref, `channel_ids[${String(index)}]`, true);
        const result = await addWarehouses(channel, [row.id], undefined, context.principal.actor);
        if (result.changed) await emitWarehousesChanged(context, channel);
      }
    }
    await writeAudit(deps.audit, context, {
      operation: 'warehouse.create',
      action: 'create',
      resource: { type: 'warehouse', id: row.id, display: row.name },
      after: row,
    });
    await emit(context, 'warehouse.created', row.id, await snapshotOf(row));
    return row;
  }

  async function updateRow(
    current: WarehouseRow,
    changes: Partial<Insert>,
    context: OperationContext,
    operation: string,
    extraChanges: Record<string, [unknown, unknown]> = {},
  ): Promise<WarehouseRow> {
    let updated: WarehouseRow | undefined;
    try {
      [updated] = await db
        .update(schema.warehouse)
        .set({
          ...changes,
          version: sql`${schema.warehouse.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.warehouse.id, current.id))
        .returning();
    } catch (error) {
      throw uniqueViolation(error, 'name');
    }
    if (!updated) throw notFound();
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'warehouse', id: updated.id, display: updated.name },
      before: current,
      after: updated,
    });
    const diff = { ...diffFields(current, updated, WAREHOUSE_CHANGE_FIELDS), ...extraChanges };
    if (Object.keys(diff).length > 0) {
      await emit(context, 'warehouse.updated', updated.id, await snapshotOf(updated), diff);
    }
    if (
      updated.is_active !== current.is_active ||
      updated.is_shipping_enabled !== current.is_shipping_enabled ||
      updated.is_private !== current.is_private ||
      updated.click_and_collect_option !== current.click_and_collect_option
    ) {
      // F10.5 §8.12: availability in the channels the warehouse serves changes with it.
      await enqueueForWarehouse(updated.id);
    }
    // F10.6 BR-F10-04 (b): an inactive warehouse holds no checkout reservation.
    if (current.is_active && !updated.is_active) await releaseWarehouseReservations(updated.id);
    return updated;
  }

  async function deleteOne(row: WarehouseRow, context: OperationContext): Promise<void> {
    const blockers = await deps.blockers.find(row.id);
    if (blockers.length > 0) {
      throw new ApiError({ code: 'DEPENDENCY', details: { blockers } });
    }
    await db
      .update(schema.warehouse)
      .set({
        deleted_at: new Date(),
        version: sql`${schema.warehouse.version} + 1`,
        ...actorColumns(context),
      })
      .where(eq(schema.warehouse.id, row.id));
    await enqueueForWarehouse(row.id);
    await writeAudit(deps.audit, context, {
      operation: 'warehouse.delete',
      action: 'delete',
      resource: { type: 'warehouse', id: row.id, display: row.name },
      before: row,
    });
    await emit(context, 'warehouse.deleted', row.id, {
      id: whId(row.id),
      name: row.name,
      external_reference: row.external_reference,
    });
  }

  const present = async (row: WarehouseRow) => (await presentWarehouses([row]))[0] as Warehouse;

  return {
    create: (async (input, context) =>
      present(await createOne(input, context))) satisfies OperationHandler<typeof warehouseCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findWarehouse(environment.id, input.id, { lock: true, field: 'id' });
      if (input.expected_version !== undefined) {
        assertExpectedVersion(current.version, input.expected_version);
      }
      const changes = await fieldColumns(input, current, environment.id);
      if (input.name !== undefined) {
        const name = checkName(input.name);
        if (
          name.toLowerCase() !== current.name.toLowerCase() &&
          (await taken('name', environment.id, name, current.id))
        ) {
          throw new ApiError({ code: 'UNIQUE', field: 'name' });
        }
        changes.name = name;
      }
      if (input.slug !== undefined && input.slug !== current.slug) {
        checkSlug(input.slug);
        if (await taken('slug', environment.id, input.slug, current.id)) {
          throw new ApiError({ code: 'UNIQUE', field: 'slug' });
        }
        changes.slug = input.slug;
      }
      return present(await updateRow(current, changes, context, 'warehouse.update'));
    }) satisfies OperationHandler<typeof warehouseUpdate>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      return present(await findWarehouse(environment.id, input.id, { field: 'id' }));
    }) satisfies OperationHandler<typeof warehouseGet>,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'warehouse.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const like = list.search ? `%${escapeLike(list.search)}%` : undefined;
      const search = like
        ? sql`(name ilike ${like} or slug ilike ${like} or external_reference ilike ${like}
            or address->>'city' ilike ${like})`
        : sql`true`;
      const split = splitRelationFilters(list.filter);
      const base = sql`environment_id = ${environment.id} and deleted_at is null
        and ${predicateToSql(split.rest, FILTER_COLUMNS)} and ${search}
        ${sql.join(
          relationSql(split.relations).map((condition) => sql`and ${condition}`),
          sql` `,
        )}`;
      const found = await db.execute<WarehouseRow & { name_key: string }>(sql`
        select *, lower(name) as name_key from warehouse
        where ${base} and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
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
          sql`select count(*)::text as n from warehouse where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const dated = page.items.map((row) => ({
        ...row,
        created_at: new Date(row.created_at),
        updated_at: new Date(row.updated_at),
        deleted_at: null,
      }));
      return {
        items: await presentWarehouses(dated),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof warehouseList>,

    setActive: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findWarehouse(environment.id, input.id, { lock: true, field: 'id' });
      if (current.is_active === input.is_active) return present(current);
      return present(
        await updateRow(current, { is_active: input.is_active }, context, 'warehouse.set_active'),
      );
    }) satisfies OperationHandler<typeof warehouseSetActive>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await findWarehouse(environment.id, input.id, { lock: true, field: 'id' });
      await deleteOne(row, context);
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof warehouseDelete>,

    bulkDelete: (async (input, context) => {
      const environment = environmentOf(context);
      const results: {
        id: string;
        deleted: boolean;
        error?: { code: string; blockers?: { type: string; count?: number; ids?: string[] }[] };
      }[] = [];
      for (const ref of input.ids) {
        try {
          const row = await findWarehouse(environment.id, ref, { lock: true, field: 'ids' });
          await deleteOne(row, context);
          results.push({ id: ref, deleted: true });
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          const first = error.items[0];
          const blockers = (first?.details as { blockers?: WarehouseBlocker[] } | undefined)
            ?.blockers;
          results.push({
            id: ref,
            deleted: false,
            error: { code: first?.code ?? 'INTERNAL', ...(blockers ? { blockers } : {}) },
          });
        }
      }
      return { results };
    }) satisfies OperationHandler<typeof warehouseBulkDelete>,

    translate: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findWarehouse(environment.id, input.id, { lock: true, field: 'id' });
      await writeTranslation(environment.id, current, input);
      const touched = await updateRow(current, {}, context, 'warehouse.translate', {
        translations: [null, [input.locale]],
      });
      return present(touched);
    }) satisfies OperationHandler<typeof warehouseTranslate>,

    applyHolidayTemplate: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findWarehouse(environment.id, input.id, { lock: true, field: 'id' });
      const template = holidayTemplate(input.country, input.year);
      if (!template) throw notFound('country');
      const existing = checkHolidays(current.holidays);
      const dates = new Set(existing.flatMap((h) => ('date' in h ? [h.date] : [])));
      const merged = [
        ...existing,
        ...template.filter((h) => !dates.has((h as { date: string }).date)),
      ];
      if (merged.length > 400) throw invalid('holidays', 'too_many');
      return present(
        await updateRow(current, { holidays: merged }, context, 'warehouse.apply_holiday_template'),
      );
    }) satisfies OperationHandler<typeof warehouseApplyHolidayTemplate>,

    geocode: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findWarehouse(environment.id, input.id, { lock: true, field: 'id' });
      const found = await deps.geocoder.geocode(current.address);
      if (!found) throw warehouseError('INTEGRATION_UNAVAILABLE');
      await updateRow(
        current,
        { latitude: coordinate(found.latitude), longitude: coordinate(found.longitude) },
        context,
        'warehouse.geocode',
      );
      return found;
    }) satisfies OperationHandler<typeof warehouseGeocode>,
  };
}

export type WarehouseHandlers = ReturnType<typeof warehouseHandlers>;
