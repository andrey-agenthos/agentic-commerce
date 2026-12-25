import {
  ApiError,
  assetGet,
  decodePublicId,
  encodePublicId,
  orderError,
  resolveList,
  type ListSpec,
  type draftOrderSendInvoice,
  type orderInvoiceCreateCreditNote,
  type orderInvoiceDownload,
  type orderInvoiceGet,
  type orderInvoiceList,
  type orderInvoiceRequest,
  type orderInvoiceRetry,
  type orderInvoiceSend,
  type orderInvoiceUpdate,
  type orderInvoiceUpload,
  type orderInvoiceVoid,
} from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import { environmentOf, notFound, writeAudit } from '../attributes/support.js';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { invoke } from '../gateway/invoke.js';
import type { ServerMessages } from '../i18n/server-messages.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { parseDecimal, formatDecimal } from '../shipping/money.js';
import { draftStateOf, findDraft, missingOf } from './drafts.js';
import {
  attachInternalPdf,
  invoiceUrl,
  recordInvoiceFile,
  storeInvoiceFile,
  withPrivateAssets,
} from './invoice-files.js';
import {
  afterIssued,
  assertNoIssuedInvoice,
  createInvoiceRow,
  decimalsOf,
  invoiceOutput,
  issueInternally,
  latestIssuedInvoice,
  oin,
  presentInvoice,
  providerOf,
  recordInvoiceStep,
  sendInvoice,
  updateInvoice,
  type InvoiceRow,
} from './invoices.js';
import type { OrderDependencies } from './ports.js';
import { loadOrderSettings } from './settings.js';
import { findOrder, ordId as ord } from './support.js';

// F18 §9.7 invoice operations (slice F18.13). The provider hand-over for apps and connectors runs
// here, with the caller's context; the automatic rules (invoices.ts) leave those documents
// `requested` for the invoice job.

type OrderRow = schema.SalesOrderRow;

const LIST_SPEC: ListSpec = {
  filters: {
    number: ['eq', 'in', 'starts_with'],
    issued_on: ['lt', 'lte', 'gt', 'gte', 'between'],
  },
  sortable: ['created_at', 'issued_on', 'number'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`i.id`,
  created_at: sql`i.created_at`,
  issued_on: sql`i.issued_on`,
  number: sql`i.number`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`i.id`, type: 'uuid', prefix: 'oin' },
  external_reference: { expr: sql`i.external_id`, type: 'text' },
  created_at: { expr: sql`i.created_at`, type: 'timestamp' },
  updated_at: { expr: sql`i.updated_at`, type: 'timestamp' },
  number: { expr: sql`i.number`, type: 'text' },
  issued_on: { expr: sql`i.issued_on::timestamptz`, type: 'timestamp' },
};

const transition = (row: InvoiceRow) =>
  new ApiError({ code: 'STATE_TRANSITION', details: { status: row.status } });

