import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  MAX_SHIPPING_PACKAGES,
  resolveList,
  type deliveryPackPreview,
  type ListSpec,
  type shippingPackageCreate,
  type shippingPackageDelete,
  type shippingPackageGet,
  type shippingPackageList,
  type shippingPackageSetDefault,
  type shippingPackageUpdate,
} from '@commerce/contracts';
import { db, eq, newId, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../../attributes/sql-filter.js';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../../attributes/support.js';
import type { OperationContext, OperationHandler } from '../../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../../lists/index.js';
import { buildProfile, type ProfileItem } from '../engine.js';
import { findMethod, loadMethodConfigs } from '../method-data.js';
import { exceedsDecimals, formatDecimal, parseDecimal } from '../money.js';
import { sortDesc, type Sides } from '../packing.js';
import type { ShippingDependencies } from '../ports.js';
import {
  loadPackages,
  pkgId,
  presentPackage,
  presentPacking,
  type PackageRow,
} from './package-data.js';

// F17 §9.4 shipping packages (slice F17.5): the boxes a store ships in, one default per
// environment, and §9.5 `delivery.pack_preview` (the §8.7 packing estimate of a cart).

const LIST_SPEC: ListSpec = {
  filters: {
    type: ['eq', 'in'],
    is_active: ['eq'],
    is_default: ['eq'],
    name: ['eq', 'contains', 'starts_with'],
  },
  sortable: ['sort', 'name', 'created_at', 'updated_at'],
  defaultSort: [
    { field: 'sort', direction: 'asc' },
    { field: 'name', direction: 'asc' },
  ],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  sort: sql`sort`,
  name: sql`lower(name)`,
  created_at: sql`created_at`,
  updated_at: sql`updated_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'pkg' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  type: { expr: sql`type`, type: 'text' },
  is_active: { expr: sql`is_active`, type: 'boolean' },
  is_default: { expr: sql`is_default`, type: 'boolean' },
  name: { expr: sql`name`, type: 'text' },
};

const CHANGE_FIELDS = [
  'name',
  'type',
  'inner_length_mm',
  'inner_width_mm',
  'inner_height_mm',
  'outer_length_mm',
  'outer_width_mm',
  'outer_height_mm',
  'tare_weight_grams',
  'max_weight_grams',
  'carrier_package_codes',
  'is_default',
  'is_active',
  'sort',
  'metadata',
] as const;

/** Methods are packed without a channel: their listings are not read (nil uuid). */
const NO_CHANNEL = '00000000-0000-0000-0000-000000000000';

const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

/** A measure within the column's scale: mm numeric(10,2), grams numeric(12,3). */
function measure(value: string, field: string, kind: 'mm' | 'g'): bigint {
  const units = parseDecimal(value);
  const places = kind === 'mm' ? 2 : 3;
  if (exceedsDecimals(units, places)) throw invalid(field, 'too_many_decimals', { max: places });
  const limit = parseDecimal(kind === 'mm' ? '100000000' : '1000000000');
  if (units >= limit) throw invalid(field, 'too_large');
  return units;
}

type SidesInput = { length_mm: string; width_mm: string; height_mm: string };

function sidesOf(input: SidesInput, field: string): Sides {
  const sides = sortDesc([
    measure(input.length_mm, `${field}.length_mm`, 'mm'),
    measure(input.width_mm, `${field}.width_mm`, 'mm'),
    measure(input.height_mm, `${field}.height_mm`, 'mm'),
  ]);
  if (sides[2] <= 0n) throw invalid(field, 'must_be_positive');
  return sides;
}

const mm = (units: bigint) => formatDecimal(units, 2);
const grams = (units: bigint) => formatDecimal(units, 3);

type Values = Partial<typeof schema.shippingPackage.$inferInsert>;
type PackageInput =
  | Parameters<OperationHandler<typeof shippingPackageCreate>>[0]
  | Parameters<OperationHandler<typeof shippingPackageUpdate>>[0];

/** The checked column values of create/update, merged with the current row (§5.11 rules). */
function valuesOf(input: PackageInput, current: PackageRow | null): Values {
  const out: Values = {};
  if (input.name !== undefined) {
    const name = input.name.normalize('NFC').trim();
    if (name.length < 1 || name.length > 100) throw invalid('name', 'invalid_length');
    out.name = name;
  }
  if (input.type !== undefined) out.type = input.type;
  let inner: Sides | null = current
    ? sortDesc([
        parseDecimal(current.inner_length_mm),
        parseDecimal(current.inner_width_mm),
        parseDecimal(current.inner_height_mm),
      ])
    : null;
  if (input.inner !== undefined) {
    inner = sidesOf(input.inner, 'inner');
    [out.inner_length_mm, out.inner_width_mm, out.inner_height_mm] = inner.map(mm) as [
      string,
      string,
      string,
    ];
  }
  if (inner === null) throw invalid('inner', 'required');
  let outer: Sides | null =
    current &&
    current.outer_length_mm !== null &&
    current.outer_width_mm !== null &&
    current.outer_height_mm !== null
      ? sortDesc([
          parseDecimal(current.outer_length_mm),
          parseDecimal(current.outer_width_mm),
          parseDecimal(current.outer_height_mm),
        ])
      : null;
  if (input.outer !== undefined) {
    outer = input.outer === null ? null : sidesOf(input.outer, 'outer');
    const shown = outer ? (outer.map(mm) as [string, string, string]) : [null, null, null];
    [out.outer_length_mm, out.outer_width_mm, out.outer_height_mm] = shown;
  }
  const floor = inner;
  if (outer?.some((side, index) => side < (floor[index] ?? 0n))) {
    throw invalid('outer', 'outer_smaller_than_inner');
  }
  let tare = current ? parseDecimal(current.tare_weight_grams) : 0n;
  if (input.tare_weight_grams !== undefined) {
    tare = measure(input.tare_weight_grams, 'tare_weight_grams', 'g');
    out.tare_weight_grams = grams(tare);
  }
  let max =
    current && current.max_weight_grams !== null ? parseDecimal(current.max_weight_grams) : null;
  if (input.max_weight_grams !== undefined) {
    max =
      input.max_weight_grams === null
        ? null
        : measure(input.max_weight_grams, 'max_weight_grams', 'g');
    out.max_weight_grams = max === null ? null : grams(max);
  }
  if (max !== null && max <= tare) throw invalid('max_weight_grams', 'not_above_tare');
  if (input.carrier_package_codes !== undefined)
    out.carrier_package_codes = input.carrier_package_codes;
  if (input.is_default !== undefined) out.is_default = input.is_default;
  if (input.is_active !== undefined) out.is_active = input.is_active;
  if (input.sort !== undefined) out.sort = input.sort;
  if (input.metadata !== undefined) out.metadata = input.metadata;
  if (input.private_metadata !== undefined) out.private_metadata = input.private_metadata;
  return out;
}

function eventData(row: PackageRow) {
  /* eslint-disable @typescript-eslint/no-unused-vars -- left out of events */
  const { private_metadata: _p, ...rest } = presentPackage(row);
  /* eslint-enable @typescript-eslint/no-unused-vars -- end of the block above */
  return rest;
}

export function packageHandlers(deps: ShippingDependencies) {
  async function findPackage(
    environmentId: string,
    reference: string,
    options: { lock?: boolean } = {},
  ): Promise<PackageRow> {
    const id = decodePublicId('pkg', reference);
    if (id === undefined) throw notFound('id');
    const query = db
      .select()
      .from(schema.shippingPackage)
      .where(sql`${schema.shippingPackage.id} = ${id} and environment_id = ${environmentId}`)
      .limit(1);
    const [row] = await (options.lock ? query.for('update') : query);
    if (!row) throw notFound('id');
    return row;
  }

  async function assertNameFree(environmentId: string, name: string, except: string | null) {
    const taken = await db.execute(
      sql`select 1 from shipping_package where environment_id = ${environmentId}
            and lower(name) = lower(${name}) and id <> ${except ?? NO_CHANNEL}::uuid limit 1`,
    );
    if (taken.rows.length > 0) throw new ApiError({ code: 'UNIQUE', field: 'name' });
  }

  /** One default per environment: the previous default loses the flag (and says so). */
  async function clearDefault(environmentId: string, except: string, context: OperationContext) {
    const [previous] = await db
      .select()
      .from(schema.shippingPackage)
      .where(
        sql`${schema.shippingPackage.environment_id} = ${environmentId}
          and ${schema.shippingPackage.is_default} and ${schema.shippingPackage.id} <> ${except}`,
      )
      .for('update');
    if (!previous) return;
    const [row] = await db
      .update(schema.shippingPackage)
      .set({ is_default: false, version: previous.version + 1, ...actorColumns(context) })
      .where(eq(schema.shippingPackage.id, previous.id))
      .returning();
    if (!row) return;
    await emit(context, 'shipping.package.updated', row.id, eventData(row), {
      is_default: [true, false],
    });
  }

  async function update(
    current: PackageRow,
    values: Values,
    context: OperationContext,
    operation: string,
  ): Promise<PackageRow> {
    const diff = diffFields(current, { ...current, ...values }, CHANGE_FIELDS);
    if (Object.keys(diff).length === 0 && values.private_metadata === undefined) return current;
    if (values.is_default === true && !current.is_default) {
      await clearDefault(current.environment_id, current.id, context);
    }
    const [row] = await db
      .update(schema.shippingPackage)
      .set({ ...values, version: current.version + 1, ...actorColumns(context) })
      .where(eq(schema.shippingPackage.id, current.id))
      .returning();
    if (!row) throw notFound('id');
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'shipping_package', id: row.id, display: row.name },
      before: current,
      after: row,
    });
    await emit(context, 'shipping.package.updated', row.id, eventData(row), diff);
    return row;
  }

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'shipping_package.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const like = list.search ? `%${escapeLike(list.search)}%` : undefined;
      const search = like ? sql`name ilike ${like}` : sql`true`;
      const base = sql`environment_id = ${environment.id}
        and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}`;
      const found = await db.execute<PackageRow & { name_key: string }>(sql`
        select *, lower(name) as name_key from shipping_package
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
          sql`select count(*)::text as n from shipping_package where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: page.items.map((row) => presentPackage(row)),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof shippingPackageList>,

    get: (async (input, context) =>
      presentPackage(
        await findPackage(environmentOf(context).id, input.id),
      )) satisfies OperationHandler<typeof shippingPackageGet>,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      const values = valuesOf(input, null);
      const name = values.name as string;
      const count = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from shipping_package where environment_id = ${environment.id}`,
      );
      if (Number(count.rows[0]?.n ?? 0) >= MAX_SHIPPING_PACKAGES) {
        throw invalid('name', 'package_limit', { max: MAX_SHIPPING_PACKAGES });
      }
      await assertNameFree(environment.id, name, null);
      const id = newId();
      if (values.is_default === true) await clearDefault(environment.id, id, context);
      const [row] = await db
        .insert(schema.shippingPackage)
        .values({
          ...values,
          name,
          inner_length_mm: values.inner_length_mm as string,
          inner_width_mm: values.inner_width_mm as string,
          inner_height_mm: values.inner_height_mm as string,
          id,
          environment_id: environment.id,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          ...actorColumns(context),
        })
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await writeAudit(deps.audit, context, {
        operation: 'shipping_package.create',
        action: 'create',
        resource: { type: 'shipping_package', id: row.id, display: row.name },
        after: row,
      });
      await emit(context, 'shipping.package.created', row.id, eventData(row));
      return presentPackage(row);
    }) satisfies OperationHandler<typeof shippingPackageCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findPackage(environment.id, input.id, { lock: true });
      if (input.expected_version !== undefined) {
        assertExpectedVersion(current.version, input.expected_version);
      }
      const values = valuesOf(input, current);
      if (values.name !== undefined && values.name.toLowerCase() !== current.name.toLowerCase()) {
        await assertNameFree(environment.id, values.name, current.id);
      }
      return presentPackage(await update(current, values, context, 'shipping_package.update'));
    }) satisfies OperationHandler<typeof shippingPackageUpdate>,

    setDefault: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findPackage(environment.id, input.id, { lock: true });
      return presentPackage(
        await update(current, { is_default: true }, context, 'shipping_package.set_default'),
      );
    }) satisfies OperationHandler<typeof shippingPackageSetDefault>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findPackage(environment.id, input.id, { lock: true });
      const publicId = pkgId(current.id);
      const accounts = await db.execute<{ id: string; name: string }>(sql`
        select id, name from carrier_account
         where services @> jsonb_build_array(jsonb_build_object('default_package_id', ${publicId}::text))
         order by name limit 50`);
      const methods = await db.execute<{ id: string; name: string }>(sql`
        select id, name from shipping_method where label_defaults->>'package_id' = ${publicId}
         order by name limit 50`);
      if (accounts.rows.length > 0 || methods.rows.length > 0) {
        throw new ApiError({
          code: 'DEPENDENCY',
          details: {
            carrier_accounts: accounts.rows.map((row) => ({
              id: encodePublicId('cra', row.id),
              name: row.name,
            })),
            methods: methods.rows.map((row) => ({
              id: encodePublicId('shm', row.id),
              name: row.name,
            })),
          },
        });
      }
      await db.delete(schema.shippingPackage).where(eq(schema.shippingPackage.id, current.id));
      await writeAudit(deps.audit, context, {
        operation: 'shipping_package.delete',
        action: 'delete',
        resource: { type: 'shipping_package', id: current.id, display: current.name },
        before: current,
      });
      await emit(context, 'shipping.package.deleted', current.id, {
        id: publicId,
        name: current.name,
      });
      return { deleted: true };
    }) satisfies OperationHandler<typeof shippingPackageDelete>,

    packPreview: (async (input, context) => {
      const environment = environmentOf(context);
      const wanted: string[] = [];
      for (const [index, line] of input.lines.entries()) {
        const id = decodePublicId('var', line.variant_id);
        if (id === undefined) throw notFound(`lines[${String(index)}].variant_id`);
        wanted.push(id);
      }
      const variants = await deps.catalog.variants([...new Set(wanted)]);
      const items: ProfileItem[] = [];
      for (const [index, line] of input.lines.entries()) {
        const variant = variants.get(wanted[index] as string);
        if (!variant) throw notFound(`lines[${String(index)}].variant_id`);
        if (!variant.requires_shipping) continue;
        items.push({
          product_id: variant.product_id,
          variant_id: variant.variant_id,
          quantity: line.quantity,
          weight: variant.weight,
          dims: variant.dims,
        });
      }
      const profile = buildProfile(items, 0n, await loadPackages());
      let method = null;
      if (input.method_id) {
        const row = await findMethod(environment.id, input.method_id, { field: 'method_id' });
        [method] = await loadMethodConfigs([row], NO_CHANNEL);
      }
      return {
        ...presentPacking(profile, method),
        method_id: method ? encodePublicId('shm', method.id) : null,
      };
    }) satisfies OperationHandler<typeof deliveryPackPreview>,
  };
}
