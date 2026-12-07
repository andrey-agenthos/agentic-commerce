import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  resolveList,
  shippingError,
  type ListSpec,
  type Predicate,
  type ShippingZone,
  type shippingZoneAssignChannels,
  type shippingZoneAssignWarehouses,
  type shippingZoneCoverageCheck,
  type shippingZoneCreate,
  type shippingZoneDelete,
  type shippingZoneDuplicate,
  type shippingZoneGet,
  type shippingZoneList,
  type shippingZoneUnassignChannels,
  type shippingZoneUnassignWarehouses,
  type shippingZoneUpdate,
  MAX_ZONES_PER_ENVIRONMENT,
} from '@commerce/contracts';
import { and, db, eq, newId, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { channelCountryCodes, loadChannelZones, resolveZonesCovering } from './coverage.js';
import type { ShippingDependencies } from './ports.js';
import { methodSummaries, copyZoneMethods } from './zone-methods.js';
import {
  cleanCountries,
  findOverlap,
  overlapError,
  specificityOf,
  type CleanCountry,
  type CountryInput,
  type ZoneWarning,
} from './zone-rules.js';

// F17 §5.1–5.4, §6.1, §9.2 shipping zones (slice F17.1): CRUD, countries, warehouses, channels,
// overlap and default-zone rules, coverage report.

type ZoneRow = schema.ShippingZoneRow;
type CreateInput = Parameters<OperationHandler<typeof shippingZoneCreate>>[0];
type UpdateInput = Parameters<OperationHandler<typeof shippingZoneUpdate>>[0];

const shzId = (id: string) => encodePublicId('shz', id);
const whId = (id: string) => encodePublicId('wh', id);
const chnId = (id: string) => encodePublicId('chn', id);

export const ZONE_CHANGE_FIELDS = [
  'name',
  'description',
  'is_default',
  'is_active',
  'external_reference',
  'metadata',
] as const;

const LIST_SPEC: ListSpec = {
  filters: {
    is_default: ['eq'],
    is_active: ['eq'],
    name: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    channel_id: ['eq', 'in'],
    warehouse_id: ['eq', 'in'],
    country: ['eq', 'in'],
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
  id: { expr: sql`id`, type: 'uuid', prefix: 'shz' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  is_default: { expr: sql`is_default`, type: 'boolean' },
  is_active: { expr: sql`is_active`, type: 'boolean' },
  name: { expr: sql`name`, type: 'text' },
  external_reference: { expr: sql`external_reference`, type: 'text' },
};

const RELATION_FILTERS = {
  channel_id: { prefix: 'chn' },
  warehouse_id: { prefix: 'wh' },
  country: { prefix: undefined },
} as const;
type RelationFilter = keyof typeof RELATION_FILTERS;

/** Splits the relation filters (`eq`/`in` on channel_id, warehouse_id, country) off a predicate. */
function splitRelationFilters(predicate: Predicate | undefined): {
  rest: Predicate | undefined;
  relations: { field: RelationFilter; values: string[] }[];
} {
  const relations: { field: RelationFilter; values: string[] }[] = [];
  const take = (node: Predicate): Predicate | undefined => {
    if (node.kind === 'compare' && node.path in RELATION_FILTERS) {
      const field = node.path as RelationFilter;
      if (node.op !== 'eq' && node.op !== 'in')
        throw invalid(`filter.${node.path}`, 'operator_not_supported');
      const prefix = RELATION_FILTERS[field].prefix;
      const values = (Array.isArray(node.value) ? node.value : [node.value]).map((value) => {
        const text = String(value);
        if (prefix === undefined) {
          if (!/^[A-Za-z]{2}$/.test(text)) throw invalid(`filter.${node.path}`, 'invalid_country');
          return text.toUpperCase();
        }
        const id =
          decodePublicId(prefix, text) ?? (/^[0-9a-f-]{36}$/i.test(text) ? text : undefined);
        if (id === undefined) throw invalid(`filter.${node.path}`, 'invalid_id');
        return id;
      });
      relations.push({ field, values });
      return undefined;
    }
    if (node.kind === 'and') {
      const kept = node.items.map(take).filter((item): item is Predicate => item !== undefined);
      return kept.length === 0 ? undefined : { kind: 'and', items: kept };
    }
    if (/"path":"(channel_id|warehouse_id|country)"/.test(JSON.stringify(node))) {
      throw invalid('filter', 'relation_filter_must_be_top_level');
    }
    return node;
  };
  return { rest: predicate === undefined ? undefined : take(predicate), relations };
}

function relationSql(relations: { field: RelationFilter; values: string[] }[]) {
  return relations.map(({ field, values }) => {
    const list = sql.join(
      values.map((value) => (field === 'country' ? sql`${value}` : sql`${value}::uuid`)),
      sql`, `,
    );
    if (field === 'channel_id')
      return sql`id in (select shipping_zone_id from shipping_zone_channel where channel_id in (${list}))`;
    if (field === 'warehouse_id')
      return sql`id in (select shipping_zone_id from shipping_zone_warehouse where warehouse_id in (${list}))`;
    return sql`id in (select shipping_zone_id from shipping_zone_country where country in (${list}))`;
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

const idList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/** `shz_…` or `ext:` → the zone row (NOT_FOUND otherwise). */
export async function findZone(
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<ZoneRow> {
  let where;
  if (ref.startsWith('ext:')) where = eq(schema.shippingZone.external_reference, ref.slice(4));
  else {
    const id = decodePublicId('shz', ref);
    if (id === undefined) throw notFound(options.field);
    where = eq(schema.shippingZone.id, id);
  }
  const query = db
    .select()
    .from(schema.shippingZone)
    .where(and(eq(schema.shippingZone.environment_id, environmentId), where))
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field);
  return row;
}

/** The countries of zones, as clean rows. */
async function countriesOf(zoneIds: readonly string[]): Promise<Map<string, CleanCountry[]>> {
  const out = new Map<string, CleanCountry[]>();
  if (zoneIds.length === 0) return out;
  const rows = await db
    .select()
    .from(schema.shippingZoneCountry)
    .where(sql`${schema.shippingZoneCountry.shipping_zone_id} in (${idList(zoneIds)})`)
    .orderBy(schema.shippingZoneCountry.country);
  for (const row of rows) {
    const list = out.get(row.shipping_zone_id) ?? [];
    list.push({
      country: row.country,
      subdivision_codes: row.subdivision_codes,
      postal_include: row.postal_include,
      postal_exclude: row.postal_exclude,
    });
    out.set(row.shipping_zone_id, list);
  }
  return out;
}

export async function presentZones(rows: readonly ZoneRow[]): Promise<ShippingZone[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [countries, warehouses, channels, methods] = await Promise.all([
    countriesOf(ids),
    db.execute<{ shipping_zone_id: string; warehouse_id: string }>(
      sql`select shipping_zone_id, warehouse_id from shipping_zone_warehouse
        where shipping_zone_id in (${idList(ids)}) order by created_at, warehouse_id`,
    ),
    db.execute<{ shipping_zone_id: string; channel_id: string }>(
      sql`select shipping_zone_id, channel_id from shipping_zone_channel
        where shipping_zone_id in (${idList(ids)}) order by created_at, channel_id`,
    ),
    methodSummaries(ids),
  ]);
  const group = <T extends { shipping_zone_id: string }>(list: T[]) => {
    const map = new Map<string, T[]>();
    for (const entry of list) {
      const items = map.get(entry.shipping_zone_id) ?? [];
      items.push(entry);
      map.set(entry.shipping_zone_id, items);
    }
    return map;
  };
  const warehousesOf = group(warehouses.rows);
  const channelsOf = group(channels.rows);
  // Channel countries once per channel, for ZONE_COUNTRIES_NOT_IN_CHANNEL (BR-F17-03).
  const channelIds = [...new Set(channels.rows.map((entry) => entry.channel_id))];
  const countryByChannel = new Map<string, Set<string>>();
  for (const channelId of channelIds) {
    countryByChannel.set(channelId, await channelCountryCodes(channelId));
  }
  return rows.map((row) => {
    const own = countries.get(row.id) ?? [];
    const zoneChannels = channelsOf.get(row.id) ?? [];
    const warnings: ZoneWarning[] = [];
    if (!row.is_default) {
      for (const entry of zoneChannels) {
        const sold = countryByChannel.get(entry.channel_id) ?? new Set<string>();
        if (!own.some((country) => sold.has(country.country))) {
          warnings.push({
            code: 'ZONE_COUNTRIES_NOT_IN_CHANNEL',
            channel_id: chnId(entry.channel_id),
          });
        }
      }
    }
    if ((warehousesOf.get(row.id) ?? []).length === 0) warnings.push({ code: 'NO_WAREHOUSE' });
    const summary = methods.get(row.id) ?? [];
    return {
      id: shzId(row.id),
      name: row.name,
      description: row.description,
      is_default: row.is_default,
      is_active: row.is_active,
      external_reference: row.external_reference,
      countries: own.map((country) => ({ ...country, specificity: specificityOf(country) })),
      warehouse_ids: (warehousesOf.get(row.id) ?? []).map((entry) => whId(entry.warehouse_id)),
      channel_ids: zoneChannels.map((entry) => chnId(entry.channel_id)),
      method_count: summary.length,
      methods: summary,
      warnings,
      metadata: row.metadata,
      private_metadata: row.private_metadata,
      version: row.version,
      created_at: new Date(row.created_at).toISOString(),
      updated_at: new Date(row.updated_at).toISOString(),
    };
  });
}

async function snapshotOf(row: ZoneRow) {
  const [presented] = await presentZones([row]);
  if (!presented) throw new ApiError({ code: 'INTERNAL' });
  /* eslint-disable @typescript-eslint/no-unused-vars -- these three are left out of events */
  const { private_metadata: _p, warnings: _w, methods: _m, ...rest } = presented;
  /* eslint-enable @typescript-eslint/no-unused-vars -- end of the block above */
  return rest;
}

const countriesKey = (rows: readonly CleanCountry[]) =>
  rows
    .map((row) =>
      [
        row.country,
        row.subdivision_codes.join(','),
        row.postal_include.join(','),
        row.postal_exclude.join(','),
      ].join('|'),
    )
    .sort()
    .join(';');

/** Resolves raw ids of a list of `wh_…` / `chn_…` references; NOT_FOUND names the index. */
async function resolveIds(
  prefix: 'wh' | 'chn',
  refs: readonly string[],
  field: string,
): Promise<string[]> {
  const ids: string[] = [];
  for (const [index, ref] of refs.entries()) {
    const at = `${field}[${String(index)}]`;
    let id = decodePublicId(prefix, ref);
    if (id === undefined && prefix === 'chn') {
      const [bySlug] = await db
        .select({ id: schema.channel.id })
        .from(schema.channel)
        .where(sql`${schema.channel.slug} = ${ref}`)
        .limit(1);
      id = bySlug?.id;
    }
    if (id === undefined) throw notFound(at);
    const table = prefix === 'wh' ? sql`warehouse` : sql`channel`;
    const found = await db.execute<{ id: string }>(
      prefix === 'wh'
        ? sql`select id from warehouse where id = ${id} and deleted_at is null`
        : sql`select id from ${table} where id = ${id}`,
    );
    if (found.rows.length === 0) throw notFound(at);
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

export function zoneHandlers(deps: ShippingDependencies) {
  async function taken(
    column: 'external_reference' | 'name',
    environmentId: string,
    value: string,
    ignoreId?: string,
  ) {
    const lhs = column === 'name' ? sql`lower(name)` : sql.raw(column);
    const rhs = column === 'name' ? sql`lower(${value})` : sql`${value}`;
    const rows = await db.execute(sql`select 1 from shipping_zone
      where environment_id = ${environmentId} and ${lhs} = ${rhs}
        ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }

  function checkText(input: {
    name?: string | undefined;
    description?: string | null | undefined;
    external_reference?: string | null | undefined;
  }) {
    const out: { name?: string; description?: string | null; external_reference?: string | null } =
      {};
    if (input.name !== undefined) {
      const name = input.name.normalize('NFC').trim();
      if (name.length < 1 || name.length > 200) throw invalid('name', 'invalid_length');
      out.name = name;
    }
    if (input.description !== undefined) {
      const text = input.description === null ? '' : input.description.trim();
      if (text.length > 1000) throw invalid('description', 'too_long');
      out.description = text === '' ? null : text;
    }
    if (input.external_reference !== undefined) {
      const text = input.external_reference === null ? '' : input.external_reference.trim();
      if (text.length > 255) throw invalid('external_reference', 'too_long');
      out.external_reference = text === '' ? null : text;
    }
    return out;
  }

  async function writeCountries(
    environmentId: string,
    zoneId: string,
    rows: readonly CleanCountry[],
  ): Promise<void> {
    await db.execute(sql`delete from shipping_zone_country where shipping_zone_id = ${zoneId}`);
    for (const row of rows) {
      await db.insert(schema.shippingZoneCountry).values({
        environment_id: environmentId,
        shipping_zone_id: zoneId,
        ...row,
      });
    }
  }

  /** BR-F17-02, BR-F17-04: the zone must not clash with another active zone of any given channel. */
  async function assertChannelRules(zone: ZoneRow, channelIds: readonly string[]): Promise<void> {
    if (!zone.is_active || channelIds.length === 0) return;
    const mine = (await countriesOf([zone.id])).get(zone.id) ?? [];
    for (const channelId of channelIds) {
      const others = (await loadChannelZones(channelId)).filter((other) => other.id !== zone.id);
      if (zone.is_default) {
        const clash = others.find((other) => other.is_default);
        if (clash) {
          throw shippingError('DEFAULT_ZONE_CONFLICT', 'channel_ids', {
            channel_id: chnId(channelId),
            other_zone_id: shzId(clash.id),
          });
        }
        continue;
      }
      const found = findOverlap(
        mine,
        others.filter((other) => !other.is_default),
      );
      if (found) throw overlapError(found, channelId);
    }
  }

  async function zoneChannelIds(zoneId: string): Promise<string[]> {
    const rows = await db.execute<{ channel_id: string }>(
      sql`select channel_id from shipping_zone_channel where shipping_zone_id = ${zoneId}`,
    );
    return rows.rows.map((row) => row.channel_id);
  }

  function requireChannelsWrite(context: OperationContext): void {
    if (!context.principal.permissions.has('channels:write')) {
      throw new ApiError({ code: 'PERMISSION_DENIED', details: { required: ['channels:write'] } });
    }
  }

  async function addLinks(
    table: 'warehouse' | 'channel',
    environmentId: string,
    zoneId: string,
    ids: readonly string[],
  ): Promise<string[]> {
    const added: string[] = [];
    for (const id of ids) {
      const result =
        table === 'warehouse'
          ? await db
              .insert(schema.shippingZoneWarehouse)
              .values({ environment_id: environmentId, shipping_zone_id: zoneId, warehouse_id: id })
              .onConflictDoNothing()
              .returning()
          : await db
              .insert(schema.shippingZoneChannel)
              .values({ environment_id: environmentId, shipping_zone_id: zoneId, channel_id: id })
              .onConflictDoNothing()
              .returning();
      if (result.length > 0) added.push(id);
    }
    return added;
  }

  async function bump(zone: ZoneRow, context: OperationContext): Promise<ZoneRow> {
    const [updated] = await db
      .update(schema.shippingZone)
      .set({
        version: sql`${schema.shippingZone.version} + 1`,
        updated_at: new Date(),
        ...actorColumns(context),
      })
      .where(eq(schema.shippingZone.id, zone.id))
      .returning();
    if (!updated) throw notFound();
    return updated;
  }

  async function emitLinks(
    context: OperationContext,
    type: 'shipping.zone.warehouses_changed' | 'shipping.zone.channels_changed',
    zone: ZoneRow,
  ) {
    const rows =
      type === 'shipping.zone.warehouses_changed'
        ? (
            await db.execute<{ id: string }>(
              sql`select warehouse_id as id from shipping_zone_warehouse where shipping_zone_id = ${zone.id} order by warehouse_id`,
            )
          ).rows.map((row) => whId(row.id))
        : (
            await db.execute<{ id: string }>(
              sql`select channel_id as id from shipping_zone_channel where shipping_zone_id = ${zone.id} order by channel_id`,
            )
          ).rows.map((row) => chnId(row.id));
    await emit(
      context,
      type,
      zone.id,
      type === 'shipping.zone.warehouses_changed'
        ? { zone_id: shzId(zone.id), warehouse_ids: rows }
        : { zone_id: shzId(zone.id), channel_ids: rows },
    );
  }

  async function createOne(input: CreateInput, context: OperationContext): Promise<ZoneRow> {
    const environment = environmentOf(context);
    const text = checkText(input);
    if (text.name === undefined) throw invalid('name', 'required');
    const isDefault = input.is_default ?? false;
    const countryRows = await cleanCountries(input.countries ?? [], deps.references);
    if (isDefault && countryRows.length > 0)
      throw invalid('countries', 'default_zone_has_no_countries');
    if (!isDefault && countryRows.length === 0) throw invalid('countries', 'countries_required');
    if (await taken('name', environment.id, text.name)) {
      throw new ApiError({ code: 'UNIQUE', field: 'name' });
    }
    if (
      text.external_reference &&
      (await taken('external_reference', environment.id, text.external_reference))
    ) {
      throw new ApiError({ code: 'UNIQUE', field: 'external_reference' });
    }
    const count = await db.execute<{ n: string }>(
      sql`select count(*)::text as n from shipping_zone where environment_id = ${environment.id}`,
    );
    if (Number(count.rows[0]?.n ?? 0) >= MAX_ZONES_PER_ENVIRONMENT) {
      throw invalid('name', 'zone_limit', { max: MAX_ZONES_PER_ENVIRONMENT });
    }
    const channelIds = await resolveIds('chn', input.channel_ids ?? [], 'channel_ids');
    if (channelIds.length > 0) requireChannelsWrite(context);
    const warehouseIds = await resolveIds('wh', input.warehouse_ids ?? [], 'warehouse_ids');
    let row: ZoneRow | undefined;
    try {
      [row] = await db
        .insert(schema.shippingZone)
        .values({
          id: newId(),
          environment_id: environment.id,
          name: text.name,
          description: text.description ?? null,
          is_default: isDefault,
          is_active: input.is_active ?? true,
          external_reference: text.external_reference ?? null,
          ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
          ...(input.private_metadata === undefined
            ? {}
            : { private_metadata: input.private_metadata }),
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          ...actorColumns(context),
        })
        .returning();
    } catch (error) {
      throw uniqueViolation(error, 'name');
    }
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    await writeCountries(environment.id, row.id, countryRows);
    await addLinks('warehouse', environment.id, row.id, warehouseIds);
    await addLinks('channel', environment.id, row.id, channelIds);
    await assertChannelRules(row, channelIds);
    await writeAudit(deps.audit, context, {
      operation: 'shipping_zone.create',
      action: 'create',
      resource: { type: 'shipping_zone', id: row.id, display: row.name },
      after: {
        ...row,
        countries: countryRows,
        warehouse_ids: warehouseIds,
        channel_ids: channelIds,
      },
    });
    await emit(context, 'shipping.zone.created', row.id, await snapshotOf(row));
    return row;
  }

  const present = async (row: ZoneRow) => (await presentZones([row]))[0] as ShippingZone;

  async function reload(id: string): Promise<ZoneRow> {
    const [row] = await db
      .select()
      .from(schema.shippingZone)
      .where(eq(schema.shippingZone.id, id))
      .limit(1);
    if (!row) throw notFound();
    return row;
  }

  return {
    create: (async (input, context) =>
      present(await createOne(input, context))) satisfies OperationHandler<
      typeof shippingZoneCreate
    >,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findZone(environment.id, input.id, { lock: true, field: 'id' });
      if (input.expected_version !== undefined) {
        assertExpectedVersion(current.version, input.expected_version);
      }
      const text = checkText(input);
      const changes: Partial<typeof schema.shippingZone.$inferInsert> = {};
      if (text.name !== undefined) {
        if (
          text.name.toLowerCase() !== current.name.toLowerCase() &&
          (await taken('name', environment.id, text.name, current.id))
        ) {
          throw new ApiError({ code: 'UNIQUE', field: 'name' });
        }
        changes.name = text.name;
      }
      if (text.description !== undefined) changes.description = text.description;
      if (text.external_reference !== undefined) {
        if (
          text.external_reference !== null &&
          text.external_reference !== current.external_reference &&
          (await taken('external_reference', environment.id, text.external_reference, current.id))
        ) {
          throw new ApiError({ code: 'UNIQUE', field: 'external_reference' });
        }
        changes.external_reference = text.external_reference;
      }
      if (input.is_default !== undefined) changes.is_default = input.is_default;
      if (input.is_active !== undefined) changes.is_active = input.is_active;
      if (input.metadata !== undefined) changes.metadata = input.metadata;
      if (input.private_metadata !== undefined) changes.private_metadata = input.private_metadata;

      const existing = (await countriesOf([current.id])).get(current.id) ?? [];
      let next: CleanCountry[] = existing;
      if (input.countries !== undefined) {
        next = await cleanCountries(input.countries, deps.references);
      } else if (input.countries_add !== undefined || input.countries_remove !== undefined) {
        const removed = new Set((input.countries_remove ?? []).map((code) => code.toUpperCase()));
        const added = await cleanCountries(
          input.countries_add ?? [],
          deps.references,
          'countries_add',
        );
        const addedCodes = new Set(added.map((row) => row.country));
        next = [
          ...existing.filter((row) => !removed.has(row.country) && !addedCodes.has(row.country)),
          ...added,
        ].sort((a, b) => a.country.localeCompare(b.country));
      }
      const isDefault = changes.is_default ?? current.is_default;
      if (isDefault && next.length > 0) throw invalid('countries', 'default_zone_has_no_countries');
      if (!isDefault && next.length === 0) throw invalid('countries', 'countries_required');
      if (next.length > 250) throw invalid('countries', 'too_many_countries', { max: 250 });

      const countriesChanged = countriesKey(next) !== countriesKey(existing);
      if (countriesChanged) await writeCountries(environment.id, current.id, next);
      let updated: ZoneRow;
      try {
        const [row] = await db
          .update(schema.shippingZone)
          .set({
            ...changes,
            version: sql`${schema.shippingZone.version} + 1`,
            ...actorColumns(context),
          })
          .where(eq(schema.shippingZone.id, current.id))
          .returning();
        if (!row) throw notFound();
        updated = row;
      } catch (error) {
        throw uniqueViolation(error, 'name');
      }
      const placement =
        countriesChanged || changes.is_active !== undefined || changes.is_default !== undefined;
      if (placement) await assertChannelRules(updated, await zoneChannelIds(updated.id));
      await writeAudit(deps.audit, context, {
        operation: 'shipping_zone.update',
        action: 'update',
        resource: { type: 'shipping_zone', id: updated.id, display: updated.name },
        before: { ...current, countries: existing },
        after: { ...updated, countries: next },
      });
      const diff: Record<string, [unknown, unknown]> = diffFields(
        current,
        updated,
        ZONE_CHANGE_FIELDS,
      );
      if (countriesChanged) diff['countries'] = [existing, next];
      if (Object.keys(diff).length > 0) {
        await emit(context, 'shipping.zone.updated', updated.id, await snapshotOf(updated), diff);
      }
      return present(updated);
    }) satisfies OperationHandler<typeof shippingZoneUpdate>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      return present(await findZone(environment.id, input.id, { field: 'id' }));
    }) satisfies OperationHandler<typeof shippingZoneGet>,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'shipping_zone.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const like = list.search ? `%${escapeLike(list.search)}%` : undefined;
      const search = like
        ? sql`(name ilike ${like} or external_reference ilike ${like}
            or id in (select shipping_zone_id from shipping_zone_country
              where country ilike ${like} or country in (select code from country where name ilike ${like})))`
        : sql`true`;
      const split = splitRelationFilters(list.filter);
      const base = sql`environment_id = ${environment.id}
        and ${predicateToSql(split.rest, FILTER_COLUMNS)} and ${search}
        ${sql.join(
          relationSql(split.relations).map((condition) => sql`and ${condition}`),
          sql` `,
        )}`;
      const found = await db.execute<{
        id: string;
        name_key: string;
        created_at: string;
        updated_at: string;
      }>(sql`
        select id, lower(name) as name_key, created_at, updated_at from shipping_zone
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
          sql`select count(*)::text as n from shipping_zone where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const ids = page.items.map((item) => item.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.shippingZone)
              .where(sql`${schema.shippingZone.id} in (${idList(ids)})`);
      const byId = new Map(rows.map((row) => [row.id, row]));
      const ordered = ids
        .map((id) => byId.get(id))
        .filter((row): row is ZoneRow => row !== undefined);
      return {
        items: await presentZones(ordered),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof shippingZoneList>,

    assignWarehouses: (async (input, context) => {
      const environment = environmentOf(context);
      const zone = await findZone(environment.id, input.id, { lock: true, field: 'id' });
      const ids = await resolveIds('wh', input.warehouse_ids, 'warehouse_ids');
      const added = await addLinks('warehouse', environment.id, zone.id, ids);
      if (added.length === 0) return present(zone);
      const updated = await bump(zone, context);
      await writeAudit(deps.audit, context, {
        operation: 'shipping_zone.assign_warehouses',
        action: 'update',
        resource: { type: 'shipping_zone', id: zone.id, display: zone.name },
        context: { warehouse_ids: added.map(whId) },
      });
      await emitLinks(context, 'shipping.zone.warehouses_changed', updated);
      return present(updated);
    }) satisfies OperationHandler<typeof shippingZoneAssignWarehouses>,

    unassignWarehouses: (async (input, context) => {
      const environment = environmentOf(context);
      const zone = await findZone(environment.id, input.id, { lock: true, field: 'id' });
      const ids = await resolveIds('wh', input.warehouse_ids, 'warehouse_ids');
      const removed = await db.execute<{ warehouse_id: string }>(
        sql`delete from shipping_zone_warehouse where shipping_zone_id = ${zone.id}
          and warehouse_id in (${idList(ids)}) returning warehouse_id`,
      );
      if (removed.rows.length === 0) return present(zone);
      const updated = await bump(zone, context);
      await writeAudit(deps.audit, context, {
        operation: 'shipping_zone.unassign_warehouses',
        action: 'update',
        resource: { type: 'shipping_zone', id: zone.id, display: zone.name },
        context: { warehouse_ids: removed.rows.map((row) => whId(row.warehouse_id)) },
      });
      await emitLinks(context, 'shipping.zone.warehouses_changed', updated);
      return present(updated);
    }) satisfies OperationHandler<typeof shippingZoneUnassignWarehouses>,

    assignChannels: (async (input, context) => {
      const environment = environmentOf(context);
      requireChannelsWrite(context);
      const zone = await findZone(environment.id, input.id, { lock: true, field: 'id' });
      const ids = await resolveIds('chn', input.channel_ids, 'channel_ids');
      const added = await addLinks('channel', environment.id, zone.id, ids);
      if (added.length === 0) return present(zone);
      await assertChannelRules(zone, added);
      const updated = await bump(zone, context);
      await writeAudit(deps.audit, context, {
        operation: 'shipping_zone.assign_channels',
        action: 'update',
        resource: { type: 'shipping_zone', id: zone.id, display: zone.name },
        context: { channel_ids: added.map(chnId) },
      });
      await emitLinks(context, 'shipping.zone.channels_changed', updated);
      return present(updated);
    }) satisfies OperationHandler<typeof shippingZoneAssignChannels>,

    unassignChannels: (async (input, context) => {
      const environment = environmentOf(context);
      requireChannelsWrite(context);
      const zone = await findZone(environment.id, input.id, { lock: true, field: 'id' });
      const ids = await resolveIds('chn', input.channel_ids, 'channel_ids');
      const removed = await db.execute<{ channel_id: string }>(
        sql`delete from shipping_zone_channel where shipping_zone_id = ${zone.id}
          and channel_id in (${idList(ids)}) returning channel_id`,
      );
      if (removed.rows.length === 0) return present(zone);
      const updated = await bump(zone, context);
      await writeAudit(deps.audit, context, {
        operation: 'shipping_zone.unassign_channels',
        action: 'update',
        resource: { type: 'shipping_zone', id: zone.id, display: zone.name },
        context: { channel_ids: removed.rows.map((row) => chnId(row.channel_id)) },
      });
      await emitLinks(context, 'shipping.zone.channels_changed', updated);
      return present(updated);
    }) satisfies OperationHandler<typeof shippingZoneUnassignChannels>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const zone = await findZone(environment.id, input.id, { lock: true, field: 'id' });
      const blockers = await deps.blockers.find(zone.id);
      if (blockers.length > 0) throw new ApiError({ code: 'DEPENDENCY', details: { blockers } });
      await db.delete(schema.shippingZone).where(eq(schema.shippingZone.id, zone.id));
      await writeAudit(deps.audit, context, {
        operation: 'shipping_zone.delete',
        action: 'delete',
        resource: { type: 'shipping_zone', id: zone.id, display: zone.name },
        before: zone,
      });
      await emit(context, 'shipping.zone.deleted', zone.id, {
        id: shzId(zone.id),
        name: zone.name,
        external_reference: zone.external_reference,
      });
      return { deleted: true };
    }) satisfies OperationHandler<typeof shippingZoneDelete>,

    duplicate: (async (input, context) => {
      const environment = environmentOf(context);
      const source = await findZone(environment.id, input.id, { field: 'id' });
      const countries = (await countriesOf([source.id])).get(source.id) ?? [];
      const warehouses = await db.execute<{ warehouse_id: string }>(
        sql`select warehouse_id from shipping_zone_warehouse where shipping_zone_id = ${source.id}`,
      );
      const copy = await createOne(
        {
          name: input.name,
          ...(source.description === null ? {} : { description: source.description }),
          is_default: source.is_default,
          is_active: source.is_active,
          countries,
          warehouse_ids: warehouses.rows.map((row) => whId(row.warehouse_id)),
        },
        context,
      );
      await copyZoneMethods(source.id, copy.id, context);
      return present(await reload(copy.id));
    }) satisfies OperationHandler<typeof shippingZoneDuplicate>,

    coverageCheck: (async (input, context) => {
      environmentOf(context);
      const [channelId] = await resolveIds('chn', [input.channel_id], 'channel_id');
      if (channelId === undefined) throw notFound('channel_id');
      const [zones, channelCountries] = await Promise.all([
        loadChannelZones(channelId),
        channelCountryCodes(channelId),
      ]);
      const methodCounts = await methodSummaries(zones.map((zone) => zone.id));
      const names = await db.execute<{ code: string }>(
        sql`select country_code as code from channel_country where channel_id = ${channelId} order by sort_order, country_code`,
      );
      const countries = names.rows.map((entry) => {
        const covering = resolveZonesCovering(zones, channelCountries, { country: entry.code });
        // A country-level query has no region or postal code: restricted zones are reported by
        // looking at the country rows themselves.
        const rowsCovering = zones.filter(
          (zone) => !zone.is_default && zone.countries.some((row) => row.country === entry.code),
        );
        const chosen =
          rowsCovering.length > 0 ? rowsCovering : covering.filter((zone) => zone.is_default);
        const defaultUsed = rowsCovering.length === 0 && covering.some((zone) => zone.is_default);
        const detail = chosen.map((zone) => {
          const row = zones
            .find((candidate) => candidate.id === zone.id)
            ?.countries.find((candidate) => candidate.country === entry.code);
          return { id: zone.id, name: zone.name, specificity: row ? specificityOf(row) : 1 };
        });
        const warnings: ('NOT_COVERED' | 'NO_WAREHOUSE' | 'SAME_SPECIFICITY_OVERLAP')[] = [];
        if (chosen.length === 0) warnings.push('NOT_COVERED');
        if (chosen.some((zone) => zone.warehouse_ids.length === 0)) warnings.push('NO_WAREHOUSE');
        const sameSpecificity = new Set<number>();
        for (const item of detail) {
          if (sameSpecificity.has(item.specificity) && item.specificity === 1) {
            warnings.push('SAME_SPECIFICITY_OVERLAP');
            break;
          }
          sameSpecificity.add(item.specificity);
        }
        const warehouseIds = new Set(chosen.flatMap((zone) => zone.warehouse_ids));
        const defaultZone = zones.find((zone) => zone.is_default);
        return {
          country: entry.code,
          zone_ids: detail.map((item) => shzId(item.id)),
          zones: detail.map((item) => ({
            id: shzId(item.id),
            name: item.name,
            specificity: item.specificity,
          })),
          default_used: defaultUsed,
          default_zone_id: defaultZone ? shzId(defaultZone.id) : null,
          warehouse_count: warehouseIds.size,
          method_count: detail.reduce(
            (sum, item) => sum + (methodCounts.get(item.id)?.length ?? 0),
            0,
          ),
          warnings,
        };
      });
      return { channel_id: chnId(channelId), countries };
    }) satisfies OperationHandler<typeof shippingZoneCoverageCheck>,
  };
}
