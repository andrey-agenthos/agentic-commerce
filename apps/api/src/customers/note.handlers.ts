import {
  ApiError,
  MAX_PINNED_NOTES,
  assertExpectedVersion,
  customerError,
  decodePublicId,
  resolveList,
  type customerNoteCreate,
  type customerNoteDelete,
  type customerNoteList,
  type customerNoteUpdate,
} from '@commerce/contracts';
import { and, db, eq, newId, schema, sql } from '@commerce/db';
import { emit, environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { assertEditable, findCustomer, recordTimeline } from './lookup.js';
import type { CustomerDependencies } from './ports.js';
import { cnt, cus, decodeOrderId, presentNote } from './present.js';

// F14 §9.3 notes (slice F14.1): staff notes of a customer, pinned first.

type NoteRow = schema.CustomerNoteRow;

async function findNote(
  environmentId: string,
  ref: string,
  options: { lock?: boolean } = {},
): Promise<NoteRow> {
  const id = decodePublicId('cnt', ref);
  if (id === undefined) throw notFound('id');
  const query = db
    .select()
    .from(schema.customerNote)
    .where(
      and(
        eq(schema.customerNote.environment_id, environmentId),
        eq(schema.customerNote.id, id),
        sql`${schema.customerNote.deleted_at} is null`,
      ),
    )
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound('id');
  return row;
}

async function pinnedCount(environmentId: string, customerId: string, ignoreId?: string) {
  const counted = await db.execute<{ n: string }>(sql`select count(*)::text as n from customer_note
    where environment_id = ${environmentId} and customer_id = ${customerId}
      and is_pinned and deleted_at is null ${ignoreId ? sql`and id <> ${ignoreId}` : sql``}`);
  return Number(counted.rows[0]?.n ?? 0);
}

/** Notes are edited by their author; `customers:delete` also covers the notes of others (§9.3). */
function assertMayChange(note: NoteRow, context: OperationContext): void {
  const author = note.created_by_id;
  if (
    author === context.principal.actor.id ||
    context.principal.permissions.has('customers:delete')
  ) {
    return;
  }
  throw new ApiError({
    code: 'PERMISSION_DENIED',
    details: { required: ['customers:delete'], reason: 'not_the_author' },
  });
}

const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  pinned: sql`(is_pinned)::int`,
  created_at: sql`created_at`,
};

