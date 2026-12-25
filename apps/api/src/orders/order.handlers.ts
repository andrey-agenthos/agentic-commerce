import {
  ApiError,
  assertExpectedVersion,
  FILTER_OPS,
  NOTE_EDIT_WINDOW_MS,
  orderError,
  resolveList,
  type ListSpec,
  type Order,
  type orderAddNote,
  type orderDeleteNote,
  type orderGet,
  type orderList,
  type orderNumberSequenceGet,
  type orderTimeline,
  type orderUpdateMeta,
  type orderUpdateNote,
} from '@commerce/contracts';
import { and, db, eq, isNull, schema, sql, type SQL } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { environmentOf, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { OrderNumberSequences, renderWithPrefix, sequenceKeyOf } from './numbering.js';
import type { OrderDependencies } from './ports.js';
import {
  eventData,
  loadView,
  ordersByIds,
  presentEvent,
  presentOrder,
  presentSummaries,
} from './present.js';
import {
  actorColumns,
  chnId,
  emitOrder,
  findChannel,
  findOrder,
  idList,
  invalid,
  notFound,
  ordId,
  recordEvent,
  unique,
  uuidOf,
  type OrderRow,
} from './support.js';

// F18 §9.2 orders, read & general (slice F18.1): list, get, timeline, notes, tags and metadata,
// and where the number sequences stand (§9.9).

type ListInput = Parameters<OperationHandler<typeof orderList>>[0];
type MetaInput = Parameters<OperationHandler<typeof orderUpdateMeta>>[0];

const LIST_SPEC: ListSpec = {
  filters: {
    number: FILTER_OPS.text,
    status: ['eq', 'neq', 'in', 'nin'],
    origin: ['eq', 'neq', 'in', 'nin'],
    channel_id: ['eq', 'in', 'nin'],
    customer_id: ['eq', 'in', 'is_null'],
    customer_email: ['eq', 'contains', 'starts_with'],
    charge_status: ['eq', 'neq', 'in', 'nin'],
    authorize_status: ['eq', 'neq', 'in', 'nin'],
    refund_status: ['eq', 'neq', 'in', 'nin'],
    shipment_status: ['eq', 'neq', 'in', 'nin'],
    delivery_type: ['eq', 'neq', 'in', 'nin'],
    risk_level: ['eq', 'neq', 'in', 'nin'],
    is_on_hold: ['eq'],
    is_test: ['eq'],
    total_gross: FILTER_OPS.number,
    placed_at: FILTER_OPS.ordered,
    currency: ['eq', 'in'],
  },
  sortable: ['number', 'placed_at', 'total_gross', 'customer', 'status', 'updated_at'],
  defaultSort: [{ field: 'placed_at', direction: 'desc' }],
};

const PLACED = sql`coalesce(o.placed_at, o.created_at)`;
const SORT_COLUMNS: SortColumns = {
  id: sql`o.id`,
  number: sql`coalesce(o.number, o.draft_number, '')`,
  placed_at: PLACED,
  total_gross: sql`o.total_gross_amount`,
  customer: sql`lower(coalesce(o.customer_email::text, ''))`,
  status: sql`o.status`,
  updated_at: sql`o.updated_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`o.id`, type: 'uuid', prefix: 'ord' },
  external_reference: { expr: sql`o.external_reference`, type: 'text' },
  created_at: { expr: sql`o.created_at`, type: 'timestamp' },
  updated_at: { expr: sql`o.updated_at`, type: 'timestamp' },
  number: { expr: sql`o.number`, type: 'text' },
  status: { expr: sql`o.status`, type: 'text' },
  origin: { expr: sql`o.origin`, type: 'text' },
  channel_id: { expr: sql`o.channel_id`, type: 'uuid', prefix: 'chn' },
  customer_id: { expr: sql`o.customer_id`, type: 'uuid', prefix: 'cus' },
  customer_email: { expr: sql`o.customer_email::text`, type: 'text' },
  charge_status: { expr: sql`o.charge_status`, type: 'text' },
  authorize_status: { expr: sql`o.authorize_status`, type: 'text' },
  refund_status: { expr: sql`o.refund_status`, type: 'text' },
  shipment_status: { expr: sql`o.shipment_status`, type: 'text' },
  delivery_type: { expr: sql`o.delivery_type`, type: 'text' },
  risk_level: { expr: sql`o.risk_level`, type: 'text' },
  is_on_hold: { expr: sql`o.is_on_hold`, type: 'boolean' },
  is_test: { expr: sql`o.is_test`, type: 'boolean' },
  total_gross: { expr: sql`o.total_gross_amount`, type: 'number' },
  placed_at: { expr: sql`o.placed_at`, type: 'timestamp' },
  currency: { expr: sql`o.currency`, type: 'text' },
};

const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

/** `search` (§9.2.1): `#1042` is the number exactly; otherwise a case-insensitive contains. */
function searchCondition(search: string | undefined): SQL {
  const text = search?.trim();
  if (!text) return sql`true`;
  if (text.startsWith('#')) return sql`o.number = ${text.slice(1)}`;
  const like = `%${escapeLike(text.toLowerCase())}%`;
  return sql`(
    lower(coalesce(o.number, '')) like ${like}
    or lower(o.customer_email::text) like ${like}
    or lower(coalesce(o.customer_phone, '')) like ${like}
    or lower(coalesce(o.external_reference, '')) like ${like}
    or lower(coalesce(o.billing_address->>'first_name', '') || ' ' || coalesce(o.billing_address->>'last_name', '')) like ${like}
    or lower(coalesce(o.shipping_address->>'first_name', '') || ' ' || coalesce(o.shipping_address->>'last_name', '')) like ${like}
    or lower(coalesce(o.shipping_address->>'city', '')) like ${like}
    or lower(coalesce(o.shipping_address->>'postal_code', '')) like ${like}
    or exists (select 1 from order_line l where l.order_id = o.id and lower(coalesce(l.sku, '')) like ${like})
  )`;
}

const textList = (values: readonly string[]) =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );

function listConditions(input: ListInput, allowed: ReadonlySet<string> | null): SQL {
  const parts: SQL[] = [];
  const statuses = input.status ?? [];
  parts.push(
    statuses.length > 0 ? sql`o.status in (${textList(statuses)})` : sql`o.status <> 'draft'`,
  );
  if (allowed !== null) {
    parts.push(allowed.size === 0 ? sql`false` : sql`o.channel_id in (${idList([...allowed])})`);
  }
  if (input.channel_ids && input.channel_ids.length > 0) {
    const ids = input.channel_ids.map((ref, index) => {
      const id = uuidOf('chn', ref);
      if (id === undefined) throw invalid(`channel_ids[${String(index)}]`, 'invalid_id');
      return id;
    });
    parts.push(sql`o.channel_id in (${idList(ids)})`);
  }
  const tags = (values: readonly string[]) =>
    sql`array[${textList(values.map((tag) => tag.trim().toLowerCase()))}]::text[]`;
  if (input.tags_any?.length) parts.push(sql`o.tags && ${tags(input.tags_any)}`);
  if (input.tags_all?.length) parts.push(sql`o.tags @> ${tags(input.tags_all)}`);
  if (input.tags_none?.length) parts.push(sql`not (o.tags && ${tags(input.tags_none)})`);
  if (input.country?.length) {
    parts.push(
      sql`upper(coalesce(o.shipping_address->>'country', o.billing_address->>'country')) in (${textList(
        input.country.map((code) => code.toUpperCase()),
      )})`,
    );
  }
  return sql.join(parts, sql` and `);
}

/** Lowercased, trimmed, unique tags (§5.1 `tags`). */
function normalizeTags(values: readonly string[], field: string): string[] {
  const out: string[] = [];
  for (const [index, raw] of values.entries()) {
    const tag = raw.trim().toLowerCase();
    if (tag === '' || tag.length > 64) throw invalid(`${field}[${String(index)}]`, 'invalid_tag');
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
}

/** `metadata` patch semantics (01 §4): `null` deletes a key. */
function mergeMetadata(
  current: Record<string, unknown>,
  patch: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (patch === undefined) return current;
  const removed = new Set(
    Object.entries(patch)
      .filter(([, value]) => value === null)
      .map(([key]) => key),
  );
  return Object.fromEntries(
    Object.entries({ ...current, ...patch }).filter(([key]) => !removed.has(key)),
  );
}

const MAX_METADATA_BYTES = 8192;

export function orderHandlers(deps: OrderDependencies) {
  /** The order as the caller sees it. */
  const present = async (order: OrderRow, context: OperationContext): Promise<Order> =>
    presentOrder(await loadView(order), context.principal.permissions);

  /** Bumps the version after a change of the commercial record or its annotations. */
  const touch = async (
    orderId: string,
    context: OperationContext,
    set: Record<string, unknown>,
  ) => {
    const [row] = await db
      .update(schema.salesOrder)
      .set({
        ...set,
        version: sql`${schema.salesOrder.version} + 1`,
        updated_at: deps.now(),
        ...actorColumns(context),
      })
      .where(eq(schema.salesOrder.id, orderId))
      .returning();
    if (!row) throw notFound('id');
    return row;
  };

  /**
   * The timeline and notes of a draft are the ones the order keeps after completion (§12.6): a
   * caller who may work on drafts reaches them with the same operations.
   */
  const withDrafts = (context: OperationContext, action: 'read' | 'write') => ({
    includeDrafts: context.principal.permissions.has(`draft_orders:${action}`),
  });

  /** A note event the caller may change (author or `orders:manage_notes`, 24 h window). */
  const editableNote = async (context: OperationContext, ref: string) => {
    const environment = environmentOf(context);
    const id = uuidOf('oev', ref);
    if (id === undefined) throw notFound('event_id');
    const [note] = await db
      .select()
      .from(schema.orderEvent)
      .where(
        and(
          eq(schema.orderEvent.id, id),
          eq(schema.orderEvent.type, 'note_added'),
          isNull(schema.orderEvent.deleted_at),
        ),
      )
      .limit(1);
    if (!note) throw notFound('event_id');
    // The channel guard of the order applies to its notes as well.
    const order = await findOrder(deps, context, environment.id, ordId(note.order_id), {
      field: 'event_id',
      lock: true,
      ...withDrafts(context, 'write'),
    });
    const actor = context.principal.actor;
    const isAuthor = note.actor_type === actor.type && note.actor_id === actor.id;
    if (!isAuthor && !context.principal.permissions.has('orders:manage_notes')) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        details: { required: ['orders:manage_notes'] },
      });
    }
    if (deps.now().getTime() - note.occurred_at.getTime() > NOTE_EDIT_WINDOW_MS) {
      throw orderError('NOTE_EDIT_WINDOW_PASSED', 'event_id');
    }
    return { note, order };
  };

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const allowed = await deps.channels.allowed(context);
      const cursorQuery = {
        op: 'order.list',
        search: list.search,
        filter: [
          input.filter ?? null,
          input.status ?? null,
          input.channel_ids ?? null,
          input.tags_any ?? null,
          input.tags_all ?? null,
          input.tags_none ?? null,
          input.country ?? null,
        ],
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const where = sql`o.environment_id = ${environment.id}
        and ${predicateToSql(list.filter, FILTER_COLUMNS)}
        and ${listConditions(input, allowed)}
        and ${searchCondition(list.search)}`;
      const found = await db.execute<Record<string, unknown> & { id: string }>(sql`
        select o.id, coalesce(o.number, o.draft_number, '') as number, ${PLACED} as placed_at,
               o.total_gross_amount as total_gross,
               lower(coalesce(o.customer_email::text, '')) as customer, o.status, o.updated_at
        from sales_order o
        where ${where}
          and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      const rows = await ordersByIds(page.items.map((row) => row.id));
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from sales_order o where ${where}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: await presentSummaries(rows),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof orderList>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      return present(await findOrder(deps, context, environment.id, input.id), context);
    }) satisfies OperationHandler<typeof orderGet>,

    timeline: (async (input, context) => {
      const environment = environmentOf(context);
      const order = await findOrder(
        deps,
        context,
        environment.id,
        input.id,
        withDrafts(context, 'read'),
      );
      const list = resolveList(input, {
        sortable: ['occurred_at'],
        defaultSort: [{ field: 'occurred_at', direction: 'desc' }],
      });
      const cursorQuery = {
        op: 'order.timeline',
        filter: [order.id, input.types ?? null],
        sort: list.sort,
      };
      const columns: SortColumns = { id: sql`id`, occurred_at: sql`occurred_at` };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const found = await db.execute<{ id: string; occurred_at: Date }>(sql`
        select id, occurred_at from order_event
        where environment_id = ${environment.id} and order_id = ${order.id} and deleted_at is null
          ${input.types && input.types.length > 0 ? sql`and type in (${textList(input.types)})` : sql``}
          and ${after ? keysetWhere(list.sort, after, columns) : sql`true`}
        order by ${orderBy(list.sort, columns)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      const ids = page.items.map((row) => row.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.orderEvent)
              .where(sql`${schema.orderEvent.id} in (${idList(ids)})`);
      const byId = new Map(rows.map((row) => [row.id, row]));
      return {
        items: ids.flatMap((id) => {
          const row = byId.get(id);
          return row ? [presentEvent(row)] : [];
        }),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof orderTimeline>,

    addNote: (async (input, context) => {
      const environment = environmentOf(context);
      const order = await findOrder(deps, context, environment.id, input.id, {
        lock: true,
        ...withDrafts(context, 'write'),
      });
      if (input.notify_customer && !input.is_customer_visible) {
        throw invalid('notify_customer', 'requires_customer_visible');
      }
      const message = input.message.trim();
      if (message === '') throw invalid('message', 'blank');
      const row = await recordEvent(context, order, 'note_added', {
        occurred_at: deps.now(),
        message,
        is_customer_visible: input.is_customer_visible,
        data: { notify_customer: input.notify_customer },
      });
      await writeAudit(deps.audit, context, {
        operation: 'order.add_note',
        action: 'create',
        resource: {
          type: 'order_note',
          id: row.id,
          parent: { type: 'order', id: order.id },
        },
        after: { message, is_customer_visible: input.is_customer_visible },
      });
      // Integrations hear of an order once it is placed (§8.6).
      if (order.status !== 'draft') {
        await emitOrder(
          context,
          'order.note_added',
          order.id,
          {
            order_id: ordId(order.id),
            event_id: presentEvent(row).id,
            message,
            is_customer_visible: input.is_customer_visible,
            notify_customer: input.notify_customer,
            author: { type: row.actor_type, id: row.actor_id },
          },
          { channelId: order.channel_id, isTest: order.is_test },
        );
      }
      return presentEvent(row);
    }) satisfies OperationHandler<typeof orderAddNote>,

    updateNote: (async (input, context) => {
      const { note, order } = await editableNote(context, input.event_id);
      const message = input.message.trim();
      if (message === '') throw invalid('message', 'blank');
      const visible = input.is_customer_visible ?? note.is_customer_visible;
      const [updated] = await db
        .update(schema.orderEvent)
        .set({ message, is_customer_visible: visible, edited_at: deps.now() })
        .where(eq(schema.orderEvent.id, note.id))
        .returning();
      await recordEvent(context, order, 'note_updated', {
        data: { event_id: presentEvent(note).id },
      });
      await writeAudit(deps.audit, context, {
        operation: 'order.update_note',
        action: 'update',
        resource: { type: 'order_note', id: note.id, parent: { type: 'order', id: order.id } },
        before: { message: note.message, is_customer_visible: note.is_customer_visible },
        after: { message, is_customer_visible: visible },
      });
      const view = presentEvent(updated as schema.OrderEventRow);
      // Integrations hear of an order once it is placed (§8.6).
      if (order.status !== 'draft') {
        await emitOrder(
          context,
          'order.note_updated',
          order.id,
          {
            order_id: ordId(order.id),
            event_id: view.id,
            message,
            is_customer_visible: visible,
            author: { type: note.actor_type, id: note.actor_id },
          },
          { channelId: order.channel_id, isTest: order.is_test },
        );
      }
      return view;
    }) satisfies OperationHandler<typeof orderUpdateNote>,

    deleteNote: (async (input, context) => {
      const { note, order } = await editableNote(context, input.event_id);
      // Kept for the audit trail (§5.4): hidden from the timeline, not removed.
      await db
        .update(schema.orderEvent)
        .set({ deleted_at: deps.now() })
        .where(eq(schema.orderEvent.id, note.id));
      await recordEvent(context, order, 'note_deleted', {
        data: { event_id: presentEvent(note).id },
      });
      await writeAudit(deps.audit, context, {
        operation: 'order.delete_note',
        action: 'delete',
        resource: { type: 'order_note', id: note.id, parent: { type: 'order', id: order.id } },
        before: { message: note.message, is_customer_visible: note.is_customer_visible },
      });
      // Integrations hear of an order once it is placed (§8.6).
      if (order.status !== 'draft') {
        await emitOrder(
          context,
          'order.note_updated',
          order.id,
          {
            order_id: ordId(order.id),
            event_id: presentEvent(note).id,
            is_customer_visible: note.is_customer_visible,
            author: { type: note.actor_type, id: note.actor_id },
          },
          { channelId: order.channel_id, isTest: order.is_test },
        );
      }
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof orderDeleteNote>,

    updateMeta: (async (input: MetaInput, context) => {
      const environment = environmentOf(context);
      const current = await findOrder(deps, context, environment.id, input.id, { lock: true });
      assertExpectedVersion(current.version, input.expected_version);
      const set: Partial<typeof schema.salesOrder.$inferInsert> = {};
      const metadata = mergeMetadata(current.metadata, input.metadata);
      const privateMetadata = mergeMetadata(current.private_metadata, input.private_metadata);
      for (const [field, value] of [
        ['metadata', metadata],
        ['private_metadata', privateMetadata],
      ] as const) {
        if (JSON.stringify(value).length > MAX_METADATA_BYTES) throw invalid(field, 'too_large');
      }
      if (input.metadata !== undefined) set.metadata = metadata;
      if (input.private_metadata !== undefined) set.private_metadata = privateMetadata;
      if (input.tags_add !== undefined || input.tags_remove !== undefined) {
        const add = normalizeTags(input.tags_add ?? [], 'tags_add');
        const remove = new Set(normalizeTags(input.tags_remove ?? [], 'tags_remove'));
        const tags = [...current.tags.filter((tag) => !remove.has(tag))];
        for (const tag of add) if (!tags.includes(tag) && !remove.has(tag)) tags.push(tag);
        if (tags.length > 50) throw invalid('tags_add', 'too_many_tags', { max: 50 });
        set.tags = tags;
      }
      if (input.external_reference !== undefined) {
        const reference = input.external_reference?.trim() || null;
        if (reference !== null && reference !== current.external_reference) {
          const [clash] = await db
            .select({ id: schema.salesOrder.id })
            .from(schema.salesOrder)
            .where(
              and(
                eq(schema.salesOrder.environment_id, environment.id),
                eq(schema.salesOrder.external_reference, reference),
              ),
            )
            .limit(1);
          if (clash && clash.id !== current.id) throw unique('external_reference');
        }
        set.external_reference = reference;
      }
      if (input.customer_note !== undefined) set.customer_note = input.customer_note;

      const fields = Object.keys(set) as (keyof typeof set)[];
      const changes: Record<string, [unknown, unknown]> = {};
      for (const field of fields) {
        const before = (current as Record<string, unknown>)[field] ?? null;
        const after = (set as Record<string, unknown>)[field] ?? null;
        if (JSON.stringify(before) !== JSON.stringify(after)) {
          changes[field] = field === 'private_metadata' ? [null, null] : [before, after];
        }
      }
      if (Object.keys(changes).length === 0) return present(current, context);
      const updated = await touch(current.id, context, set);
      await recordEvent(context, updated, 'metadata_updated', {
        data: { fields: Object.keys(changes) },
      });
      await writeAudit(deps.audit, context, {
        operation: 'order.update_meta',
        action: 'update',
        resource: { type: 'order', id: current.id, display: current.number ?? current.id },
        before: current,
        after: updated,
      });
      const view = await present(updated, context);
      await emitOrder(context, 'order.updated', updated.id, eventData(view), {
        channelId: updated.channel_id,
        changes,
        isTest: updated.is_test,
      });
      return view;
    }) satisfies OperationHandler<typeof orderUpdateMeta>,

    sequenceGet: (async (input, context) => {
      const environment = environmentOf(context);
      const numbering = await deps.numbering.numbering();
      const spec = numbering.formats[input.kind];
      let channelId: string | undefined;
      let channelCode: string | undefined;
      if (input.channel_id !== undefined) {
        const channel = await findChannel(input.channel_id);
        channelId = channel.id;
        channelCode = channel.code;
      }
      if (spec.scope === 'channel' && channelId === undefined) {
        throw new ApiError({
          code: 'REQUIRED',
          field: 'channel_id',
          details: { reason: 'required_by_scope' },
        });
      }
      const allocation = {
        numbering,
        environmentKind: environment.kind,
        at: deps.now(),
        ...(channelId === undefined ? {} : { channelId }),
        ...(channelCode === undefined ? {} : { channelCode }),
      };
      const { key } = sequenceKeyOf(input.kind, allocation);
      const last = await new OrderNumberSequences().lastAllocated({ kind: input.kind, ...key });
      const next = Math.max(spec.start, last + 1);
      return {
        kind: input.kind,
        scope_key: key.scopeKey === 'environment' ? 'environment' : chnId(key.scopeKey),
        current_period: key.periodKey,
        next_value: next,
        preview: renderWithPrefix(spec.format, next, allocation),
      };
    }) satisfies OperationHandler<typeof orderNumberSequenceGet>,
  };
}