export function invoiceHandlers(
  deps: OrderDependencies,
  handlers: OperationHandlers,
  messages?: ServerMessages,
) {
  /** The document and its order (locked; the order's channel scope applies). */
  async function findInvoice(
    context: OperationContext,
    reference: string,
    draftPermission: 'read' | 'complete' = 'complete',
  ): Promise<{ row: InvoiceRow; order: OrderRow }> {
    const environment = environmentOf(context);
    const id = decodePublicId('oin', reference);
    if (id === undefined) throw notFound('id');
    const [found] = await db
      .select()
      .from(schema.orderInvoice)
      .where(
        and(eq(schema.orderInvoice.environment_id, environment.id), eq(schema.orderInvoice.id, id)),
      )
      .limit(1);
    if (!found) throw notFound('id');
    const order = await findOrder(deps, context, environment.id, ord(found.order_id), {
      lock: true,
      // The proforma of a draft (`draft_order.send_invoice`) belongs to who works on drafts.
      includeDrafts: context.principal.permissions.has(`draft_orders:${draftPermission}`),
    }).catch((error: unknown) => {
      if (error instanceof ApiError && error.items[0]?.code === 'NOT_FOUND') throw notFound('id');
      throw error;
    });
    const [row] = await db
      .select()
      .from(schema.orderInvoice)
      .where(eq(schema.orderInvoice.id, id))
      .for('update');
    return { row: row ?? found, order };
  }

  async function assetOf(context: OperationContext, reference: string, field: string) {
    const id = decodePublicId('ast', reference);
    if (id === undefined) throw notFound(field);
    const asset = await invoke(
      handlers,
      assetGet,
      { id: reference },
      withPrivateAssets(context),
    ).catch((error: unknown) => {
      if (error instanceof ApiError && error.items[0]?.code === 'NOT_FOUND') {
        throw notFound(field);
      }
      throw error;
    });
    // An invoice carries the buyer's address: never a file with a public URL.
    if (asset.visibility !== 'private') {
      throw new ApiError({ code: 'INVALID', field, details: { reason: 'not_private' } });
    }
    return id;
  }

  /**
   * The PDF of a document with internal numbering. A failure keeps it `issued` without a file
   * (BR-F18-71): the number is taken, the invoice job tries again.
   */
  async function withPdf(
    row: InvoiceRow,
    order: OrderRow,
    context: OperationContext,
  ): Promise<InvoiceRow> {
    const now = deps.now();
    try {
      return await db.transaction(() =>
        attachInternalPdf(handlers, messages, row, order, context, now),
      );
    } catch (error) {
      console.error(`order_invoice ${row.id}: no PDF`, error);
      return updateInvoice(row, { attempts: row.attempts + 1 }, context, now);
    }
  }

  /**
   * Hands a `requested` (or retried) document to its provider (§8.16): the internal numbering
   * issues it; an app or connector answers `issued` (number, document) or `pending` (it calls
   * `order_invoice.update` later); a failure marks it `failed` with the reason.
   */
  async function handOver(
    row: InvoiceRow,
    order: OrderRow,
    context: OperationContext,
  ): Promise<InvoiceRow> {
    const now = deps.now();
    const settings = await loadOrderSettings(order.channel_id);
    if (row.provider === 'internal') {
      const numbered = await issueInternally(deps, row, order, context, now);
      return afterIssued(await withPdf(numbered, order, context), order, settings, context, now);
    }
    const corrects =
      row.corrects_invoice_id === null
        ? undefined
        : (
            await db
              .select()
              .from(schema.orderInvoice)
              .where(eq(schema.orderInvoice.id, row.corrects_invoice_id))
              .limit(1)
          )[0];
    const output = await invoiceOutput(row, order);
    const payload: Record<string, unknown> = {
      kind: row.kind,
      invoice_id: output.id,
      order: {
        id: ord(order.id),
        number: order.number,
        currency: order.currency,
        customer_email: order.customer_email,
        customer_locale: order.customer_locale,
        placed_at: order.placed_at?.toISOString() ?? null,
      },
      content: row.content_snapshot ?? {},
      corrects_invoice:
        corrects?.number && corrects.issued_on
          ? { number: corrects.number, issued_on: corrects.issued_on }
          : null,
      refund: row.refund_id === null ? null : { id: encodePublicId('rfd', row.refund_id) },
    };
    const attempts = row.attempts + 1;
    let answer;
    try {
      answer =
        row.provider === 'app' && row.app_id !== null
          ? await deps.invoiceProviders.generate({ appId: row.app_id, payload })
          : row.provider === 'integration' && row.integration_connection_id !== null
            ? await deps.invoiceProviders.createWithConnector({
                connectionId: row.integration_connection_id,
                payload,
              })
            : null;
    } catch (error) {
      answer = error instanceof Error ? error : new Error(String(error));
    }
    if (answer === null || answer instanceof Error) {
      const failed = await updateInvoice(
        row,
        {
          status: 'failed',
          attempts,
          error_message: (answer?.message ?? 'provider_missing').slice(0, 2000),
        },
        context,
        now,
      );
      await recordInvoiceStep('failed', failed, order, context, now);
      return failed;
    }
    if (answer.status === 'pending') {
      return updateInvoice(
        row,
        { status: 'requested', attempts, external_id: answer.external_id ?? null },
        context,
        now,
      );
    }
    const assetId = answer.pdf_base64
      ? await storeInvoiceFile(handlers, context, row, answer.pdf_base64)
      : null;
    if (assetId !== null) await recordInvoiceFile(row, assetId);
    const issued = await updateInvoice(
      row,
      {
        status: 'issued',
        attempts,
        number: answer.number ?? null,
        issued_on: row.issued_on ?? new Date(now).toISOString().slice(0, 10),
        asset_id: assetId,
        external_url: answer.external_url ?? answer.pdf_url ?? null,
        external_id: answer.external_id ?? null,
        error_message: null,
      },
      context,
      now,
    ).catch((error: unknown) => {
      throw uniqueNumber(error);
    });
    return afterIssued(issued, order, settings, context, now);
  }

  async function audit(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update',
    row: InvoiceRow,
    before?: InvoiceRow,
  ) {
    await writeAudit(deps.audit, context, {
      operation,
      action,
      resource: { type: 'order_invoice', id: row.id },
      ...(before ? { before } : {}),
      after: row,
    });
  }

  return {
    /** The invoice job: the file of an issued document, or the provider again (invoice-job.ts). */
    async resume(id: string, context: OperationContext): Promise<void> {
      const found = await findInvoice(context, oin(id));
      const { row, order } = found;
      if (row.provider === 'internal') {
        if (row.status === 'issued' && row.asset_id === null) await withPdf(row, order, context);
        return;
      }
      if (row.status !== 'requested' && row.status !== 'failed') return;
      const done = await handOver(row, order, context);
      await audit(context, 'order_invoice.retry', 'update', done, row);
    },

    /** §9.5 `draft_order.send_invoice`: the document of a draft, e-mailed to its customer. */
    sendDraftInvoice: (async (input, context) => {
      const order = await findDraft(deps, context, input.id, { lock: true });
      // As for the completion: without the delivery or the taxes the total is not the final one.
      const missing = missingOf(order, draftStateOf(order));
      if (missing.length > 0) throw orderError('DRAFT_INCOMPLETE', undefined, { missing });
      const choice = providerOf(await loadOrderSettings(order.channel_id));
      if (input.kind === 'invoice') await assertNoIssuedInvoice(order.id);
      const now = deps.now();
      const row = await createInvoiceRow(deps, order, { kind: input.kind, choice }, context, now);
      let done = await handOver(row, order, context);
      // Unless the channel's `auto_send_invoice` has sent it already.
      if (done.status === 'issued' && done.sent_count === 0 && order.customer_email) {
        done = await sendInvoice(done, order, order.customer_email, context, now);
      }
      await audit(context, 'draft_order.send_invoice', 'create', done);
      return invoiceOutput(done, order);
    }) satisfies OperationHandler<typeof draftOrderSendInvoice>,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'order_invoice.list',
        search: list.search,
        filter: [
          input.filter ?? null,
          input.order_id ?? null,
          input.kind ?? null,
          input.status ?? null,
        ],
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const conditions: ReturnType<typeof sql>[] = [sql`i.environment_id = ${environment.id}`];
      if (input.order_id !== undefined) {
        const order = await findOrder(deps, context, environment.id, input.order_id, {
          field: 'order_id',
          includeDrafts: context.principal.permissions.has('draft_orders:read'),
        });
        conditions.push(sql`i.order_id = ${order.id}`);
      }
      if (input.kind !== undefined) conditions.push(sql`i.kind = ${input.kind}`);
      if (input.status !== undefined) conditions.push(sql`i.status = ${input.status}`);
      if (list.search !== undefined) {
        const like = `%${list.search.replaceAll(/[%_\\]/g, '\\$&')}%`;
        conditions.push(sql`(i.number ilike ${like} or o.number ilike ${like})`);
      }
      const allowed = await deps.channels.allowed(context);
      if (allowed !== null) {
        conditions.push(
          allowed.size === 0
            ? sql`false`
            : sql`o.channel_id in (${sql.join(
                [...allowed].map((id) => sql`${id}::uuid`),
                sql`, `,
              )})`,
        );
      }
      const where = sql.join(conditions, sql` and `);
      const found = await db.execute<Record<string, unknown> & { id: string }>(sql`
        select i.id, i.created_at, i.issued_on, i.number
        from order_invoice i join sales_order o on o.id = i.order_id
        where ${where} and ${predicateToSql(list.filter, FILTER_COLUMNS)}
          and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      const ids = page.items.map((item) => item.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select({ invoice: schema.orderInvoice, currency: schema.salesOrder.currency })
              .from(schema.orderInvoice)
              .innerJoin(schema.salesOrder, eq(schema.salesOrder.id, schema.orderInvoice.order_id))
              .where(inArray(schema.orderInvoice.id, ids));
      const byId = new Map(rows.map((entry) => [entry.invoice.id, entry]));
      const items = [];
      for (const id of ids) {
        const entry = byId.get(id);
        if (!entry) continue;
        items.push(presentInvoice(entry.invoice, await decimalsOf(entry)));
      }
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(sql`
          select count(*)::text as n from order_invoice i join sales_order o on o.id = i.order_id
          where ${where} and ${predicateToSql(list.filter, FILTER_COLUMNS)}`);
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return { ...page, items, ...(total === undefined ? {} : { total_count: total }) };
    }) satisfies OperationHandler<typeof orderInvoiceList>,

    get: (async (input, context) => {
      const { row, order } = await findInvoice(context, input.id, 'read');
      return invoiceOutput(row, order);
    }) satisfies OperationHandler<typeof orderInvoiceGet>,

    request: (async (input, context) => {
      const environment = environmentOf(context);
      const order = await findOrder(deps, context, environment.id, input.order_id, {
        lock: true,
        field: 'order_id',
      });
      const settings = await loadOrderSettings(order.channel_id);
      const choice = providerOf(settings);
      if (input.kind === 'invoice') await assertNoIssuedInvoice(order.id);
      const now = deps.now();
      const row = await createInvoiceRow(deps, order, { kind: input.kind, choice }, context, now);
      const done = await handOver(row, order, context);
      await audit(context, 'order_invoice.request', 'create', done);
      return invoiceOutput(done, order);
    }) satisfies OperationHandler<typeof orderInvoiceRequest>,

    createCreditNote: (async (input, context) => {
      const environment = environmentOf(context);
      const order = await findOrder(deps, context, environment.id, input.order_id, {
        lock: true,
        field: 'order_id',
      });
      const refundId = decodePublicId('rfd', input.refund_id);
      const [refund] =
        refundId === undefined
          ? []
          : await db
              .select()
              .from(schema.orderRefund)
              .where(
                and(eq(schema.orderRefund.id, refundId), eq(schema.orderRefund.order_id, order.id)),
              )
              .limit(1);
      if (!refund) throw notFound('refund_id');
      if (refund.status !== 'succeeded') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          field: 'refund_id',
          details: { status: refund.status },
        });
      }
      if (refund.credit_note_id !== null) {
        throw new ApiError({ code: 'CONFLICT', field: 'refund_id' });
      }
      const corrects = await latestIssuedInvoice(order.id);
      if (!corrects) throw orderError('NO_INVOICE_TO_CORRECT', 'order_id');
      const choice = providerOf(await loadOrderSettings(order.channel_id));
      const now = deps.now();
      const row = await createInvoiceRow(
        deps,
        order,
        { kind: 'credit_note', choice, refund, corrects },
        context,
        now,
      );
      const done = await handOver(row, order, context);
      await audit(context, 'order_invoice.create_credit_note', 'create', done);
      return invoiceOutput(done, order);
    }) satisfies OperationHandler<typeof orderInvoiceCreateCreditNote>,

    upload: (async (input, context) => {
      const environment = environmentOf(context);
      const order = await findOrder(deps, context, environment.id, input.order_id, {
        lock: true,
        field: 'order_id',
      });
      if (input.asset_id === undefined && input.external_url === undefined) {
        throw new ApiError({
          code: 'INVALID',
          field: 'asset_id',
          details: { reason: 'required' },
        });
      }
      if (input.kind === 'invoice') await assertNoIssuedInvoice(order.id);
      const assetId =
        input.asset_id === undefined ? null : await assetOf(context, input.asset_id, 'asset_id');
      const now = deps.now();
      const actor = context.principal.actor;
      const gross =
        input.total_gross_amount === undefined
          ? {}
          : { total_gross_amount: formatDecimal(parseDecimal(input.total_gross_amount), 4) };
      const [inserted] = await db
        .insert(schema.orderInvoice)
        .values({
          environment_id: order.environment_id,
          order_id: order.id,
          kind: input.kind,
          number: input.number,
          status: 'issued',
          provider: assetId === null ? 'external_url' : 'manual_upload',
          issued_on: input.issued_on,
          currency: order.currency,
          ...gross,
          asset_id: assetId,
          external_url: input.external_url ?? null,
          created_by_type: actor.type as InvoiceRow['created_by_type'],
          created_by_id: actor.id,
          updated_by_type: actor.type as InvoiceRow['updated_by_type'],
          updated_by_id: actor.id,
          created_at: now,
          updated_at: now,
        })
        .returning()
        .catch((error: unknown) => {
          throw uniqueNumber(error);
        });
      const row = inserted as InvoiceRow;
      if (assetId !== null) await recordInvoiceFile(row, assetId);
      await recordInvoiceStep('issued', row, order, context, now);
      await audit(context, 'order_invoice.upload', 'create', row);
      return invoiceOutput(row, order);
    }) satisfies OperationHandler<typeof orderInvoiceUpload>,

    update: (async (input, context) => {
      const { row, order } = await findInvoice(context, input.id);
      if (row.status !== 'requested' && row.status !== 'failed') throw transition(row);
      const now = deps.now();
      const status = input.status ?? row.status;
      if (status === 'issued' && !(input.number ?? row.number)) {
        throw new ApiError({ code: 'INVALID', field: 'number', details: { reason: 'required' } });
      }
      const assetId =
        input.asset_id === undefined
          ? undefined
          : await assetOf(context, input.asset_id, 'asset_id');
      const next = await updateInvoice(
        row,
        {
          status,
          ...(input.number === undefined ? {} : { number: input.number }),
          ...(assetId === undefined ? {} : { asset_id: assetId }),
          ...(input.external_url === undefined ? {} : { external_url: input.external_url }),
          ...(input.external_id === undefined ? {} : { external_id: input.external_id }),
          ...(status === 'failed'
            ? { error_message: input.error_message ?? row.error_message }
            : { error_message: null }),
          ...(status === 'issued' && row.issued_on === null
            ? { issued_on: now.toISOString().slice(0, 10) }
            : {}),
        },
        context,
        now,
      ).catch((error: unknown) => {
        throw uniqueNumber(error);
      });
      if (assetId !== undefined) await recordInvoiceFile(row, assetId);
      await audit(context, 'order_invoice.update', 'update', next, row);
      if (status === 'issued') {
        const done = await afterIssued(
          next,
          order,
          await loadOrderSettings(order.channel_id),
          context,
          now,
        );
        return invoiceOutput(done, order);
      }
      if (status === 'failed' && row.status !== 'failed') {
        await recordInvoiceStep('failed', next, order, context, now);
      }
      return invoiceOutput(next, order);
    }) satisfies OperationHandler<typeof orderInvoiceUpdate>,

    retry: (async (input, context) => {
      const { row, order } = await findInvoice(context, input.id);
      if (row.status !== 'failed') throw transition(row);
      const done = await handOver(row, order, context);
      await audit(context, 'order_invoice.retry', 'update', done, row);
      return invoiceOutput(done, order);
    }) satisfies OperationHandler<typeof orderInvoiceRetry>,

    send: (async (input, context) => {
      const { row, order } = await findInvoice(context, input.id);
      if (row.status !== 'issued') throw orderError('INVOICE_NOT_ISSUED', 'id');
      const to = input.to_email ?? order.customer_email;
      if (!to)
        throw new ApiError({ code: 'INVALID', field: 'to_email', details: { reason: 'required' } });
      const sent = await sendInvoice(row, order, to, context, deps.now());
      await audit(context, 'order_invoice.send', 'update', sent, row);
      return invoiceOutput(sent, order);
    }) satisfies OperationHandler<typeof orderInvoiceSend>,

    void: (async (input, context) => {
      const { row, order } = await findInvoice(context, input.id);
      if (row.status !== 'issued' || row.kind === 'credit_note') throw transition(row);
      const now = deps.now();
      const voided = await updateInvoice(
        row,
        { status: 'voided', voided_at: now, void_reason: input.reason },
        context,
        now,
      );
      await recordInvoiceStep('voided', voided, order, context, now, { reason: input.reason });
      await audit(context, 'order_invoice.void', 'update', voided, row);
      return invoiceOutput(voided, order);
    }) satisfies OperationHandler<typeof orderInvoiceVoid>,

    download: (async (input, context) => {
      const { row } = await findInvoice(context, input.id, 'read');
      const url = await invoiceUrl(handlers, context, row, deps.now());
      if (url !== null) return url;
      throw notFound('id');
    }) satisfies OperationHandler<typeof orderInvoiceDownload>,
  };
}

/** `ux_inv_number`: the number is taken for this kind. */
function uniqueNumber(error: unknown): unknown {
  const code = (error as { cause?: { code?: string }; code?: string }).cause?.code;
  if (code === '23505' || (error as { code?: string }).code === '23505') {
    return new ApiError({ code: 'UNIQUE', field: 'number' });
  }
  return error;
}
