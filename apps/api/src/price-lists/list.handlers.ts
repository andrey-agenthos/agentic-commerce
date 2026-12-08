// F12 §9.5 price list CRUD, lifecycle (§7.2) and assignments (§5.9, BR-F12-50…57).
import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  priceListError,
  resolveList,
  slugify,
  type AssigneeRef,
  type ListSpec,
  type priceListActivate,
  type priceListArchive,
  type priceListCreate,
  type priceListDeactivate,
  type priceListDelete,
  type priceListGet,
  type priceListList,
  type priceListSetAssignments,
  type priceListUnarchive,
  type priceListUpdate,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { diffFields, emit, environmentOf } from '../attributes/support.js';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { effectiveState } from './engine.js';
import { omnibusHook } from './omnibus.js';
import type { PriceListDependencies } from './ports.js';
import {
  assigneeEventRef,
  assigneeKey,
  assignmentsOfList,
  audit,
  channelGate,
  emitListEvent,
  findList,
  invalidateAfterCommit,
  listPublicId,
  presentAssignment,
  presentDetail,
  presentList,
  scopeToStorage,
  type AssigneeKey,
  type AssignmentRowFull,
  type PriceListRow,
} from './support.js';

/** BR-F12-57 and §14: at most 500 price lists per environment (plans may allow fewer). */
const MAX_PRICE_LISTS = 500;

const LIST_SPEC: ListSpec = {
  filters: {
    status: ['eq', 'neq', 'in', 'nin'],
    effective_state: ['eq', 'neq', 'in', 'nin'],
    channel_id: ['eq', 'neq', 'in', 'nin', 'is_null'],
    currency: ['eq', 'neq', 'in', 'nin'],
    type: ['eq', 'neq', 'in', 'nin'],
    priority: ['eq', 'gt', 'gte', 'lt', 'lte', 'between'],
    valid_from: ['gt', 'gte', 'lt', 'lte', 'between', 'is_null'],
    name: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    code: ['eq', 'in'],
  },
  sortable: ['priority', 'name', 'updated_at', 'valid_from'],
  defaultSort: [{ field: 'priority', direction: 'desc' }, { field: 'name' }],
};

const EFFECTIVE_STATE = sql`(case
  when status = 'draft' then 'draft'
  when status = 'archived' then 'archived'
  when valid_from is not null and valid_from > now() then 'scheduled'
  when valid_until is not null and valid_until <= now() then 'ended'
  else 'live' end)`;

const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'prl' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  external_reference: { expr: sql`external_reference`, type: 'text' },
  status: { expr: sql`status`, type: 'text' },
  effective_state: { expr: EFFECTIVE_STATE, type: 'text' },
  channel_id: { expr: sql`channel_id`, type: 'uuid', prefix: 'chn' },
  currency: { expr: sql`currency`, type: 'text' },
  type: { expr: sql`type`, type: 'text' },
  priority: { expr: sql`priority`, type: 'number' },
  valid_from: { expr: sql`valid_from`, type: 'timestamp' },
  name: { expr: sql`name`, type: 'text' },
  code: { expr: sql`code`, type: 'text' },
};

const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  name: sql`lower(name)`,
  priority: sql`priority`,
  updated_at: sql`updated_at`,
  valid_from: sql`valid_from`,
};

const UNIQUE_FIELDS: Record<string, string> = {
  uq_prl_code: 'code',
  uq_prl_name: 'name',
  uq_prl_extref: 'external_reference',
  uq_pla_group: 'add',
  uq_pla_customer: 'add',
  uq_pla_audience: 'add',
};

/** The Postgres error code and constraint of a failed statement, unwrapped from drizzle. */
function pgError(error: unknown): { code: string; constraint: string } | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const candidate = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (typeof candidate.code === 'string' && /^\d{5}$/.test(candidate.code)) {
      return {
        code: candidate.code,
        constraint: typeof candidate.constraint === 'string' ? candidate.constraint : '',
      };
    }
    current = candidate.cause;
  }
  return null;
}

/** Runs a write in a savepoint and maps unique and foreign-key violations to API errors. */
export async function guarded<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await db.transaction(write);
  } catch (error) {
    const pg = pgError(error);
    if (pg?.code === '23505') {
      throw new ApiError({
        code: 'UNIQUE',
        field: UNIQUE_FIELDS[pg.constraint] ?? 'name',
        details: { constraint: pg.constraint },
      });
    }
    if (pg?.code === '23503') {
      throw new ApiError({ code: 'INVALID_REFERENCE', details: { constraint: pg.constraint } });
    }
    throw error;
  }
}

