import {
  encodePublicId,
  orderError,
  orderInvoiceFailed,
  orderInvoiceIssued,
  orderInvoiceRequested,
  orderInvoiceSent,
  orderInvoiceVoided,
  type OrderInvoice,
} from '@commerce/contracts';
import { and, asc, db, desc, eq, schema, sql } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import { currencyDecimals } from '../payments/money.js';
import { divRoundHalfUp, formatDecimal, parseDecimal } from '../shipping/money.js';
import { invoiceSeller } from '../store-settings/internal.js';
import { allocateNumber } from './numbering.js';
import { StoreSettingsNumbering, type OrderDependencies } from './ports.js';
import { loadOrderSettings } from './settings.js';
import { emitOrder, ordId as ord, recordEvent } from './support.js';

// F18 §8.16 invoice generation (slice F18.13): documents of an order (§5.13), their numbers
// (BR-F18-67, gapless at issuance BR-F18-71), content (BR-F18-70), the automatic rules (§5.14
// `auto_issue_invoice_on`, `credit_note_on_refund`) and credit notes for refunds (BR-F18-69).
// Kept free of the refund and payment modules so that both can call the rules.

export type InvoiceRow = schema.OrderInvoiceRow;
type OrderRow = schema.SalesOrderRow;
type LineRow = schema.OrderLineRow;
type Kind = InvoiceRow['kind'];
type Content = schema.InvoiceContent;
type OrderSettings = schema.ChannelOrderSettingsRow;

/**
 * What the invoice rules use. The callers (payment, status and refund recomputes) pass the order
 * dependencies; the numbering falls back to the store settings when a narrower set comes in.
 */
export type InvoiceDeps = Pick<OrderDependencies, 'now'> &
  Partial<Pick<OrderDependencies, 'numbering'>>;

const numberingOf = (deps: InvoiceDeps) =>
  (deps.numbering ?? new StoreSettingsNumbering()).numbering();

const HUNDRED = parseDecimal('100');
const ZERO = 0n;

export const oin = (id: string) => encodePublicId('oin', id);

// ---------------------------------------------------------------------------------------------
// Output

const isoDate = (value: string | null) => value;

/** Actions the document's state allows (the dashboard shows these). */
function availableActions(row: InvoiceRow): string[] {
  // Staff can finish what the invoice app did not (`order_invoice.update`).
  const byProvider = row.provider === 'app' || row.provider === 'integration';
  const hasDocument = row.asset_id !== null || row.external_url !== null;
  switch (row.status) {
    case 'issued':
      return [
        ...(hasDocument ? ['download'] : []),
        'send',
        ...(row.kind === 'credit_note' ? [] : ['void']),
      ];
    case 'failed':
      return ['retry', 'update'];
    case 'requested':
      return byProvider ? ['update'] : [];
    case 'voided':
      return hasDocument ? ['download'] : [];
  }
}

