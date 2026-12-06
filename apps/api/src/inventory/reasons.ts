import {
  ApiError,
  decodePublicId,
  encodePublicId,
  inventoryError,
  resolveList,
  type AdjustmentReason,
  type ListSpec,
  type inventoryAdjustmentReasonCreate,
  type inventoryAdjustmentReasonDelete,
  type inventoryAdjustmentReasonList,
  type inventoryAdjustmentReasonUpdate,
} from '@commerce/contracts';
import { db, eq, newId, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import type { InventoryDependencies } from './ports.js';

// F10 §5.11, §9.6 inventory adjustment reasons: ten built-in rows per environment and custom ones.

type ReasonRow = schema.InventoryAdjustmentReasonRow;

type Seed = Pick<
  ReasonRow,
  'code' | 'name' | 'kind' | 'direction' | 'requires_note' | 'captures_unit_cost'
>;

/** F10 §5.11 seed rows. */
export const REASON_SEEDS: readonly Seed[] = [
  {
    code: 'received',
    name: 'Received / restocked from supplier',
    kind: 'receipt',
    direction: 'increase',
    requires_note: false,
    captures_unit_cost: true,
  },
  {
    code: 'damaged',
    name: 'Damaged',
    kind: 'damage',
    direction: 'decrease',
    requires_note: false,
    captures_unit_cost: false,
  },
  {
    code: 'lost_stolen',
    name: 'Lost or stolen',
    kind: 'loss',
    direction: 'decrease',
    requires_note: false,
    captures_unit_cost: false,
  },
  {
    code: 'found',
    name: 'Found',
    kind: 'found',
    direction: 'increase',
    requires_note: false,
    captures_unit_cost: false,
  },
  {
    code: 'count_correction',
    name: 'Count correction',
    kind: 'correction',
    direction: 'both',
    requires_note: false,
    captures_unit_cost: false,
  },
  {
    code: 'returned_to_supplier',
    name: 'Returned to supplier',
    kind: 'return_to_supplier',
    direction: 'decrease',
    requires_note: false,
    captures_unit_cost: false,
  },
  {
    code: 'internal_use',
    name: 'Internal use',
    kind: 'internal_use',
    direction: 'decrease',
    requires_note: true,
    captures_unit_cost: false,
  },
  {
    code: 'promotional_sample',
    name: 'Promotional / sample',
    kind: 'sample',
    direction: 'decrease',
    requires_note: false,
    captures_unit_cost: false,
  },
  {
    code: 'expired',
    name: 'Expired',
    kind: 'expired',
    direction: 'decrease',
    requires_note: false,
    captures_unit_cost: false,
  },
  {
    code: 'other',
    name: 'Other',
    kind: 'other',
    direction: 'both',
    requires_note: true,
    captures_unit_cost: false,
  },
];

/**
 * F10 provisioning of an environment (§5.11), called in the new environment's scope: the ten
 * built-in reasons. Idempotent; an environment created before F10.3 gets them on first use.
 */
export async function provisionInventory(): Promise<{ created: number }> {
  const existing = await db
    .select({ code: schema.inventoryAdjustmentReason.code })
    .from(schema.inventoryAdjustmentReason)
    .where(eq(schema.inventoryAdjustmentReason.is_system, true));
  const have = new Set(existing.map((row) => row.code));
  const missing = REASON_SEEDS.map((seed, sort) => ({ seed, sort })).filter(
    ({ seed }) => !have.has(seed.code),
  );
  if (missing.length === 0) return { created: 0 };
  await db
    .insert(schema.inventoryAdjustmentReason)
    .values(
      missing.map(({ seed, sort }) => ({
        ...seed,
        id: newId(),
        is_system: true,
        sort,
        created_by_type: 'system' as const,
        updated_by_type: 'system' as const,
      })),
    )
    .onConflictDoNothing();
  return { created: missing.length };
}

const reasonId = (id: string) => encodePublicId('iar', id);

export function presentReason(row: ReasonRow): AdjustmentReason {
  return {
    id: reasonId(row.id),
    code: row.code,
    name: row.name,
    description: row.description,
    kind: row.kind,
    direction: row.direction,
    requires_note: row.requires_note,
    captures_unit_cost: row.captures_unit_cost,
    is_system: row.is_system,
    is_active: row.is_active,
    sort: row.sort,
    version: row.version,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

/** Reasons exist from the first use: seeds a missing built-in set (idempotent). */
export async function ensureReasons(): Promise<void> {
  const [counted] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.inventoryAdjustmentReason)
    .where(eq(schema.inventoryAdjustmentReason.is_system, true));
  if ((counted?.n ?? 0) < REASON_SEEDS.length) await provisionInventory();
}

/** The active reason with this code (NOT_FOUND on `field` otherwise). */
export async function findReason(
  environmentId: string,
  code: string,
  field: string,
): Promise<ReasonRow> {
  await ensureReasons();
  const [row] = await db
    .select()
    .from(schema.inventoryAdjustmentReason)
    .where(
      sql`${schema.inventoryAdjustmentReason.environment_id} = ${environmentId}
        and ${schema.inventoryAdjustmentReason.code} = ${code}`,
    )
    .limit(1);
  if (!row) throw notFound(field);
  return row;
}

const LIST_SPEC: ListSpec = {
  filters: {
    is_active: ['eq'],
    is_system: ['eq'],
    kind: ['eq', 'in'],
    direction: ['eq', 'in'],
    code: ['eq', 'in', 'starts_with'],
  },
  sortable: ['sort', 'name', 'code', 'created_at'],
  defaultSort: [{ field: 'sort' }, { field: 'name' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  sort: sql`sort`,
  name: sql`lower(name)`,
  code: sql`code`,
  created_at: sql`created_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'iar' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  external_reference: { expr: sql`null::text`, type: 'text' },
  is_active: { expr: sql`is_active`, type: 'boolean' },
  is_system: { expr: sql`is_system`, type: 'boolean' },
  kind: { expr: sql`kind`, type: 'text' },
  direction: { expr: sql`direction`, type: 'text' },
  code: { expr: sql`code`, type: 'text' },
};

/** The only fields a built-in reason lets change. */
const SYSTEM_EDITABLE = new Set(['name', 'description', 'sort', 'requires_note', 'is_active']);

async function findById(environmentId: string, ref: string, lock = false): Promise<ReasonRow> {
  const id = decodePublicId('iar', ref);
  if (id === undefined) throw notFound('id');
  const query = db
    .select()
    .from(schema.inventoryAdjustmentReason)
    .where(
      sql`${schema.inventoryAdjustmentReason.environment_id} = ${environmentId}
        and ${schema.inventoryAdjustmentReason.id} = ${id}`,
    )
    .limit(1);
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw notFound('id');
  return row;
}

function cleanName(value: string, field = 'name'): string {
  const name = value.normalize('NFC').trim();
  if (name === '' || name.length > 100) throw invalid(field, name === '' ? 'required' : 'too_long');
  return name;
}

function cleanDescription(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const text = value.normalize('NFC').trim();
  if (text.length > 500) throw invalid('description', 'too_long');
  return text === '' ? null : text;
}

export function reasonHandlers(deps: InventoryDependencies) {
  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      await ensureReasons();
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'inventory_adjustment_reason.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const base = sql`environment_id = ${environment.id}
        and ${predicateToSql(list.filter, FILTER_COLUMNS)}
        and ${list.search ? sql`(name ilike ${`%${list.search.replaceAll(/[%_\\]/g, '\\$&')}%`} or code ilike ${`%${list.search.replaceAll(/[%_\\]/g, '\\$&')}%`})` : sql`true`}`;
      const found = await db.execute<ReasonRow>(sql`
        select *, lower(name) as name_key from inventory_adjustment_reason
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
          sql`select count(*)::text as n from inventory_adjustment_reason where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: page.items.map(presentReason),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof inventoryAdjustmentReasonList>,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      await ensureReasons();
      if (!/^[a-z0-9_]{2,64}$/.test(input.code)) throw invalid('code', 'invalid_code');
      const existing = await db
        .select({ id: schema.inventoryAdjustmentReason.id })
        .from(schema.inventoryAdjustmentReason)
        .where(sql`${schema.inventoryAdjustmentReason.code} = ${input.code}`)
        .limit(1);
      if (existing.length > 0) throw new ApiError({ code: 'UNIQUE', field: 'code' });
      const [row] = await db
        .insert(schema.inventoryAdjustmentReason)
        .values({
          id: newId(),
          environment_id: environment.id,
          code: input.code,
          name: cleanName(input.name),
          description: cleanDescription(input.description),
          kind: input.kind ?? 'other',
          direction: input.direction ?? 'both',
          requires_note: input.requires_note ?? false,
          captures_unit_cost: input.captures_unit_cost ?? false,
          sort: input.sort ?? 100,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await writeAudit(deps.audit, context, {
        operation: 'inventory_adjustment_reason.create',
        action: 'create',
        resource: { type: 'inventory_adjustment_reason', id: row.id, display: row.code },
        after: row,
      });
      return presentReason(row);
    }) satisfies OperationHandler<typeof inventoryAdjustmentReasonCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      await ensureReasons();
      const current = await findById(environment.id, input.id, true);
      const changes: Partial<typeof schema.inventoryAdjustmentReason.$inferInsert> = {};
      if (input.name !== undefined) changes.name = cleanName(input.name);
      if (input.description !== undefined)
        changes.description = cleanDescription(input.description);
      if (input.requires_note !== undefined) changes.requires_note = input.requires_note;
      if (input.sort !== undefined) changes.sort = input.sort;
      if (input.is_active !== undefined) changes.is_active = input.is_active;
      if (input.kind !== undefined) changes.kind = input.kind;
      if (input.direction !== undefined) changes.direction = input.direction;
      if (input.captures_unit_cost !== undefined)
        changes.captures_unit_cost = input.captures_unit_cost;
      if (current.is_system) {
        for (const key of Object.keys(changes)) {
          const value = (changes as Record<string, unknown>)[key];
          if (!SYSTEM_EDITABLE.has(key) && value !== (current as Record<string, unknown>)[key]) {
            throw inventoryError('SYSTEM_REASON_IMMUTABLE', key);
          }
        }
      }
      const [row] = await db
        .update(schema.inventoryAdjustmentReason)
        .set({
          ...changes,
          version: sql`${schema.inventoryAdjustmentReason.version} + 1`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.inventoryAdjustmentReason.id, current.id))
        .returning();
      if (!row) throw notFound('id');
      await writeAudit(deps.audit, context, {
        operation: 'inventory_adjustment_reason.update',
        action: 'update',
        resource: { type: 'inventory_adjustment_reason', id: row.id, display: row.code },
        before: current,
        after: row,
      });
      return presentReason(row);
    }) satisfies OperationHandler<typeof inventoryAdjustmentReasonUpdate>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      await ensureReasons();
      const current = await findById(environment.id, input.id, true);
      if (current.is_system) throw inventoryError('SYSTEM_REASON_IMMUTABLE');
      const used = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from stock_movement where adjustment_reason_id = ${current.id}`,
      );
      const count = Number(used.rows[0]?.n ?? 0);
      if (count > 0) {
        throw new ApiError({
          code: 'DEPENDENCY',
          details: { blockers: [{ type: 'stock_movement', count }] },
        });
      }
      await db
        .delete(schema.inventoryAdjustmentReason)
        .where(eq(schema.inventoryAdjustmentReason.id, current.id));
      await writeAudit(deps.audit, context, {
        operation: 'inventory_adjustment_reason.delete',
        action: 'delete',
        resource: { type: 'inventory_adjustment_reason', id: current.id, display: current.code },
        before: current,
      });
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof inventoryAdjustmentReasonDelete>,
  };
}