export function noteHandlers(deps: CustomerDependencies) {
  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const customer = await findCustomer(environment.id, input.customer_id, {
        field: 'customer_id',
      });
      const list = resolveList(input, {
        sortable: ['pinned', 'created_at'],
        defaultSort: [
          { field: 'pinned', direction: 'desc' },
          { field: 'created_at', direction: 'desc' },
        ],
      });
      const cursorQuery = { op: 'customer.note_list', filter: customer.id, sort: list.sort };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const found = await db.execute<{ id: string; pinned: number; created_at: Date }>(sql`
        select id, (is_pinned)::int as pinned, created_at from customer_note
        where environment_id = ${environment.id} and customer_id = ${customer.id} and deleted_at is null
          and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      const ids = page.items.map((row) => row.id);
      const rows = ids.length
        ? await db
            .select()
            .from(schema.customerNote)
            .where(
              sql`${schema.customerNote.id} in (${sql.join(
                ids.map((id) => sql`${id}::uuid`),
                sql`, `,
              )})`,
            )
        : [];
      const byId = new Map(rows.map((row) => [row.id, row]));
      return {
        items: ids.flatMap((id) => {
          const row = byId.get(id);
          return row ? [presentNote(row)] : [];
        }),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof customerNoteList>,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      const customer = await findCustomer(environment.id, input.customer_id, {
        lock: true,
        field: 'customer_id',
      });
      assertEditable(customer);
      let orderId: string | null = null;
      if (input.order_id !== undefined && input.order_id !== null) {
        // F18 `sales_order` is not built yet: the reference is checked for its shape only.
        orderId = decodeOrderId(input.order_id) ?? null;
        if (orderId === null) throw invalid('order_id', 'invalid_id');
      }
      const body = input.body.trim();
      if (body.length === 0) throw invalid('body', 'required');
      if (input.is_pinned && (await pinnedCount(environment.id, customer.id)) >= MAX_PINNED_NOTES) {
        throw customerError('PIN_LIMIT', 'is_pinned', { limit: MAX_PINNED_NOTES });
      }
      const [row] = await db
        .insert(schema.customerNote)
        .values({
          id: newId(),
          environment_id: environment.id,
          customer_id: customer.id,
          body,
          is_pinned: input.is_pinned === true,
          order_id: orderId,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await recordTimeline(environment.id, customer.id, 'note_added', context, {
        data: { note_id: row.id },
        ...(orderId === null ? {} : { orderId }),
      });
      await writeAudit(deps.audit, context, {
        operation: 'customer.note_create',
        action: 'create',
        resource: {
          type: 'customer_note',
          id: row.id,
          parent: { type: 'customer', id: customer.id },
        },
        after: row,
      });
      await emit(context, 'customer.note.created', row.id, {
        customer_id: cus(customer.id),
        note_id: cnt(row.id),
        author: { type: row.created_by_type, id: row.created_by_id },
        body: row.body,
      });
      return presentNote(row);
    }) satisfies OperationHandler<typeof customerNoteCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findNote(environment.id, input.id, { lock: true });
      assertMayChange(current, context);
      assertExpectedVersion(current.version, input.expected_version);
      const body = input.body === undefined ? undefined : input.body.trim();
      if (body !== undefined && body.length === 0) throw invalid('body', 'required');
      if (
        input.is_pinned === true &&
        !current.is_pinned &&
        (await pinnedCount(environment.id, current.customer_id, current.id)) >= MAX_PINNED_NOTES
      ) {
        throw customerError('PIN_LIMIT', 'is_pinned', { limit: MAX_PINNED_NOTES });
      }
      const [row] = await db
        .update(schema.customerNote)
        .set({
          ...(body === undefined ? {} : { body }),
          ...(input.is_pinned === undefined ? {} : { is_pinned: input.is_pinned }),
          version: sql`${schema.customerNote.version} + 1`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.customerNote.id, current.id))
        .returning();
      if (!row) throw notFound('id');
      await recordTimeline(environment.id, current.customer_id, 'note_updated', context, {
        data: { note_id: row.id },
      });
      await writeAudit(deps.audit, context, {
        operation: 'customer.note_update',
        action: 'update',
        resource: {
          type: 'customer_note',
          id: row.id,
          parent: { type: 'customer', id: row.customer_id },
        },
        before: current,
        after: row,
      });
      await emit(context, 'customer.note.updated', row.id, {
        customer_id: cus(row.customer_id),
        note_id: cnt(row.id),
        author: { type: row.created_by_type, id: row.created_by_id },
        body: row.body,
      });
      return presentNote(row);
    }) satisfies OperationHandler<typeof customerNoteUpdate>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findNote(environment.id, input.id, { lock: true });
      assertMayChange(current, context);
      await db
        .update(schema.customerNote)
        .set({
          deleted_at: new Date(),
          is_pinned: false,
          version: sql`${schema.customerNote.version} + 1`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.customerNote.id, current.id));
      await recordTimeline(environment.id, current.customer_id, 'note_deleted', context, {
        data: { note_id: current.id },
      });
      await writeAudit(deps.audit, context, {
        operation: 'customer.note_delete',
        action: 'delete',
        resource: {
          type: 'customer_note',
          id: current.id,
          parent: { type: 'customer', id: current.customer_id },
        },
        before: current,
      });
      await emit(context, 'customer.note.deleted', current.id, {
        customer_id: cus(current.customer_id),
        note_id: cnt(current.id),
        author: { type: current.created_by_type, id: current.created_by_id },
      });
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof customerNoteDelete>,
  };
}

export type NoteHandlers = ReturnType<typeof noteHandlers>;