export function presentInvoice(row: InvoiceRow, decimals: number): OrderInvoice {
  const money = (value: string | null) =>
    value === null ? null : formatDecimal(roundTo(parseDecimal(value), decimals), decimals);
  return {
    id: oin(row.id),
    order_id: ord(row.order_id),
    kind: row.kind,
    number: row.number,
    status: row.status,
    provider: row.provider,
    app_id: row.app_id === null ? null : encodePublicId('app', row.app_id),
    refund_id: row.refund_id === null ? null : encodePublicId('rfd', row.refund_id),
    corrects_invoice_id: row.corrects_invoice_id === null ? null : oin(row.corrects_invoice_id),
    issued_on: isoDate(row.issued_on),
    sale_date: isoDate(row.sale_date),
    due_on: isoDate(row.due_on),
    currency: row.currency,
    total_net_amount: money(row.total_net_amount),
    total_tax_amount: money(row.total_tax_amount),
    total_gross_amount: money(row.total_gross_amount),
    content: row.content_snapshot,
    has_document: row.asset_id !== null || row.external_url !== null,
    external_url: row.external_url,
    external_id: row.external_id,
    error_message: row.error_message,
    sent_at: row.sent_at?.toISOString() ?? null,
    sent_to: row.sent_to,
    sent_count: row.sent_count,
    voided_at: row.voided_at?.toISOString() ?? null,
    void_reason: row.void_reason,
    available_actions: availableActions(row),
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function roundTo(units: bigint, decimals: number): bigint {
  const step = 10n ** BigInt(4 - decimals);
  return divRoundHalfUp(units, step) * step;
}

export const decimalsOf = (order: Pick<OrderRow, 'currency'>) => currencyDecimals(order.currency);

export async function invoiceOutput(row: InvoiceRow, order: Pick<OrderRow, 'currency'>) {
  return presentInvoice(row, await decimalsOf(order));
}

// ---------------------------------------------------------------------------------------------
// Content (BR-F18-70)

/** Lines a document lists: bundle components instead of their parent (§8.9). */
async function documentLines(orderId: string): Promise<LineRow[]> {
  const lines = await db
    .select()
    .from(schema.orderLine)
    .where(eq(schema.orderLine.order_id, orderId))
    .orderBy(asc(schema.orderLine.sort));
  const parents = new Set(
    lines.map((line) => line.bundle_parent_line_id).filter((id): id is string => id !== null),
  );
  return lines.filter((line) => !parents.has(line.id));
}

type Amounts = { net: bigint; tax: bigint; gross: bigint };

function summarize(entries: readonly { rate: string; amounts: Amounts }[], decimals: number) {
  const byRate = new Map<string, Amounts>();
  for (const entry of entries) {
    const sum = byRate.get(entry.rate) ?? { net: ZERO, tax: ZERO, gross: ZERO };
    byRate.set(entry.rate, {
      net: sum.net + entry.amounts.net,
      tax: sum.tax + entry.amounts.tax,
      gross: sum.gross + entry.amounts.gross,
    });
  }
  return [...byRate.entries()]
    .sort(([a], [b]) => Number(parseDecimal(b) - parseDecimal(a)))
    .map(([rate, sum]) => ({
      tax_rate: rate,
      net: show(sum.net, decimals),
      tax: show(sum.tax, decimals),
      gross: show(sum.gross, decimals),
    }));
}

const show = (units: bigint, decimals: number) => formatDecimal(roundTo(units, decimals), decimals);
const units = (value: string | null) => parseDecimal(value ?? '0');
const rateText = (value: string | null) => formatDecimal(units(value), 2);

function buyerOf(order: OrderRow): Record<string, unknown> {
  return {
    ...(order.billing_address ?? {}),
    email: order.customer_email,
    ...(order.customer_phone ? { phone: order.customer_phone } : {}),
  };
}

function paymentOf(order: OrderRow): Content['payment'] {
  return {
    status: order.charge_status,
    method: order.payment_method_summary,
    paid_at: order.paid_at?.toISOString() ?? null,
  };
}

/** The document of the whole order (invoice, proforma). */
async function orderContent(order: OrderRow, decimals: number): Promise<Content> {
  const lines = (await documentLines(order.id)).filter(
    (line) => line.quantity - line.quantity_cancelled > 0,
  );
  const items = lines.map((line) => ({
    rate: rateText(line.tax_rate),
    amounts: {
      net: units(line.total_price_net_amount),
      tax: units(line.tax_amount),
      gross: units(line.total_price_gross_amount),
    },
    line,
  }));
  const shippingGross = units(order.shipping_gross_amount);
  const shipping =
    shippingGross === ZERO
      ? null
      : {
          rate: rateText(order.shipping_tax_rate),
          amounts: {
            net: units(order.shipping_net_amount),
            tax: units(order.shipping_tax_amount),
            gross: shippingGross,
          },
        };
  return {
    seller: await invoiceSeller(order.environment_id),
    buyer: buyerOf(order),
    lines: items.map(({ line, rate, amounts }) => ({
      name: [line.product_name, line.variant_name].filter(Boolean).join(' — '),
      sku: line.sku,
      quantity: line.quantity - line.quantity_cancelled,
      unit_net: show(units(line.unit_price_net_amount), decimals),
      tax_rate: rate,
      net: show(amounts.net, decimals),
      tax: show(amounts.tax, decimals),
      gross: show(amounts.gross, decimals),
    })),
    shipping: shipping
      ? {
          name: order.shipping_method_name ?? '',
          net: show(shipping.amounts.net, decimals),
          tax: show(shipping.amounts.tax, decimals),
          gross: show(shipping.amounts.gross, decimals),
          tax_rate: shipping.rate,
        }
      : null,
    discount_amount: show(units(order.total_discount_amount), decimals),
    adjustment_amount: show(ZERO, decimals),
    tax_summary: summarize([...items, ...(shipping ? [shipping] : [])], decimals),
    totals: {
      net: show(units(order.total_net_amount), decimals),
      tax: show(units(order.total_tax_amount), decimals),
      gross: show(units(order.total_gross_amount), decimals),
    },
    payment: paymentOf(order),
    notes: null,
  };
}

/** A credit note: the refunded lines and shipping as negative amounts (BR-F18-69). */
async function refundContent(
  order: OrderRow,
  refund: schema.OrderRefundRow,
  decimals: number,
): Promise<Content> {
  const refundLines = await db
    .select()
    .from(schema.orderRefundLine)
    .where(eq(schema.orderRefundLine.refund_id, refund.id))
    .orderBy(asc(schema.orderRefundLine.created_at));
  const lines = new Map(
    (await db.select().from(schema.orderLine).where(eq(schema.orderLine.order_id, order.id))).map(
      (line) => [line.id, line],
    ),
  );
  const items = refundLines.flatMap((entry) => {
    const line = lines.get(entry.order_line_id);
    if (!line) return [];
    const net = -units(entry.amount_net);
    const tax = -units(entry.tax_amount);
    const gross = -units(entry.amount);
    return [{ line, entry, rate: rateText(line.tax_rate), amounts: { net, tax, gross } }];
  });
  const shippingGross = units(refund.shipping_amount);
  let shipping: { rate: string; amounts: Amounts } | null = null;
  if (shippingGross > ZERO) {
    const rate = units(order.shipping_tax_rate);
    const net = divRoundHalfUp(shippingGross * HUNDRED, HUNDRED + rate);
    shipping = {
      rate: rateText(order.shipping_tax_rate),
      amounts: { net: -net, tax: -(shippingGross - net), gross: -shippingGross },
    };
  }
  // Adjustment less fees, as it lowers (or raises) what is credited (§8.12.2).
  const adjustment = units(refund.fees_amount) - units(refund.adjustment_amount);
  return {
    seller: await invoiceSeller(order.environment_id),
    buyer: buyerOf(order),
    lines: items.map(({ line, entry, rate, amounts }) => ({
      name: [line.product_name, line.variant_name].filter(Boolean).join(' — '),
      sku: line.sku,
      quantity: -entry.quantity,
      unit_net: show(units(line.unit_price_net_amount), decimals),
      tax_rate: rate,
      net: show(amounts.net, decimals),
      tax: show(amounts.tax, decimals),
      gross: show(amounts.gross, decimals),
    })),
    shipping: shipping
      ? {
          name: order.shipping_method_name ?? '',
          net: show(shipping.amounts.net, decimals),
          tax: show(shipping.amounts.tax, decimals),
          gross: show(shipping.amounts.gross, decimals),
          tax_rate: shipping.rate,
        }
      : null,
    discount_amount: show(ZERO, decimals),
    tax_summary: summarize([...items, ...(shipping ? [shipping] : [])], decimals),
    totals: {
      net: show(-units(refund.amount_net), decimals),
      tax: show(-units(refund.tax_amount), decimals),
      gross: show(-units(refund.amount), decimals),
    },
    payment: paymentOf(order),
    adjustment_amount: show(adjustment, decimals),
    notes: null,
  };
}

// ---------------------------------------------------------------------------------------------
// Rows, events, timeline

async function environmentKind(id: string): Promise<string> {
  const [row] = await db
    .select({ type: schema.environment.type })
    .from(schema.environment)
    .where(eq(schema.environment.id, id))
    .limit(1);
  return row?.type ?? 'production';
}

/** The store's date (its time zone) of an instant, as `YYYY-MM-DD`. */
function dateIn(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

async function storeDate(deps: InvoiceDeps, at: Date): Promise<string> {
  return dateIn(at, (await numberingOf(deps)).timeZone);
}

const EVENT_OF = {
  requested: orderInvoiceRequested.type,
  issued: orderInvoiceIssued.type,
  failed: orderInvoiceFailed.type,
  sent: orderInvoiceSent.type,
  voided: orderInvoiceVoided.type,
} as const;

const TIMELINE_OF = {
  requested: 'invoice_requested',
  issued: 'invoice_generated',
  failed: 'invoice_failed',
  sent: 'invoice_sent',
  voided: 'invoice_voided',
} as const;

/** Event and timeline row of one step of a document. */
export async function recordInvoiceStep(
  step: keyof typeof EVENT_OF,
  row: InvoiceRow,
  order: OrderRow,
  context: EventContext,
  now: Date,
  extra: Record<string, unknown> = {},
): Promise<OrderInvoice> {
  const output = await invoiceOutput(row, order);
  await recordEvent(context, order, TIMELINE_OF[step], {
    invoice_id: row.id,
    is_customer_visible: step === 'issued' || step === 'sent',
    data: { invoice_id: output.id, kind: row.kind, number: row.number, ...extra },
    occurred_at: now,
  });
  const data =
    step === 'sent'
      ? {
          ...output,
          order: {
            id: output.order_id,
            number: order.number ?? order.draft_number,
            customer_locale: order.customer_locale,
          },
        }
      : output;
  await emitOrder(context, EVENT_OF[step], row.id, data, {
    channelId: order.channel_id,
    isTest: order.is_test,
  });
  return output;
}

export async function updateInvoice(
  row: InvoiceRow,
  changes: Partial<InvoiceRow>,
  context: EventContext,
  now: Date,
): Promise<InvoiceRow> {
  const actor = context.principal.actor;
  const [next] = await db
    .update(schema.orderInvoice)
    .set({
      ...changes,
      version: sql`${schema.orderInvoice.version} + 1`,
      updated_at: now,
      updated_by_type: actor.type as schema.OrderInvoiceRow['updated_by_type'],
      updated_by_id: actor.id,
    })
    .where(eq(schema.orderInvoice.id, row.id))
    .returning();
  return next as InvoiceRow;
}

/** The issued invoice an order has (kind `invoice`), latest first. */
export async function latestIssuedInvoice(orderId: string): Promise<InvoiceRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.orderInvoice)
    .where(
      and(
        eq(schema.orderInvoice.order_id, orderId),
        eq(schema.orderInvoice.kind, 'invoice'),
        eq(schema.orderInvoice.status, 'issued'),
      ),
    )
    .orderBy(desc(schema.orderInvoice.created_at))
    .limit(1);
  return row;
}

// ---------------------------------------------------------------------------------------------
// Creation and the internal provider

export type ProviderChoice =
  | { provider: 'internal' }
  | { provider: 'app'; appId: string }
  | { provider: 'integration'; connectionId: string };

/** The channel's provider (§5.14), or INVOICE_PROVIDER_NOT_CONFIGURED. */
export function providerOf(settings: OrderSettings): ProviderChoice {
  switch (settings.invoice_provider) {
    case 'internal':
      return { provider: 'internal' };
    case 'app':
      if (settings.invoice_app_id) return { provider: 'app', appId: settings.invoice_app_id };
      break;
    case 'integration':
      if (settings.invoice_integration_connection_id) {
        return {
          provider: 'integration',
          connectionId: settings.invoice_integration_connection_id,
        };
      }
      break;
    case 'none':
      break;
  }
  throw orderError('INVOICE_PROVIDER_NOT_CONFIGURED', 'order_id');
}

/** F05 has no proforma format yet (§5.1.2): proformas number on their own sequence. */
const PROFORMA_FORMAT: schema.NumberFormatSpec = {
  format: 'PF/{seq}/{mm}/{yyyy}',
  start: 1,
  reset: 'monthly',
  scope: 'environment',
};

/** Issues with the next number of the store's format (BR-F18-67/71). */
export async function issueInternally(
  deps: InvoiceDeps,
  row: InvoiceRow,
  order: OrderRow,
  context: EventContext,
  now: Date,
): Promise<InvoiceRow> {
  const numbering = await numberingOf(deps);
  const formats = { ...numbering.formats, proforma: PROFORMA_FORMAT } as schema.NumberFormats;
  const number = await allocateNumber(
    row.kind,
    {
      numbering: { ...numbering, formats },
      environmentKind: await environmentKind(order.environment_id),
      at: now,
      channelId: order.channel_id,
    },
    async (candidate) => {
      const [taken] = await db
        .select({ id: schema.orderInvoice.id })
        .from(schema.orderInvoice)
        .where(
          and(
            eq(schema.orderInvoice.environment_id, order.environment_id),
            eq(schema.orderInvoice.kind, row.kind),
            eq(schema.orderInvoice.number, candidate),
          ),
        )
        .limit(1);
      return taken !== undefined;
    },
  );
  return updateInvoice(
    row,
    {
      status: 'issued',
      number,
      issued_on: dateIn(now, numbering.timeZone),
      error_message: null,
    },
    context,
    now,
  );
}

/** A new `requested` document with its content; the caller hands it to the provider. */
export async function createInvoiceRow(
  deps: InvoiceDeps,
  order: OrderRow,
  input: {
    kind: Kind;
    choice: ProviderChoice;
    refund?: schema.OrderRefundRow;
    corrects?: InvoiceRow;
  },
  context: EventContext,
  now: Date,
): Promise<InvoiceRow> {
  const decimals = await decimalsOf(order);
  const content = input.refund
    ? await refundContent(order, input.refund, decimals)
    : await orderContent(order, decimals);
  const actor = context.principal.actor;
  const actorType = actor.type as schema.OrderInvoiceRow['created_by_type'];
  const saleAt = order.paid_at ?? order.placed_at ?? now;
  const [row] = await db
    .insert(schema.orderInvoice)
    .values({
      environment_id: order.environment_id,
      order_id: order.id,
      kind: input.kind,
      status: 'requested',
      provider: input.choice.provider,
      app_id: input.choice.provider === 'app' ? input.choice.appId : null,
      integration_connection_id:
        input.choice.provider === 'integration' ? input.choice.connectionId : null,
      refund_id: input.refund?.id ?? null,
      corrects_invoice_id: input.corrects?.id ?? null,
      sale_date: await storeDate(deps, saleAt),
      due_on:
        input.kind !== 'credit_note' && order.payment_due_at
          ? await storeDate(deps, order.payment_due_at)
          : null,
      currency: order.currency,
      total_net_amount: parseAmount(content.totals.net),
      total_tax_amount: parseAmount(content.totals.tax),
      total_gross_amount: parseAmount(content.totals.gross),
      content_snapshot: content,
      created_by_type: actorType,
      created_by_id: actor.id,
      updated_by_type: actorType,
      updated_by_id: actor.id,
      created_at: now,
      updated_at: now,
    })
    .returning();
  const created = row as InvoiceRow;
  await recordInvoiceStep('requested', created, order, context, now);
  if (input.refund) {
    await db
      .update(schema.orderRefund)
      .set({ credit_note_id: created.id })
      .where(eq(schema.orderRefund.id, input.refund.id));
  }
  return created;
}

const parseAmount = (value: string) => formatDecimal(parseDecimal(value), 4);

/** BR-F18-68: one issued invoice per order. */
export async function assertNoIssuedInvoice(orderId: string): Promise<void> {
  if (await latestIssuedInvoice(orderId)) {
    throw orderError('INVOICE_ALREADY_EXISTS', 'order_id');
  }
}

/** On `issued`: event and timeline; with `auto_send_invoice` the document goes to the customer. */
export async function afterIssued(
  row: InvoiceRow,
  order: OrderRow,
  settings: Pick<OrderSettings, 'auto_send_invoice'>,
  context: EventContext,
  now: Date,
): Promise<InvoiceRow> {
  await recordInvoiceStep('issued', row, order, context, now);
  if (!settings.auto_send_invoice || !order.customer_email) return row;
  return sendInvoice(row, order, order.customer_email, context, now);
}

/**
 * Sending (§8.16 `send_invoice`): the F19 `order.invoice_available` notification reacts to
 * `order.invoice.sent` with the recipient; the document keeps who and when.
 */
export async function sendInvoice(
  row: InvoiceRow,
  order: OrderRow,
  to: string,
  context: EventContext,
  now: Date,
): Promise<InvoiceRow> {
  const sent = await updateInvoice(
    row,
    { sent_at: now, sent_to: to, sent_count: row.sent_count + 1 },
    context,
    now,
  );
  await recordInvoiceStep('sent', sent, order, context, now, { to });
  return sent;
}

// ---------------------------------------------------------------------------------------------
// Automatic rules (§5.14)

/**
 * `auto_issue_invoice_on`: the order reached the trigger. The internal provider issues at once;
 * its PDF follows from the invoice job; an app or connector gets a `requested` document that the job
 * hands over, so a provider never runs inside the order's transaction. Nothing happens when an invoice exists.
 */
export async function autoIssueInvoice(
  deps: InvoiceDeps,
  order: OrderRow,
  trigger: 'order_placed' | 'order_paid' | 'order_fulfilled',
  context: EventContext,
  now: Date = deps.now(),
): Promise<void> {
  if (order.status === 'draft') return;
  const settings = await loadOrderSettings(order.channel_id);
  if (settings.auto_issue_invoice_on !== trigger || settings.invoice_provider === 'none') return;
  const [existing] = await db
    .select({ id: schema.orderInvoice.id })
    .from(schema.orderInvoice)
    .where(
      and(
        eq(schema.orderInvoice.order_id, order.id),
        eq(schema.orderInvoice.kind, 'invoice'),
        sql`${schema.orderInvoice.status} in ('requested', 'issued', 'failed')`,
      ),
    )
    .limit(1);
  if (existing) return;
  let choice: ProviderChoice;
  try {
    choice = providerOf(settings);
  } catch {
    return;
  }
  const row = await createInvoiceRow(deps, order, { kind: 'invoice', choice }, context, now);
  if (choice.provider !== 'internal') return;
  const issued = await issueInternally(deps, row, order, context, now);
  await afterIssued(issued, order, settings, context, now);
}

/**
 * `credit_note_on_refund = auto` (BR-F18-69): a succeeded refund of an invoiced order gets a
 * credit note correcting the latest issued invoice.
 */
export async function autoCreditNote(
  deps: InvoiceDeps,
  refund: schema.OrderRefundRow,
  order: OrderRow,
  context: EventContext,
  now: Date = deps.now(),
): Promise<void> {
  if (refund.credit_note_id !== null) return;
  const settings = await loadOrderSettings(order.channel_id);
  if (settings.credit_note_on_refund !== 'auto' || settings.invoice_provider === 'none') return;
  const corrects = await latestIssuedInvoice(order.id);
  if (!corrects) return;
  let choice: ProviderChoice;
  try {
    choice = providerOf(settings);
  } catch {
    return;
  }
  const row = await createInvoiceRow(
    deps,
    order,
    { kind: 'credit_note', choice, refund, corrects },
    context,
    now,
  );
  if (choice.provider !== 'internal') return;
  const issued = await issueInternally(deps, row, order, context, now);
  await afterIssued(issued, order, settings, context, now);
}