type Fields = {
  name?: string | undefined;
  code?: string | undefined;
  description?: string | null | undefined;
  storefront_label?: string | null | undefined;
  channel_id?: string | null | undefined;
  type?: 'override' | 'percent_adjust' | undefined;
  adjust_percent?: string | null | undefined;
  adjust_basis?: 'price' | 'compare_at' | 'cost' | undefined;
  adjust_scope?: Parameters<typeof scopeToStorage>[0] | undefined;
  rounding?: PriceListRow['rounding'] | undefined;
  tier_quantity_basis?: 'variant' | 'product' | undefined;
  priority?: number | undefined;
  cap_at_base_price?: boolean | undefined;
  allow_catalogue_promotions?: boolean | undefined;
  promotion_policy?: 'exclusive' | 'stack' | 'best_of' | undefined;
  allow_order_discounts?: boolean | undefined;
  report_as_discount?: boolean | undefined;
  compare_at_mode?: 'none' | 'base_price' | 'entry' | undefined;
  is_consumer_facing?: boolean | undefined;
  valid_from?: string | null | undefined;
  valid_until?: string | null | undefined;
  external_reference?: string | null | undefined;
  metadata?: Record<string, unknown> | undefined;
  private_metadata?: Record<string, unknown> | undefined;
};

const COPIED = [
  'name',
  'code',
  'description',
  'storefront_label',
  'type',
  'adjust_basis',
  'rounding',
  'tier_quantity_basis',
  'priority',
  'cap_at_base_price',
  'allow_catalogue_promotions',
  'promotion_policy',
  'allow_order_discounts',
  'report_as_discount',
  'compare_at_mode',
  'is_consumer_facing',
  'external_reference',
  'metadata',
  'private_metadata',
] as const;

const DIFFED = [
  ...COPIED,
  'channel_id',
  'adjust_percent',
  'adjust_scope',
  'valid_from',
  'valid_until',
  'status',
] as const;

export function priceListHandlers(deps: PriceListDependencies) {
  const omnibus = omnibusHook(deps);
  async function channelOf(ref: string, field: string) {
    const id = decodePublicId('chn', ref);
    const [row] = await db
      .select({ id: schema.channel.id, currency: schema.channel.currency_code })
      .from(schema.channel)
      .where(
        id === undefined ? sql`${schema.channel.slug} = ${ref}` : sql`${schema.channel.id} = ${id}`,
      )
      .limit(1);
    if (!row) throw new ApiError({ code: 'INVALID_REFERENCE', field, details: { reference: ref } });
    return row;
  }

  /**
   * Validates and normalizes the writable fields onto `base` (the current row, or defaults on
   * create). Returns the column values to write.
   */
  async function normalize(
    input: Fields,
    base: Pick<
      PriceListRow,
      | 'currency'
      | 'type'
      | 'adjust_percent'
      | 'promotion_policy'
      | 'allow_catalogue_promotions'
      | 'valid_from'
      | 'valid_until'
      | 'channel_id'
    >,
    gate: ReturnType<typeof channelGate>,
  ) {
    const values: Partial<typeof schema.priceList.$inferInsert> = {};
    for (const key of COPIED) {
      if (input[key] !== undefined) (values as Record<string, unknown>)[key] = input[key];
    }
    if (input.name !== undefined) values.name = input.name.normalize('NFC').trim();
    if (input.name !== undefined && values.name === '')
      throw new ApiError({ code: 'REQUIRED', field: 'name' });
    let channelId = base.channel_id;
    if (input.channel_id !== undefined) {
      if (input.channel_id === null) channelId = null;
      else {
        const channel = await channelOf(input.channel_id, 'channel_id');
        // BR-F12-50/53: the list currency is the channel currency.
        if (channel.currency !== base.currency)
          throw priceListError('CURRENCY_MISMATCH', 'channel_id', {
            channel_currency: channel.currency,
            currency: base.currency,
          });
        channelId = channel.id;
      }
      values.channel_id = channelId;
    }
    await gate.assertWritable(channelId);
    const type = input.type ?? base.type;
    const percent = input.adjust_percent !== undefined ? input.adjust_percent : base.adjust_percent;
    if (type === 'percent_adjust' && percent === null)
      throw new ApiError({
        code: 'INVALID',
        field: 'adjust_percent',
        details: { reason: 'required_for_percent_adjust' },
      });
    values.adjust_percent = type === 'percent_adjust' ? percent : null;
    if (input.adjust_scope !== undefined) values.adjust_scope = scopeToStorage(input.adjust_scope);
    // `stack` and `best_of` imply catalogue promotions (§5.7).
    const policy = input.promotion_policy ?? base.promotion_policy;
    if (policy !== 'exclusive') values.allow_catalogue_promotions = true;
    else if (
      input.allow_catalogue_promotions === undefined &&
      input.promotion_policy === 'exclusive'
    )
      values.allow_catalogue_promotions = base.allow_catalogue_promotions;
    const from =
      input.valid_from !== undefined
        ? input.valid_from === null
          ? null
          : new Date(input.valid_from)
        : base.valid_from;
    const until =
      input.valid_until !== undefined
        ? input.valid_until === null
          ? null
          : new Date(input.valid_until)
        : base.valid_until;
    if (from && until && until <= from)
      throw new ApiError({
        code: 'INVALID',
        field: 'valid_until',
        details: { reason: 'not_after_valid_from' },
      });
    if (input.valid_from !== undefined) values.valid_from = from;
    if (input.valid_until !== undefined) values.valid_until = until;
    return values;
  }

  async function addAssignees(
    context: OperationContext,
    listId: string,
    refs: readonly AssigneeRef[],
    field: string,
  ): Promise<AssigneeKey[]> {
    const keys = refs.map((ref, index) => assigneeKey(ref, `${field}.${String(index)}`));
    const groups = keys
      .filter((key) => key.type === 'customer_group')
      .map((key) => key.id as string);
    const missing = new Set(await deps.groups.missing(groups));
    keys.forEach((key, index) => {
      if (key.type === 'customer_group' && missing.has(key.id as string))
        throw new ApiError({ code: 'NOT_FOUND', field: `${field}.${String(index)}.id` });
    });
    // Customers are checked by the foreign key to F14 `customer` (no read of F14's table).
    const actor = context.principal.actor;
    for (const [index, key] of keys.entries()) {
      try {
        await db.transaction(() =>
          db.insert(schema.priceListAssignment).values({
            price_list_id: listId,
            assignee_type: key.type,
            customer_group_id: key.type === 'customer_group' ? key.id : null,
            customer_id: key.type === 'customer' ? key.id : null,
            audience_scope: key.audience_scope,
            created_by_type: actor.type as never,
            created_by_id: actor.id,
          }),
        );
      } catch (error) {
        const pg = pgError(error);
        if (pg?.code === '23505')
          throw new ApiError({ code: 'UNIQUE', field: `${field}.${String(index)}` });
        if (pg?.code === '23503')
          throw new ApiError({ code: 'NOT_FOUND', field: `${field}.${String(index)}.id` });
        throw error;
      }
    }
    return keys;
  }

  async function announceBoundary(
    context: OperationContext,
    before: PriceListRow,
    after: PriceListRow,
    at: Date,
  ): Promise<PriceListRow> {
    // Keeps the scheduler's bookkeeping in step and announces a list that went live now.
    const state = effectiveState(after, at);
    const announced = state === 'scheduled' || state === 'live' || state === 'ended' ? state : null;
    let row = after;
    if (announced !== after.announced_state) {
      [row] = (await db
        .update(schema.priceList)
        .set({ announced_state: announced })
        .where(sql`${schema.priceList.id} = ${after.id}`)
        .returning()) as [PriceListRow];
    }
    const wasLive = effectiveState(before, at) === 'live';
    if (state === 'live' && !wasLive) {
      await emit(context, 'price_list.activated', after.id, {
        price_list_id: listPublicId(after.id),
        effective_state: 'live',
      });
    }
    // §8.11: consumer-facing lists record their prices per audience when they start or stop.
    await omnibus.boundary(before, row, at);
    return row;
  }

  const list: OperationHandler<typeof priceListList> = async (input, context) => {
    environmentOf(context);
    const gate = channelGate(deps, context);
    const spec = resolveList(input, LIST_SPEC);
    const cursorQuery = {
      op: 'price_list.list',
      filter: input.filter ?? null,
      search: spec.search,
      sort: spec.sort,
      customer_group_id: input.customer_group_id ?? null,
      customer_id: input.customer_id ?? null,
      has_variant_id: input.has_variant_id ?? null,
    };
    const after = spec.after ? context.cursors.verify(spec.after, cursorQuery) : undefined;
    const like = spec.search ? `%${spec.search.replace(/[\\%_]/g, '\\$&')}%` : undefined;
    const conditions = [predicateToSql(spec.filter, FILTER_COLUMNS), await gate.readable()];
    if (like) conditions.push(sql`(name ilike ${like} or code ilike ${like})`);
    const decode = (prefix: string, ref: string, field: string) => {
      const id = decodePublicId(prefix, ref);
      if (id === undefined)
        throw new ApiError({ code: 'INVALID', field, details: { reason: 'invalid_id', prefix } });
      return id;
    };
    if (input.customer_group_id) {
      const id = decode('cgr', input.customer_group_id, 'customer_group_id');
      conditions.push(
        sql`id in (select price_list_id from price_list_assignment where customer_group_id = ${id}::uuid)`,
      );
    }
    if (input.customer_id) {
      const id = decode('cus', input.customer_id, 'customer_id');
      conditions.push(
        sql`id in (select price_list_id from price_list_assignment where customer_id = ${id}::uuid)`,
      );
    }
    if (input.has_variant_id) {
      const id = decode('var', input.has_variant_id, 'has_variant_id');
      conditions.push(
        sql`id in (select price_list_id from price_list_entry where variant_id = ${id}::uuid)`,
      );
    }
    const base = sql.join(conditions, sql` and `);
    const found = await db.execute<{ id: string }>(sql`
      select id, lower(name) as name_key, priority, updated_at, valid_from from price_list
      where ${base} and ${after ? keysetWhere(spec.sort, after, SORT_COLUMNS) : sql`true`}
      order by ${orderBy(spec.sort, SORT_COLUMNS)}
      limit ${spec.first + 1}`);
    const cursorSort = spec.sort.map((key) =>
      key.field === 'name' ? { ...key, field: 'name_key' } : key,
    );
    const page = buildPage(found.rows, { ...spec, sort: cursorSort }, cursorQuery, context.cursors);
    let total: number | undefined;
    if (spec.includeTotal) {
      const counted = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from price_list where ${base}`,
      );
      total = Number(counted.rows[0]?.n ?? 0);
    }
    const ids = page.items.map((item) => item.id);
    const rows =
      ids.length === 0
        ? []
        : await db
            .select()
            .from(schema.priceList)
            .where(
              sql`${schema.priceList.id} in (${sql.join(
                ids.map((id) => sql`${id}::uuid`),
                sql`, `,
              )})`,
            );
    const assignments =
      ids.length === 0
        ? []
        : await db
            .select()
            .from(schema.priceListAssignment)
            .where(
              sql`${schema.priceListAssignment.price_list_id} in (${sql.join(
                ids.map((id) => sql`${id}::uuid`),
                sql`, `,
              )})`,
            );
    const byList = new Map<string, AssignmentRowFull[]>();
    for (const row of assignments) {
      byList.set(row.price_list_id, [...(byList.get(row.price_list_id) ?? []), row]);
    }
    const byId = new Map(rows.map((row) => [row.id, row]));
    const at = deps.now();
    return {
      items: ids.flatMap((id) => {
        const row = byId.get(id);
        return row ? [presentList(row, byList.get(id) ?? [], at)] : [];
      }),
      page_info: page.page_info,
      ...(total === undefined ? {} : { total_count: total }),
    };
  };

  const get: OperationHandler<typeof priceListGet> = async (input, context) => {
    environmentOf(context);
    const row = await findList(input.id);
    await channelGate(deps, context).assertReadable(row);
    return presentDetail(row, deps.now());
  };

  const create: OperationHandler<typeof priceListCreate> = async (input, context) => {
    const environment = environmentOf(context);
    const gate = channelGate(deps, context);
    const at = deps.now();
    // The currency defaults to the channel's; an unbound list names it.
    let currency = input.currency;
    if (currency === undefined) {
      if (!input.channel_id) throw new ApiError({ code: 'REQUIRED', field: 'currency' });
      currency = (await channelOf(input.channel_id, 'channel_id')).currency;
    }
    // Currency must exist (F05 reference data).
    const [ccy] = await db
      .select({ code: schema.currency.code })
      .from(schema.currency)
      .where(sql`${schema.currency.code} = ${currency}`)
      .limit(1);
    if (!ccy) throw new ApiError({ code: 'INVALID_REFERENCE', field: 'currency' });
    // S-03: plan limit before creating (BR-F12-57).
    const planLimit = await deps.entitlements.limit(environment.organizationId, 'price_lists.max');
    const max = Math.min(planLimit ?? MAX_PRICE_LISTS, MAX_PRICE_LISTS);
    const [counted] = await db
      .execute<{ n: string }>(sql`select count(*)::text as n from price_list`)
      .then((result) => result.rows);
    if (Number(counted?.n ?? 0) >= max)
      throw new ApiError({
        code: 'PLAN_LIMIT_EXCEEDED',
        details: { limit: 'price_lists.max', max },
      });
    const values = await normalize(
      input,
      {
        currency,
        type: input.type ?? 'override',
        adjust_percent: null,
        promotion_policy: input.promotion_policy ?? 'exclusive',
        allow_catalogue_promotions: input.allow_catalogue_promotions ?? false,
        valid_from: null,
        valid_until: null,
        channel_id: null,
      },
      gate,
    );
    const code = input.code ?? (slugify(input.name).slice(0, 64) || 'price-list');
    const actor = context.principal.actor;
    const row = await guarded(async () => {
      const [inserted] = await db
        .insert(schema.priceList)
        .values({
          ...values,
          name: values.name ?? input.name,
          code,
          currency,
          status: input.activate ? 'active' : 'draft',
          created_by_type: actor.type as never,
          created_by_id: actor.id,
          updated_by_type: actor.type as never,
          updated_by_id: actor.id,
        })
        .returning();
      return inserted as PriceListRow;
    });
    if (input.assignments && input.assignments.length > 0)
      await addAssignees(context, row.id, input.assignments, 'assignments');
    const draft = { ...row, status: 'draft' as const };
    const current = await announceBoundary(context, draft, row, at);
    await emitListEvent(context, 'price_list.created', current, at);
    await audit(deps, context, {
      operation: 'price_list.create',
      action: 'create',
      resource: { type: 'price_list', id: row.id, display: row.name },
      before: null,
      after: current,
    });
    invalidateAfterCommit(context);
    return presentDetail(current, at);
  };

  const update: OperationHandler<typeof priceListUpdate> = async (input, context) => {
    environmentOf(context);
    const gate = channelGate(deps, context);
    const at = deps.now();
    const before = await findList(input.id, { lock: true });
    await gate.assertReadable(before);
    await gate.assertWritable(before.channel_id, 'id');
    assertExpectedVersion(before.version, input.expected_version);
    if (input.currency !== undefined && input.currency !== before.currency)
      throw priceListError('PRICE_LIST_CURRENCY_IMMUTABLE', 'currency');
    const values = await normalize(input, before, gate);
    const changes = diffFields(before, { ...before, ...values }, DIFFED);
    if (Object.keys(changes).length === 0) return presentDetail(before, at);
    const actor = context.principal.actor;
    const updated = await guarded(async () => {
      const [row] = await db
        .update(schema.priceList)
        .set({
          ...values,
          version: sql`${schema.priceList.version} + 1`,
          updated_at: at,
          updated_by_type: actor.type,
          updated_by_id: actor.id,
        })
        .where(sql`${schema.priceList.id} = ${before.id}`)
        .returning();
      return row as PriceListRow;
    });
    const current = await announceBoundary(context, before, updated, at);
    await emitListEvent(context, 'price_list.updated', current, at, changes);
    await audit(deps, context, {
      operation: 'price_list.update',
      action: 'update',
      resource: { type: 'price_list', id: current.id, display: current.name },
      before,
      after: current,
    });
    invalidateAfterCommit(context);
    return presentDetail(current, at);
  };

  const TRANSITIONS = {
    activate: { from: ['draft'], to: 'active' },
    deactivate: { from: ['active'], to: 'draft' },
    archive: { from: ['draft', 'active'], to: 'archived' },
    unarchive: { from: ['archived'], to: 'draft' },
  } as const;

  function transition(verb: keyof typeof TRANSITIONS) {
    return async (
      input: { id: string; expected_version?: number | undefined },
      context: OperationContext,
    ) => {
      environmentOf(context);
      const gate = channelGate(deps, context);
      const at = deps.now();
      const before = await findList(input.id, { lock: true });
      await gate.assertReadable(before);
      await gate.assertWritable(before.channel_id, 'id');
      assertExpectedVersion(before.version, input.expected_version);
      const rule = TRANSITIONS[verb];
      if (before.status === rule.to) return presentDetail(before, at);
      if (!(rule.from as readonly string[]).includes(before.status))
        throw new ApiError({
          code: 'STATE_TRANSITION',
          field: 'id',
          details: { from: before.status, to: rule.to },
        });
      const actor = context.principal.actor;
      const [updated] = (await db
        .update(schema.priceList)
        .set({
          status: rule.to,
          version: sql`${schema.priceList.version} + 1`,
          updated_at: at,
          updated_by_type: actor.type,
          updated_by_id: actor.id,
        })
        .where(sql`${schema.priceList.id} = ${before.id}`)
        .returning()) as [PriceListRow];
      const current = await announceBoundary(context, before, updated, at);
      await emitListEvent(context, 'price_list.updated', current, at, {
        status: [before.status, current.status],
      });
      await audit(deps, context, {
        operation: `price_list.${verb}`,
        action: 'update',
        resource: { type: 'price_list', id: current.id, display: current.name },
        before,
        after: current,
      });
      invalidateAfterCommit(context);
      return presentDetail(current, at);
    };
  }

  const remove: OperationHandler<typeof priceListDelete> = async (input, context) => {
    environmentOf(context);
    const gate = channelGate(deps, context);
    const before = await findList(input.id, { lock: true });
    await gate.assertReadable(before);
    await gate.assertWritable(before.channel_id, 'id');
    // BR-F12-56: lists used in orders are archived, not deleted.
    if (await deps.usage.isUsed(before.id))
      throw new ApiError({
        code: 'DEPENDENCY',
        field: 'id',
        details: { reason: 'used_in_orders', alternative: 'price_list.archive' },
      });
    await db.delete(schema.priceList).where(sql`${schema.priceList.id} = ${before.id}`);
    await emit(context, 'price_list.deleted', before.id, {
      id: listPublicId(before.id),
      code: before.code,
      name: before.name,
    });
    await audit(deps, context, {
      operation: 'price_list.delete',
      action: 'delete',
      resource: { type: 'price_list', id: before.id, display: before.name },
      before,
      after: null,
    });
    invalidateAfterCommit(context);
    return { ok: true as const };
  };

  const setAssignments: OperationHandler<typeof priceListSetAssignments> = async (
    input,
    context,
  ) => {
    environmentOf(context);
    const gate = channelGate(deps, context);
    const row = await findList(input.id, { lock: true });
    await gate.assertReadable(row);
    await gate.assertWritable(row.channel_id, 'id');
    const existing = await assignmentsOfList(row.id);
    const removed: AssignmentRowFull[] = [];
    for (const [index, ref] of (input.remove ?? []).entries()) {
      const key = assigneeKey(ref, `remove.${String(index)}`);
      const match = existing.find(
        (a) =>
          a.assignee_type === key.type &&
          (key.type === 'channel_audience' ||
            (key.type === 'customer_group' ? a.customer_group_id : a.customer_id) === key.id),
      );
      if (!match) throw new ApiError({ code: 'NOT_FOUND', field: `remove.${String(index)}` });
      removed.push(match);
    }
    if (removed.length > 0) {
      await db.delete(schema.priceListAssignment).where(
        sql`${schema.priceListAssignment.id} in (${sql.join(
          removed.map((a) => sql`${a.id}::uuid`),
          sql`, `,
        )})`,
      );
    }
    const added = await addAssignees(context, row.id, input.add ?? [], 'add');
    const after = await assignmentsOfList(row.id);
    if (added.length + removed.length > 0) {
      await emit(context, 'price_list.assignment_changed', row.id, {
        price_list_id: listPublicId(row.id),
        added: added.map(assigneeEventRef),
        removed: removed.map(assigneeEventRef),
      });
      await audit(deps, context, {
        operation: 'price_list.set_assignments',
        action: 'update',
        resource: { type: 'price_list', id: row.id, display: row.name },
        before: { assignments: existing.map(presentAssignment) },
        after: { assignments: after.map(presentAssignment) },
      });
      invalidateAfterCommit(context);
    }
    return { assignments: after.map(presentAssignment) };
  };

  return {
    list,
    get,
    create,
    update,
    activate: transition('activate') satisfies OperationHandler<typeof priceListActivate>,
    deactivate: transition('deactivate') satisfies OperationHandler<typeof priceListDeactivate>,
    archive: transition('archive') satisfies OperationHandler<typeof priceListArchive>,
    unarchive: transition('unarchive') satisfies OperationHandler<typeof priceListUnarchive>,
    remove,
    setAssignments,
  };
}
