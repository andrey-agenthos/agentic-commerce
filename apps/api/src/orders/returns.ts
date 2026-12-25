import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  orderError,
  resolveList,
  type Return,
  type ReturnListItem,
  type ReturnReason,
  type returnApprove,
  type returnCancel,
  type returnComplete,
  type returnCreate,
  type returnEligibility,
  type returnGet,
  type returnList,
  type returnMarkInTransit,
  type returnReasonCreate,
  type returnReasonDelete,
  type returnPreviewResolution,
  type returnReasonList,
  type returnReasonTranslate,
  type returnReasonUpdate,
  type returnReceive,
  type returnReject,
  type returnUpdateLines,
} from '@commerce/contracts';
import { createHash } from 'node:crypto';
import { and, db, eq, inArray, newId, schema, sql } from '@commerce/db';
import { environmentOf, writeAudit } from '../attributes/support.js';
import { DbCategoryLocales } from '../categories/ports.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { currencyDecimals, formatAmount, parseAmount, toNumeric } from '../payments/money.js';
import {
  assertExchangeable,
  createExchangeOrder,
  priceExchange,
  type ExchangeLine,
} from './exchanges.js';
import { allocateNumber } from './numbering.js';
import type { OrderDependencies } from './ports.js';
import { bundleParents, bundleShortfall } from './bundles.js';
import {
  computeReturnRefunds,
  planResolution,
  previewResolution,
  refundInput,
  valueOf,
} from './return-resolution.js';
import { rfdId } from './present.js';
import {
  computeRefund,
  grant,
  ratioOf,
  requireMethodPermission,
  type ComputedRefund,
  type RefundFields,
} from './refunds.js';
import { loadOrderSettings } from './settings.js';
import { recomputeStatus } from './status.js';
import {
  emitOrder,
  findOrder,
  invalid,
  iso,
  notFound,
  ordId,
  orlId,
  recordEvent,
  uuidOf,
  whsId,
  type OrderRow,
} from './support.js';

// F18 returns (slice F18.11, §7.3, §8.11): reasons with their seeds, eligibility (BR-F18-50),
// request and approval with fees (BR-F18-53, BR-F18-57), receiving with F10 restock (BR-F18-55),
// completion through the F18.9 refunds (BR-F18-56), exchanges (§8.13, F18.12: `exchanges.ts`).
// Store credit resolutions arrive with F13; labels with F17 return labels.

type ReturnRow = schema.OrderReturnRow;
type ReturnLineRow = schema.OrderReturnLineRow;
type ReasonRow = schema.ReturnReasonRow;
type LineRow = schema.OrderLineRow;
type Settings = Awaited<ReturnType<typeof loadOrderSettings>>;

const retId = (id: string) => encodePublicId('ret', id);
const rtlId = (id: string) => encodePublicId('rtl', id);
const rrsId = (id: string) => encodePublicId('rrs', id);
const units = (value: string | null | undefined) => parseAmount(value ?? '0');
const DAY_MS = 86_400_000;
/** Statuses in which a return can still change (§7.3). */
const OPEN: ReadonlySet<ReturnRow['status']> = new Set([
  'requested',
  'approved',
  'in_transit',
  'received',
]);
/** Resolutions executed so far; store credit (F13) comes later. */
const EXECUTABLE = new Set(['refund', 'store_credit', 'exchange', 'none']);

/** §5.9 seeds, created on first use in an environment. */
const SEEDS: readonly (Partial<typeof schema.returnReason.$inferInsert> & {
  code: string;
  name: string;
})[] = [
  { code: 'changed_mind', name: 'Changed my mind', fault: 'customer' },
  { code: 'size_too_small', name: 'Size too small', fault: 'customer' },
  { code: 'size_too_large', name: 'Size too large', fault: 'customer' },
  { code: 'not_as_described', name: 'Not as described', fault: 'merchant' },
  {
    code: 'damaged_in_transit',
    name: 'Damaged in transit',
    fault: 'carrier',
    default_restock_decision: 'do_not_restock',
    requires_photo: true,
  },
  {
    code: 'defective',
    name: 'Defective',
    fault: 'merchant',
    default_restock_decision: 'do_not_restock',
    requires_photo: true,
  },
  { code: 'wrong_item_sent', name: 'Wrong item sent', fault: 'merchant' },
  { code: 'arrived_late', name: 'Arrived too late', fault: 'carrier' },
  { code: 'better_price_found', name: 'Found a better price', fault: 'customer' },
  { code: 'other', name: 'Other', fault: 'neutral', requires_comment: true },
];

/** The seeded names in the platform's other default languages; merchants edit them like any other. */
const SEED_NAMES: Readonly<Record<string, Readonly<Record<'bs' | 'hr' | 'sr', string>>>> = {
  changed_mind: {
    bs: 'Predomislio/la sam se',
    hr: 'Predomislio/la sam se',
    sr: 'Predomislio/la sam se',
  },
  size_too_small: { bs: 'Premala veličina', hr: 'Premala veličina', sr: 'Premala veličina' },
  size_too_large: { bs: 'Prevelika veličina', hr: 'Prevelika veličina', sr: 'Prevelika veličina' },
  not_as_described: { bs: 'Ne odgovara opisu', hr: 'Ne odgovara opisu', sr: 'Ne odgovara opisu' },
  damaged_in_transit: {
    bs: 'Oštećeno u transportu',
    hr: 'Oštećeno u dostavi',
    sr: 'Oštećeno u transportu',
  },
  defective: { bs: 'Neispravan proizvod', hr: 'Neispravan proizvod', sr: 'Neispravan proizvod' },
  wrong_item_sent: {
    bs: 'Poslan pogrešan artikal',
    hr: 'Poslan pogrešan artikl',
    sr: 'Poslat pogrešan artikal',
  },
  arrived_late: { bs: 'Stiglo prekasno', hr: 'Stiglo prekasno', sr: 'Stiglo prekasno' },
  better_price_found: {
    bs: 'Našao/la sam bolju cijenu',
    hr: 'Našao/la sam bolju cijenu',
    sr: 'Našao/la sam bolju cenu',
  },
  other: { bs: 'Drugo', hr: 'Drugo', sr: 'Drugo' },
};

export async function ensureReturnReasons(): Promise<void> {
  const [any] = await db.select({ id: schema.returnReason.id }).from(schema.returnReason).limit(1);
  if (any) return;
  const [defaults] = await db
    .select({ locale: schema.environmentLocale.locale })
    .from(schema.environmentLocale)
    .where(eq(schema.environmentLocale.is_default, true));
  /** The name in the content default language when it is one of ours, else in English. */
  const base = defaults?.locale.split('-')[0] ?? 'en';
  const namesOf = (seed: { code: string; name: string }): Record<string, string> => ({
    en: seed.name,
    ...SEED_NAMES[seed.code],
  });
  const english = new Map(SEEDS.map((seed) => [seed.code, seed]));
  const seeded = await db
    .insert(schema.returnReason)
    .values(
      SEEDS.map((seed, index) => ({
        ...seed,
        name: namesOf(seed)[base] ?? seed.name,
        sort: index * 10,
      })),
    )
    .onConflictDoNothing()
    .returning();
  const translations = seeded.flatMap((row) =>
    Object.entries(namesOf(english.get(row.code) ?? row))
      .filter(([, name]) => name !== row.name)
      .map(([locale, name]) => ({
        return_reason_id: row.id,
        locale,
        name,
        source_hash: reasonSourceHash(row),
      })),
  );
  if (translations.length > 0) {
    await db.insert(schema.returnReasonTranslation).values(translations).onConflictDoNothing();
  }
}

type TranslationRow = typeof schema.returnReasonTranslation.$inferSelect;

/** Detects a translation whose default-language text changed since. */
const reasonSourceHash = (row: Pick<ReasonRow, 'name' | 'description'>) =>
  createHash('sha256')
    .update(JSON.stringify([row.name, row.description]))
    .digest('hex');

const reasonTranslationsOf = (ids: readonly string[]): Promise<TranslationRow[]> =>
  ids.length === 0
    ? Promise.resolve([])
    : db
        .select()
        .from(schema.returnReasonTranslation)
        .where(inArray(schema.returnReasonTranslation.return_reason_id, [...ids]))
        .orderBy(schema.returnReasonTranslation.locale);

async function presentReasons(rows: readonly ReasonRow[]): Promise<ReturnReason[]> {
  const translations = await reasonTranslationsOf(rows.map((row) => row.id));
  return rows.map((row) =>
    presentReason(
      row,
      translations.filter((entry) => entry.return_reason_id === row.id),
    ),
  );
}

function presentReason(row: ReasonRow, translations: readonly TranslationRow[]): ReturnReason {
  return {
    id: rrsId(row.id),
    code: row.code,
    name: row.name,
    description: row.description,
    applies_to: row.applies_to,
    fault: row.fault,
    requires_comment: row.requires_comment,
    requires_photo: row.requires_photo,
    default_restock_decision: row.default_restock_decision,
    is_customer_selectable: row.is_customer_selectable,
    is_active: row.is_active,
    sort: row.sort,
    translations: translations.map((entry) => ({
      locale: entry.locale,
      name: entry.name,
      description: entry.description,
      translated_by: entry.translated_by,
      status: entry.status,
      is_outdated: entry.source_hash !== reasonSourceHash(row),
    })),
    version: row.version,
  };
}

async function presentReturns(rows: readonly ReturnRow[]): Promise<Return[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const lines = await db
    .select()
    .from(schema.orderReturnLine)
    .where(inArray(schema.orderReturnLine.return_id, ids))
    .orderBy(schema.orderReturnLine.sort);
  const orderLineIds = [...new Set(lines.map((line) => line.order_line_id))];
  const orderLines =
    orderLineIds.length === 0
      ? []
      : await db
          .select({
            id: schema.orderLine.id,
            product_id: schema.orderLine.product_id,
            product_name: schema.orderLine.product_name,
            variant_name: schema.orderLine.variant_name,
            sku: schema.orderLine.sku,
          })
          .from(schema.orderLine)
          .where(inArray(schema.orderLine.id, orderLineIds));
  const names = new Map(orderLines.map((line) => [line.id, line]));
  const reasonIds = [...new Set(lines.flatMap((line) => line.reason_id ?? []))];
  const reasons =
    reasonIds.length === 0
      ? []
      : await db
          .select()
          .from(schema.returnReason)
          .where(inArray(schema.returnReason.id, reasonIds));
  const reasonById = new Map(reasons.map((reason) => [reason.id, reason]));
  const orders = await db
    .select({ id: schema.salesOrder.id, number: schema.salesOrder.number })
    .from(schema.salesOrder)
    .where(inArray(schema.salesOrder.id, [...new Set(rows.map((row) => row.order_id))]));
  const numbers = new Map(orders.map((order) => [order.id, order.number]));
  const refunds = await db
    .select({ id: schema.orderRefund.id, return_id: schema.orderRefund.return_id })
    .from(schema.orderRefund)
    .where(inArray(schema.orderRefund.return_id, ids));
  const out: Return[] = [];
  for (const row of rows) {
    const places = await currencyDecimals(row.currency);
    const money = (value: string) => formatAmount(units(value), places);
    out.push({
      id: retId(row.id),
      number: row.number,
      order_id: ordId(row.order_id),
      order_number: numbers.get(row.order_id) ?? null,
      status: row.status,
      requested_by: row.requested_by,
      return_method: row.return_method,
      return_warehouse_id: row.return_warehouse_id ? whsId(row.return_warehouse_id) : null,
      return_shipping_paid_by: row.return_shipping_paid_by,
      return_shipping_fee_amount: money(row.return_shipping_fee_amount),
      restocking_fee_amount: money(row.restocking_fee_amount),
      fees_waived: row.fees_waived,
      currency: row.currency,
      items_value_amount: money(row.items_value_amount),
      customer_comment: row.customer_comment,
      staff_note: row.staff_note,
      rejection_reason: row.rejection_reason,
      cancellation_reason: row.cancellation_reason,
      return_deadline_at: iso(row.return_deadline_at),
      tracking_number: row.tracking_number,
      carrier: row.carrier,
      refund_ids: refunds
        .filter((refund) => refund.return_id === row.id)
        .map((refund) => encodePublicId('rfd', refund.id)),
      exchange_order_id: row.exchange_order_id ? ordId(row.exchange_order_id) : null,
      lines: lines
        .filter((line) => line.return_id === row.id)
        .map((line) => {
          const reason = line.reason_id ? reasonById.get(line.reason_id) : undefined;
          const orderLine = names.get(line.order_line_id);
          return {
            id: rtlId(line.id),
            order_line_id: orlId(line.order_line_id),
            product_id: orderLine?.product_id ? encodePublicId('prd', orderLine.product_id) : null,
            product_name: orderLine?.product_name ?? '',
            variant_name: orderLine?.variant_name ?? null,
            sku: orderLine?.sku ?? null,
            photo_asset_ids: line.photo_asset_ids.map((id) => encodePublicId('ast', id)),
            quantity_requested: line.quantity_requested,
            quantity_approved: line.quantity_approved,
            quantity_received: line.quantity_received,
            quantity_restocked: line.quantity_restocked,
            reason: reason ? { id: rrsId(reason.id), code: reason.code, name: reason.name } : null,
            reason_comment: line.reason_comment,
            condition: line.condition,
            inspection_note: line.inspection_note,
            restock_decision: line.restock_decision,
            restock_warehouse_id: line.restock_warehouse_id
              ? whsId(line.restock_warehouse_id)
              : null,
            resolution: line.resolution,
            value_amount: money(line.value_amount),
            exchange_variant_id: line.exchange_variant_id
              ? encodePublicId('var', line.exchange_variant_id)
              : null,
            exchange_quantity: line.exchange_quantity,
            exchange_order_line_id: line.exchange_order_line_id
              ? orlId(line.exchange_order_line_id)
              : null,
          };
        }),
      requested_at: row.requested_at.toISOString(),
      approved_at: iso(row.approved_at),
      rejected_at: iso(row.rejected_at),
      in_transit_at: iso(row.in_transit_at),
      received_at: iso(row.received_at),
      completed_at: iso(row.completed_at),
      cancelled_at: iso(row.cancelled_at),
      version: row.version,
    });
  }
  return out;
}

/** The rows of the returns list: with the customer and channel of the order. */
async function withCustomers(rows: readonly ReturnRow[]): Promise<ReturnListItem[]> {
  if (rows.length === 0) return [];
  const orders = await db
    .select({
      id: schema.salesOrder.id,
      channel_id: schema.salesOrder.channel_id,
      customer_id: schema.salesOrder.customer_id,
      customer_email: schema.salesOrder.customer_email,
      billing_address: schema.salesOrder.billing_address,
    })
    .from(schema.salesOrder)
    .where(inArray(schema.salesOrder.id, [...new Set(rows.map((row) => row.order_id))]));
  const byId = new Map(orders.map((order) => [ordId(order.id), order]));
  return (await presentReturns(rows)).flatMap((item) => {
    const order = byId.get(item.order_id);
    if (!order) return [];
    const address = order.billing_address as Record<string, unknown> | null;
    const name = [address?.['first_name'], address?.['last_name']]
      .filter((part): part is string => typeof part === 'string' && part !== '')
      .join(' ');
    return [
      {
        ...item,
        channel_id: encodePublicId('chn', order.channel_id),
        customer: {
          id: order.customer_id === null ? null : encodePublicId('cus', order.customer_id),
          name: name === '' ? null : name,
          email: order.customer_email,
        },
      },
    ];
  });
}

export async function presentReturn(row: ReturnRow): Promise<Return> {
  return (await presentReturns([row]))[0] as Return;
}

// ---------------------------------------------------------------------------------------------
// Eligibility (BR-F18-50)

type LineEligibility = {
  line: LineRow;
  /** The bundle parent line, when the bundle comes back whole only (BR-F11-24). */
  wholeBundle: string | null;
  returnable: number;
  windowEndsAt: Date | null;
  reasons: (
    | 'returns_disabled'
    | 'order_cancelled'
    | 'not_delivered'
    | 'window_expired'
    | 'non_returnable'
    | 'quantity_exceeded'
  )[];
};

/** Kinds never returnable unless the channel's `non_returnable_rules` say otherwise. */
function nonReturnableKinds(settings: Settings): Set<string> {
  const rules = settings.non_returnable_rules as { product_type_kinds?: unknown } | null;
  const kinds = rules?.product_type_kinds;
  return new Set(Array.isArray(kinds) ? kinds.map(String) : ['gift_card', 'digital']);
}

export async function eligibilityOf(
  deps: Pick<OrderDependencies, 'bundles'>,
  order: OrderRow,
  settings: Settings,
  options: { now: Date; overridePolicy: boolean; storefront: boolean },
): Promise<LineEligibility[]> {
  const lines = await db
    .select()
    .from(schema.orderLine)
    .where(eq(schema.orderLine.order_id, order.id))
    .orderBy(schema.orderLine.sort);
  const anchors = await db.execute<{
    order_line_id: string;
    delivered: Date | null;
    fulfilled: Date | null;
  }>(sql`
    select fl.order_line_id, max(f.delivered_at) as delivered, max(f.fulfilled_at) as fulfilled
    from order_fulfillment_line fl join order_fulfillment f on f.id = fl.fulfillment_id
    where f.order_id = ${order.id} and f.status <> 'cancelled'
    group by fl.order_line_id`);
  const anchorOf = new Map(anchors.rows.map((row) => [row.order_line_id, row]));
  const open = await db.execute<{ order_line_id: string; quantity: number }>(sql`
    select l.order_line_id,
      sum(case when r.status = 'requested' then l.quantity_requested
               else l.quantity_approved - l.quantity_received end)::int as quantity
    from order_return_line l join order_return r on r.id = l.return_id
    where r.order_id = ${order.id} and r.status in ('requested', 'approved', 'in_transit')
    group by l.order_line_id`);
  const openOf = new Map(open.rows.map((row) => [row.order_line_id, row.quantity]));
  const excluded = nonReturnableKinds(settings);
  const parents = bundleParents(lines);
  const bundleRules = await deps.bundles.rules(
    lines.flatMap((line) => (parents.has(line.id) ? (line.product_id ?? []) : [])),
  );
  const whole = new Set(
    lines.flatMap((line) =>
      parents.has(line.id) && bundleRules.get(line.product_id ?? '')?.wholeReturnsOnly
        ? [line.id]
        : [],
    ),
  );
  return lines
    .filter((line) => !parents.has(line.id))
    .map((line) => {
      const reasons: LineEligibility['reasons'] = [];
      if (options.storefront && !settings.allow_customer_returns) reasons.push('returns_disabled');
      if (order.status === 'cancelled') reasons.push('order_cancelled');
      const anchor = anchorOf.get(line.id);
      const at = (() => {
        const value =
          settings.return_window_anchor === 'placed'
            ? order.placed_at
            : settings.return_window_anchor === 'fulfilled'
              ? anchor?.fulfilled
              : anchor?.delivered;
        return value ? new Date(value) : null;
      })();
      if (at === null) reasons.push('not_delivered');
      const windowEndsAt =
        at === null ? null : new Date(at.getTime() + settings.return_window_days * DAY_MS);
      if (!options.overridePolicy) {
        if (windowEndsAt !== null && options.now > windowEndsAt) reasons.push('window_expired');
        if (excluded.has(line.product_type_kind)) reasons.push('non_returnable');
      }
      const returnable = Math.max(
        0,
        line.quantity_fulfilled - line.quantity_returned - (openOf.get(line.id) ?? 0),
      );
      if (returnable === 0) reasons.push('quantity_exceeded');
      return {
        line,
        wholeBundle:
          line.bundle_parent_line_id !== null && whole.has(line.bundle_parent_line_id)
            ? line.bundle_parent_line_id
            : null,
        returnable: reasons.length === 0 ? returnable : 0,
        windowEndsAt,
        reasons,
      };
    });
}

// ---------------------------------------------------------------------------------------------
// Handlers

function omitKeys<T extends object, K extends keyof T>(value: T, keys: readonly K[]): Omit<T, K> {
  const out = { ...value };
  for (const key of keys) Reflect.deleteProperty(out, key);
  return out;
}

const RETURN_SORT: SortColumns = { id: sql`r.id`, requested_at: sql`r.requested_at` };
/** §12.5: the dashboard list filters through the generic `filter` as well as the typed inputs. */
const RETURN_FILTERS = {
  number: ['eq', 'in', 'starts_with'],
  status: ['eq', 'neq', 'in', 'nin'],
  return_method: ['eq', 'in'],
  requested_at: ['lt', 'lte', 'gt', 'gte', 'between'],
  channel_id: ['eq', 'in'],
  warehouse_id: ['eq', 'in'],
  overdue: ['eq'],
} as const;
const RETURN_FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`r.id`, type: 'uuid', prefix: 'ret' },
  /** Returns carry no external reference: the universal filter matches nothing. */
  external_reference: { expr: sql`null::text`, type: 'text' },
  created_at: { expr: sql`r.created_at`, type: 'timestamp' },
  updated_at: { expr: sql`r.updated_at`, type: 'timestamp' },
  number: { expr: sql`r.number`, type: 'text' },
  status: { expr: sql`r.status`, type: 'text' },
  return_method: { expr: sql`r.return_method`, type: 'text' },
  requested_at: { expr: sql`r.requested_at`, type: 'timestamp' },
  channel_id: { expr: sql`o.channel_id`, type: 'uuid', prefix: 'chn' },
  warehouse_id: { expr: sql`r.return_warehouse_id`, type: 'uuid', prefix: 'wh' },
  /** §12.5: still open more than 7 days after the request. */
  overdue: {
    expr: sql`(r.status in ('requested', 'approved', 'in_transit', 'received') and r.requested_at < now() - interval '7 days')`,
    type: 'boolean',
  },
};

export function returnHandlers(deps: OrderDependencies) {
  const stateTransition = (row: ReturnRow, to: string) =>
    new ApiError({ code: 'STATE_TRANSITION', field: 'id', details: { from: row.status, to } });

  /** The return `ref` and its order, both locked (channel guard through the order). */
  async function lockReturn(context: OperationContext, ref: string) {
    const environment = environmentOf(context);
    const id = uuidOf('ret', ref);
    const [found] =
      id === undefined
        ? []
        : await db
            .select({ order_id: schema.orderReturn.order_id })
            .from(schema.orderReturn)
            .where(eq(schema.orderReturn.id, id));
    if (!found || id === undefined) throw notFound('id');
    const order = await findOrder(deps, context, environment.id, ordId(found.order_id), {
      lock: true,
    });
    const [row] = await db
      .select()
      .from(schema.orderReturn)
      .where(eq(schema.orderReturn.id, id))
      .for('update');
    return { order, row: row as ReturnRow };
  }

  /**
   * BR-F11-24: units of a bundle sold with `whole_bundle_only` come back with every component, in
   * bundle quantities. `wanted` holds units per order line.
   */
  async function assertWholeBundles(
    orderId: string,
    wanted: ReadonlyMap<string, number>,
  ): Promise<void> {
    const lines = await db
      .select()
      .from(schema.orderLine)
      .where(eq(schema.orderLine.order_id, orderId))
      .orderBy(schema.orderLine.sort);
    const parents = bundleParents(lines);
    if (parents.size === 0) return;
    const rules = await deps.bundles.rules(
      lines.flatMap((line) => (parents.has(line.id) ? (line.product_id ?? []) : [])),
    );
    const short = bundleShortfall(
      lines,
      wanted,
      (line) => line.quantity - line.quantity_cancelled - line.quantity_returned,
      { parentsOf: (parent) => rules.get(parent.product_id ?? '')?.wholeReturnsOnly === true },
    );
    if (short) {
      throw orderError('BUNDLE_RETURN_INCOMPLETE', 'lines', {
        bundle_line_id: orlId(short.parent.id),
        order_line_id: orlId(short.line.id),
        required_quantity: short.required,
      });
    }
  }

  const linesOf = (returnId: string) =>
    db
      .select()
      .from(schema.orderReturnLine)
      .where(eq(schema.orderReturnLine.return_id, returnId))
      .orderBy(schema.orderReturnLine.sort);

  async function update(row: ReturnRow, fields: Partial<typeof schema.orderReturn.$inferInsert>) {
    const [updated] = await db
      .update(schema.orderReturn)
      .set({ ...fields, version: sql`${schema.orderReturn.version} + 1`, updated_at: deps.now() })
      .where(eq(schema.orderReturn.id, row.id))
      .returning();
    return updated as ReturnRow;
  }

  /** Timeline entry, outbox event and audit of one transition. */
  async function transition(
    context: OperationContext,
    order: OrderRow,
    row: ReturnRow,
    names: { timeline: schema.OrderEventType; event: string; operation: string },
    before: object | null,
  ): Promise<Return> {
    const presented = await presentReturn(row);
    await recordEvent(context, order, names.timeline, {
      return_id: row.id,
      is_customer_visible: true,
      data: { return_id: presented.id, number: row.number, status: row.status },
    });
    await emitOrder(
      context,
      names.event,
      row.id,
      { return: presented, order: { id: ordId(order.id), number: order.number } },
      { channelId: order.channel_id, isTest: order.is_test },
    );
    await writeAudit(deps.audit, context, {
      operation: names.operation,
      action: names.operation === 'return.create' ? 'create' : 'update',
      resource: { type: 'order_return', id: row.id, display: row.number },
      before,
      after: { status: row.status },
      context: { order_id: order.id },
    });
    return presented;
  }

  /** BR-F18-53, BR-F18-57: approve on locked rows; quantities default to what was requested. */
  async function approveRow(
    context: OperationContext,
    order: OrderRow,
    row: ReturnRow,
    input: {
      lines?: readonly { return_line_id: string; quantity_approved: number }[] | undefined;
      return_method?: schema.OrderReturnRow['return_method'] | undefined;
      return_warehouse_id?: string | undefined;
      waive_fees: boolean;
    },
  ): Promise<ReturnRow> {
    const settings = await loadOrderSettings(order.channel_id);
    const lines = await linesOf(row.id);
    const wanted = new Map<string, number>();
    for (const [index, entry] of (input.lines ?? []).entries()) {
      const id = uuidOf('rtl', entry.return_line_id);
      const line = lines.find((candidate) => candidate.id === id);
      if (!line) throw notFound(`lines.${String(index)}.return_line_id`);
      if (entry.quantity_approved > line.quantity_requested) {
        throw invalid(`lines.${String(index)}.quantity_approved`, 'exceeds_requested');
      }
      wanted.set(line.id, entry.quantity_approved);
    }
    // Fewer units than requested may split a bundle; all of them were checked with the request.
    if (
      lines.some(
        (line) => (wanted.get(line.id) ?? line.quantity_requested) < line.quantity_requested,
      )
    ) {
      const approved = new Map<string, number>();
      for (const line of lines) {
        const count = wanted.get(line.id) ?? line.quantity_requested;
        approved.set(line.order_line_id, (approved.get(line.order_line_id) ?? 0) + count);
      }
      await assertWholeBundles(order.id, approved);
    }
    const reasons = await reasonsOf(lines);
    let items = 0n;
    let customerFault = 0n;
    let merchantFault = false;
    for (const line of lines) {
      const approved = wanted.get(line.id) ?? line.quantity_requested;
      const [orderLine] = await db
        .select()
        .from(schema.orderLine)
        .where(eq(schema.orderLine.id, line.order_line_id));
      const value =
        approved === 0 ? 0n : await valueOf(orderLine as LineRow, approved, row.currency);
      items += value;
      const fault = line.reason_id ? reasons.get(line.reason_id)?.fault : undefined;
      if (fault === 'customer') customerFault += value;
      if (fault === 'merchant' || fault === 'carrier') merchantFault = true;
      await db
        .update(schema.orderReturnLine)
        .set({
          quantity_approved: approved,
          value_amount: toNumeric(value),
          updated_at: deps.now(),
        })
        .where(eq(schema.orderReturnLine.id, line.id));
    }
    const method = input.return_method ?? row.return_method;
    const paidBy =
      settings.return_shipping_paid_by === 'by_reason'
        ? merchantFault
          ? 'merchant'
          : 'customer'
        : settings.return_shipping_paid_by;
    const places = await currencyDecimals(row.currency);
    const restocking = ratioOf(
      customerFault,
      parseAmount(settings.restocking_fee_percent),
      parseAmount('100'),
      places,
    );
    const merchantLabel =
      settings.return_label_mode !== 'none' && (method === 'label' || method === 'paperless_code');
    const shippingFee =
      paidBy === 'customer' && merchantLabel ? units(settings.return_shipping_fee_amount) : 0n;
    const warehouseId =
      input.return_warehouse_id === undefined
        ? row.return_warehouse_id
        : (uuidOf('wh', input.return_warehouse_id) ?? null);
    if (method !== 'keep_item' && warehouseId === null) {
      throw new ApiError({ code: 'REQUIRED', field: 'return_warehouse_id' });
    }
    return update(row, {
      status: 'approved',
      return_method: method,
      return_warehouse_id: warehouseId,
      return_shipping_paid_by: paidBy,
      return_shipping_fee_amount: toNumeric(input.waive_fees ? 0n : shippingFee),
      restocking_fee_amount: toNumeric(input.waive_fees ? 0n : restocking),
      fees_waived: input.waive_fees,
      items_value_amount: toNumeric(items),
      approved_at: deps.now(),
      approved_by_type: context.principal.actor.type,
      approved_by_id: context.principal.actor.id,
      return_deadline_at: new Date(deps.now().getTime() + settings.return_ship_by_days * DAY_MS),
    });
  }

  async function reasonsOf(lines: readonly ReturnLineRow[]): Promise<Map<string, ReasonRow>> {
    const ids = [...new Set(lines.flatMap((line) => line.reason_id ?? []))];
    if (ids.length === 0) return new Map();
    const rows = await db
      .select()
      .from(schema.returnReason)
      .where(inArray(schema.returnReason.id, ids));
    return new Map(rows.map((row) => [row.id, row]));
  }

  // ------------------------------------------------------------------------------------------
  // Exchanges (§8.13, F18.12)

  /** BR-F18-51: exchange variants of the same product, sold in the order's channel. */
  async function assertExchanges(
    order: OrderRow,
    entries: { field: string; productId: string | null; variantId: string; quantity: number }[],
  ): Promise<void> {
    if (entries.length === 0) return;
    const keyed = entries.map((entry) => ({ ...entry, key: newId() }));
    const priced = await priceExchange(
      deps,
      order,
      keyed.map((entry) => ({
        returnLineId: entry.key,
        variantId: entry.variantId,
        quantity: entry.quantity,
      })),
    );
    assertExchangeable(
      priced,
      new Map(keyed.map((entry) => [entry.key, entry.productId])),
      (key) => keyed.find((entry) => entry.key === key)?.field ?? 'lines',
    );
  }

  /**
   * §8.13 at completion: the exchange order paid with the credit; on the original order the credit
   * used is a manual refund of the returned lines (`manual_reference = exchange:<number>`, no money
   * moves) and the credit the exchange order did not use is refunded to the original payment (what
   * the providers cannot take back is left as a granted manual refund for staff).
   */
  async function settleExchange(
    context: OperationContext,
    order: OrderRow,
    row: ReturnRow,
    lines: readonly ExchangeLine[],
    returned: readonly { returnLineId: string; orderLineId: string; quantity: number }[],
    credit: bigint,
  ): Promise<string> {
    const created = await createExchangeOrder(deps, context, order, row, lines, credit);
    const now = deps.now();
    for (const [returnLineId, orderLineId] of created.lineIds) {
      await db
        .update(schema.orderReturnLine)
        .set({ exchange_order_line_id: orderLineId, updated_at: now })
        .where(eq(schema.orderReturnLine.id, returnLineId));
    }
    const byOrderLine = new Map<string, { quantity: number; returnLineIds: string[] }>();
    for (const entry of returned) {
      const current = byOrderLine.get(entry.orderLineId) ?? { quantity: 0, returnLineIds: [] };
      current.quantity += entry.quantity;
      current.returnLineIds.push(entry.returnLineId);
      byOrderLine.set(entry.orderLineId, current);
    }
    const fields = (
      method: RefundFields['method'],
      manualReference: string | null,
      notifyCustomer: boolean,
    ): RefundFields => ({
      method,
      reason: null,
      reasonCode: 'return',
      reasonCustomerVisible: false,
      notifyCustomer,
      manualReference,
      idempotencyKey: null,
      settlement: false,
      returnId: row.id,
    });
    if (created.used > 0n) {
      const computed = await computeRefund(
        deps,
        order,
        {
          lines: [...byOrderLine].map(([orderLineId, entry]) => ({
            order_line_id: orlId(orderLineId),
            quantity: entry.quantity,
          })),
          include_shipping: false,
          method: 'manual',
          split_mode: 'latest_first',
        },
        { amount: created.used },
      );
      const credited = await grant(
        deps,
        context,
        order,
        computed,
        fields('manual', `exchange:${created.exchange.number ?? ''}`, false),
        true,
      );
      const refundLines = await db
        .select({
          id: schema.orderRefundLine.id,
          order_line_id: schema.orderRefundLine.order_line_id,
        })
        .from(schema.orderRefundLine)
        .where(eq(schema.orderRefundLine.refund_id, credited.id));
      for (const refundLine of refundLines) {
        const entry = byOrderLine.get(refundLine.order_line_id);
        if (!entry) continue;
        await db
          .update(schema.orderReturnLine)
          .set({ refund_line_id: refundLine.id, updated_at: now })
          .where(inArray(schema.orderReturnLine.id, entry.returnLineIds));
      }
    }
    // A cheaper exchange: the credit left over goes back to the original payment.
    const rest = credit - created.used;
    if (rest > 0n) {
      const online = (await deps.payments.refundable(order.id)).reduce(
        (acc, transaction) => acc + transaction.available,
        0n,
      );
      const toOriginal = rest < online ? rest : online;
      const base = { lines: [], include_shipping: false, split_mode: 'latest_first' as const };
      if (toOriginal > 0n) {
        const computed = await computeRefund(
          deps,
          order,
          { ...base, method: 'original_payment' },
          { amount: toOriginal },
        );
        await grant(deps, context, order, computed, fields('original_payment', null, true), true);
      }
      if (rest > toOriginal) {
        const computed = await computeRefund(
          deps,
          order,
          { ...base, method: 'manual' },
          { amount: rest - toOriginal },
        );
        await grant(deps, context, order, computed, fields('manual', null, true), false);
      }
    }
    return created.exchange.id;
  }

  // ------------------------------------------------------------------------------------------
  // Reasons

  async function findReason(ref: string): Promise<ReasonRow> {
    const id = uuidOf('rrs', ref);
    const [row] =
      id === undefined
        ? []
        : await db.select().from(schema.returnReason).where(eq(schema.returnReason.id, id));
    if (!row) throw notFound('id');
    return row;
  }

  const reasonList = (async (input) => {
    await ensureReturnReasons();
    const conditions = [
      ...(input.is_active === undefined
        ? []
        : [eq(schema.returnReason.is_active, input.is_active)]),
      ...(input.applies_to === undefined
        ? []
        : [inArray(schema.returnReason.applies_to, [input.applies_to, 'both'])]),
    ];
    const rows = await db
      .select()
      .from(schema.returnReason)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(schema.returnReason.sort, schema.returnReason.code)
      .limit(500);
    return {
      items: await presentReasons(rows),
      page_info: {
        has_next_page: false,
        end_cursor: null,
        has_previous_page: false,
        start_cursor: null,
      },
    };
  }) satisfies OperationHandler<typeof returnReasonList>;

  const reasonCreate = (async (input, context) => {
    await ensureReturnReasons();
    const [exists] = await db
      .select({ id: schema.returnReason.id })
      .from(schema.returnReason)
      .where(eq(schema.returnReason.code, input.code));
    if (exists) throw new ApiError({ code: 'UNIQUE', field: 'code' });
    const [row] = await db
      .insert(schema.returnReason)
      .values({
        ...input,
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
      })
      .returning();
    const reason = row as ReasonRow;
    await writeAudit(deps.audit, context, {
      operation: 'return_reason.create',
      action: 'create',
      resource: { type: 'return_reason', id: reason.id, display: reason.code },
      before: null,
      after: presentReason(reason, []),
    });
    return presentReason(reason, []);
  }) satisfies OperationHandler<typeof returnReasonCreate>;

  const reasonUpdate = (async (input, context) => {
    const current = await findReason(input.id);
    assertExpectedVersion(current.version, input.expected_version);
    const fields = omitKeys(input, ['id', 'expected_version']);
    const [row] = await db
      .update(schema.returnReason)
      .set({
        ...fields,
        version: sql`${schema.returnReason.version} + 1`,
        updated_at: deps.now(),
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .where(eq(schema.returnReason.id, current.id))
      .returning();
    const reason = row as ReasonRow;
    await writeAudit(deps.audit, context, {
      operation: 'return_reason.update',
      action: 'update',
      resource: { type: 'return_reason', id: reason.id, display: reason.code },
      before: presentReason(current, []),
      after: presentReason(reason, []),
    });
    return presentReason(reason, await reasonTranslationsOf([reason.id]));
  }) satisfies OperationHandler<typeof returnReasonUpdate>;

  /** §5.10: one locale of a reason; a translation without texts is removed. */
  const reasonTranslate = (async (input, context) => {
    const current = await findReason(input.id);
    const locales = new DbCategoryLocales();
    if (!(await locales.isTranslatable(input.locale))) {
      throw invalid('locale', 'locale_not_enabled');
    }
    const table = schema.returnReasonTranslation;
    const [before] = (await reasonTranslationsOf([current.id])).filter(
      (entry) => entry.locale === input.locale,
    );
    const name = input.name === undefined ? (before?.name ?? null) : input.name;
    const written = input.description === undefined ? before?.description : input.description;
    const description = written === undefined || written === '' ? null : written;
    if (name === null && description === null) {
      await db
        .delete(table)
        .where(and(eq(table.return_reason_id, current.id), eq(table.locale, input.locale)));
    } else {
      const values = {
        name,
        description,
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.translated_by === undefined ? {} : { translated_by: input.translated_by }),
        source_hash: reasonSourceHash(current),
        updated_at: deps.now(),
      };
      await db
        .insert(table)
        .values({ return_reason_id: current.id, locale: input.locale, ...values })
        .onConflictDoUpdate({ target: [table.return_reason_id, table.locale], set: values });
    }
    await writeAudit(deps.audit, context, {
      operation: 'return_reason.translate',
      action: 'update',
      resource: { type: 'return_reason', id: current.id, display: current.code },
      before: { name: before?.name ?? null, description: before?.description ?? null },
      after: { name, description },
      context: { locale: input.locale },
    });
    return presentReason(current, await reasonTranslationsOf([current.id]));
  }) satisfies OperationHandler<typeof returnReasonTranslate>;

  const reasonDelete = (async (input, context) => {
    const current = await findReason(input.id);
    const [used] = await db
      .select({ id: schema.orderReturnLine.id })
      .from(schema.orderReturnLine)
      .where(eq(schema.orderReturnLine.reason_id, current.id))
      .limit(1);
    if (used)
      throw new ApiError({ code: 'DEPENDENCY', field: 'id', details: { used_by: 'order_return' } });
    await db.delete(schema.returnReason).where(eq(schema.returnReason.id, current.id));
    await writeAudit(deps.audit, context, {
      operation: 'return_reason.delete',
      action: 'delete',
      resource: { type: 'return_reason', id: current.id, display: current.code },
      before: presentReason(current, []),
      after: null,
    });
    return { id: rrsId(current.id) };
  }) satisfies OperationHandler<typeof returnReasonDelete>;

  // ------------------------------------------------------------------------------------------
  // Returns

  const list = (async (input, context) => {
    const environment = environmentOf(context);
    const resolved = resolveList(input, {
      filters: RETURN_FILTERS,
      sortable: ['requested_at'],
      defaultSort: [{ field: 'requested_at', direction: 'desc' }],
    });
    const order = input.order_id
      ? (await findOrder(deps, context, environment.id, input.order_id, { field: 'order_id' })).id
      : null;
    const warehouse = input.warehouse_id ? (uuidOf('wh', input.warehouse_id) ?? '') : null;
    const customer = input.customer_id ? (uuidOf('cus', input.customer_id) ?? newId()) : null;
    const reasons = (input.reason_id ?? []).map((ref) => uuidOf('rrs', ref) ?? newId());
    const resolutions = input.resolution ?? [];
    const allowed = await deps.channels.allowed(context);
    const cursorQuery = {
      op: 'return.list',
      filter: {
        order,
        customer,
        warehouse,
        reasons,
        resolutions,
        status: input.status ?? null,
        where: resolved.filter,
      },
      sort: resolved.sort,
    };
    const after = resolved.after ? context.cursors.verify(resolved.after, cursorQuery) : undefined;
    const oneOf = (values: readonly string[]) =>
      sql.join(
        values.map((value) => sql`${value}`),
        sql`, `,
      );
    const conditions = sql`${predicateToSql(resolved.filter, RETURN_FILTER_COLUMNS)}
        ${allowed === null ? sql`` : allowed.size === 0 ? sql`and false` : sql`and o.channel_id in (${oneOf([...allowed])})`}
        ${customer !== null ? sql`and o.customer_id = ${customer}` : sql``}
        ${order !== null ? sql`and r.order_id = ${order}` : sql``}
        ${warehouse !== null ? sql`and r.return_warehouse_id = ${warehouse}` : sql``}
        ${reasons.length > 0 ? sql`and exists (select 1 from order_return_line l where l.return_id = r.id and l.reason_id in (${oneOf(reasons)}))` : sql``}
        ${resolutions.length > 0 ? sql`and exists (select 1 from order_return_line l where l.return_id = r.id and l.resolution in (${oneOf(resolutions)}))` : sql``}
        ${
          input.status && input.status.length > 0
            ? sql`and r.status in (${oneOf(input.status)})`
            : sql``
        }`;
    const source = sql`from order_return r join sales_order o on o.id = r.order_id`;
    const found = await db.execute<{ id: string; requested_at: Date }>(sql`
      select r.id, r.requested_at ${source}
      where ${conditions}
        ${after ? sql`and ${keysetWhere(resolved.sort, after, RETURN_SORT)}` : sql``}
      order by ${orderBy(resolved.sort, RETURN_SORT)}
      limit ${resolved.first + 1}`);
    const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);
    const ids = page.items.map((row) => row.id);
    const rows =
      ids.length === 0
        ? []
        : await db.select().from(schema.orderReturn).where(inArray(schema.orderReturn.id, ids));
    const byId = new Map(rows.map((row) => [row.id, row]));
    let total: number | undefined;
    if (resolved.includeTotal) {
      const counted = await db.execute<{ n: number }>(
        sql`select count(*)::int as n ${source} where ${conditions}`,
      );
      total = counted.rows[0]?.n ?? 0;
    }
    return {
      items: await withCustomers(ids.flatMap((id) => byId.get(id) ?? [])),
      page_info: page.page_info,
      ...(total === undefined ? {} : { total_count: total }),
    };
  }) satisfies OperationHandler<typeof returnList>;

  const get = (async (input, context) => {
    const { row } = await lockReturn(context, input.id);
    return presentReturn(row);
  }) satisfies OperationHandler<typeof returnGet>;

  const eligibility = (async (input, context) => {
    const environment = environmentOf(context);
    const order = await findOrder(deps, context, environment.id, input.order_id, {
      field: 'order_id',
    });
    const settings = await loadOrderSettings(order.channel_id);
    const lines = await eligibilityOf(deps, order, settings, {
      now: deps.now(),
      overridePolicy: false,
      storefront: false,
    });
    return {
      lines: lines.map((entry) => ({
        order_line_id: orlId(entry.line.id),
        returnable_quantity: entry.returnable,
        window_ends_at: iso(entry.windowEndsAt),
        reasons_not_returnable: entry.reasons,
        whole_bundle_line_id: entry.wholeBundle === null ? null : orlId(entry.wholeBundle),
      })),
    };
  }) satisfies OperationHandler<typeof returnEligibility>;

  /** §8.11 `return.request` for staff (`requested_by = staff`) and, later, the storefront. */
  async function request(
    context: OperationContext,
    order: OrderRow,
    input: Parameters<OperationHandler<typeof returnCreate>>[0],
    requestedBy: 'customer' | 'staff' | 'api',
  ): Promise<Return> {
    const settings = await loadOrderSettings(order.channel_id);
    const override = input.override_policy;
    if (override && !context.principal.permissions.has('returns:override_policy')) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        field: 'override_policy',
        details: { required: ['returns:override_policy'] },
      });
    }
    await ensureReturnReasons();
    const eligible = await eligibilityOf(deps, order, settings, {
      now: deps.now(),
      overridePolicy: override,
      storefront: requestedBy === 'customer',
    });
    const byLine = new Map(eligible.map((entry) => [entry.line.id, entry]));
    const wanted = new Map<string, number>();
    const prepared: {
      line: LineRow;
      quantity: number;
      reason: ReasonRow | null;
      comment: string | null;
      photos: string[];
      resolution: schema.OrderReturnLineRow['resolution'];
      exchange: { variantId: string; quantity: number } | null;
    }[] = [];
    for (const [index, entry] of input.lines.entries()) {
      const field = `lines.${String(index)}`;
      const id = uuidOf('orl', entry.order_line_id);
      const state = id === undefined ? undefined : byLine.get(id);
      if (!state) throw notFound(`${field}.order_line_id`);
      const total = (wanted.get(state.line.id) ?? 0) + entry.quantity;
      wanted.set(state.line.id, total);
      const blocking = state.reasons[0];
      if (blocking !== undefined || total > state.returnable) {
        throw orderError('RETURN_NOT_ALLOWED', `${field}.quantity`, {
          order_line_id: orlId(state.line.id),
          reason: blocking ?? 'quantity_exceeded',
          returnable_quantity: state.returnable,
        });
      }
      if (
        !settings.allowed_return_resolutions.includes(entry.resolution) &&
        entry.resolution !== 'none'
      ) {
        throw orderError('RESOLUTION_NOT_ALLOWED', `${field}.resolution`);
      }
      if (!EXECUTABLE.has(entry.resolution)) {
        throw orderError('RESOLUTION_NOT_ALLOWED', `${field}.resolution`, {
          reason: 'not_available',
        });
      }
      // BR-F18-66 (E24): store credit lives on a customer account; a guest order cannot take it.
      if (entry.resolution === 'store_credit' && order.customer_id === null) {
        throw orderError('STORE_CREDIT_REQUIRES_CUSTOMER', `${field}.resolution`);
      }
      // F18.12 (BR-F18-51): the variant the customer gets instead, checked below for all lines.
      let exchange: { variantId: string; quantity: number } | null = null;
      if (entry.resolution === 'exchange') {
        if (entry.exchange_variant_id === undefined) {
          throw invalid(`${field}.exchange_variant_id`, 'required');
        }
        const variantId = decodePublicId('var', entry.exchange_variant_id);
        if (variantId === undefined) {
          throw orderError('RESOLUTION_NOT_ALLOWED', `${field}.exchange_variant_id`, {
            reason: 'exchange_unavailable',
          });
        }
        exchange = { variantId, quantity: entry.exchange_quantity ?? entry.quantity };
      }
      let reason: ReasonRow | null = null;
      if (entry.reason_code !== undefined) {
        const [found] = await db
          .select()
          .from(schema.returnReason)
          .where(eq(schema.returnReason.code, entry.reason_code));
        const usable =
          found?.is_active &&
          found.applies_to !== 'refund' &&
          (requestedBy !== 'customer' || found.is_customer_selectable);
        if (!found || !usable) throw notFound(`${field}.reason_code`);
        reason = found;
        const comment = entry.comment?.trim() ?? '';
        if (
          (found.requires_comment && comment.length === 0) ||
          // A shopper cannot upload a photo yet (F09 storefront uploads): they describe the problem.
          (found.requires_photo &&
            (entry.photo_asset_ids ?? []).length === 0 &&
            (requestedBy !== 'customer' || comment.length === 0))
        ) {
          throw orderError('RETURN_REASON_DETAILS_REQUIRED', `${field}.reason_code`, {
            requires_comment: found.requires_comment,
            requires_photo: found.requires_photo,
          });
        }
      }
      prepared.push({
        line: state.line,
        quantity: entry.quantity,
        reason,
        comment: entry.comment ?? null,
        photos: (entry.photo_asset_ids ?? []).flatMap((ref) => uuidOf('ast', ref) ?? []),
        resolution: entry.resolution,
        exchange,
      });
    }
    await assertExchanges(
      order,
      prepared.flatMap((entry, index) =>
        entry.exchange
          ? [
              {
                field: `lines.${String(index)}.exchange_variant_id`,
                productId: entry.line.product_id,
                ...entry.exchange,
              },
            ]
          : [],
      ),
    );

    if (!override) await assertWholeBundles(order.id, wanted);

    const method = input.return_method ?? 'label';
    let warehouseId: string | null =
      input.return_warehouse_id === undefined
        ? settings.default_return_warehouse_id
        : (uuidOf('wh', input.return_warehouse_id) ?? null);
    if (input.return_warehouse_id !== undefined && warehouseId === null) {
      throw notFound('return_warehouse_id');
    }
    if (warehouseId === null && method !== 'keep_item') {
      const [first] = await db
        .execute<{ warehouse_id: string }>(
          sql`
        select f.warehouse_id from order_fulfillment f
        join order_fulfillment_line fl on fl.fulfillment_id = f.id
        where f.order_id = ${order.id} and f.warehouse_id is not null
          and fl.order_line_id in (${sql.join(
            prepared.map((p) => sql`${p.line.id}`),
            sql`, `,
          )})
        order by f.sequence limit 1`,
        )
        .then((result) => result.rows);
      warehouseId = first?.warehouse_id ?? null;
    }
    if (warehouseId === null && method !== 'keep_item') {
      throw new ApiError({ code: 'REQUIRED', field: 'return_warehouse_id' });
    }

    const now = deps.now();
    const environment = environmentOf(context);
    const number = await allocateNumber(
      'return',
      {
        numbering: await deps.numbering.numbering(),
        environmentKind: environment.kind,
        at: now,
        channelId: order.channel_id,
      },
      async (candidate) => {
        const [taken] = await db
          .select({ id: schema.orderReturn.id })
          .from(schema.orderReturn)
          .where(eq(schema.orderReturn.number, candidate));
        return taken !== undefined;
      },
    );
    let items = 0n;
    const values: bigint[] = [];
    for (const entry of prepared) {
      const value = await valueOf(entry.line, entry.quantity, order.currency);
      values.push(value);
      items += value;
    }
    const [inserted] = await db
      .insert(schema.orderReturn)
      .values({
        order_id: order.id,
        number,
        status: 'requested',
        requested_by: requestedBy,
        return_method: method,
        return_warehouse_id: warehouseId,
        return_shipping_paid_by: 'customer',
        currency: order.currency,
        items_value_amount: toNumeric(items),
        customer_comment: input.customer_comment ?? null,
        staff_note: input.staff_note ?? null,
        requested_at: now,
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
      })
      .returning();
    let row = inserted as ReturnRow;
    await db.insert(schema.orderReturnLine).values(
      prepared.map((entry, index) => ({
        return_id: row.id,
        order_line_id: entry.line.id,
        quantity_requested: entry.quantity,
        reason_id: entry.reason?.id ?? null,
        reason_comment: entry.comment,
        photo_asset_ids: entry.photos,
        resolution: entry.resolution,
        exchange_variant_id: entry.exchange?.variantId ?? null,
        exchange_quantity: entry.exchange?.quantity ?? null,
        value_amount: toNumeric(values[index] ?? 0n),
        sort: index,
      })),
    );
    let presented = await transition(
      context,
      order,
      row,
      { timeline: 'return_requested', event: 'order.return.requested', operation: 'return.create' },
      null,
    );
    if (input.approve_now || !settings.return_requires_approval) {
      const before = row.status;
      row = await approveRow(context, order, row, { waive_fees: false });
      presented = await transition(
        context,
        order,
        row,
        {
          timeline: 'return_approved',
          event: 'order.return.approved',
          operation: 'return.approve',
        },
        { status: before },
      );
    }
    return presented;
  }

  const create = (async (input, context) => {
    const environment = environmentOf(context);
    const order = await findOrder(deps, context, environment.id, input.order_id, {
      field: 'order_id',
      lock: true,
    });
    return request(context, order, input, 'staff');
  }) satisfies OperationHandler<typeof returnCreate>;

  const approve = (async (input, context) => {
    const { order, row } = await lockReturn(context, input.id);
    if (row.status !== 'requested') throw stateTransition(row, 'approved');
    const updated = await approveRow(context, order, row, input);
    return transition(
      context,
      order,
      updated,
      { timeline: 'return_approved', event: 'order.return.approved', operation: 'return.approve' },
      { status: row.status },
    );
  }) satisfies OperationHandler<typeof returnApprove>;

  const reject = (async (input, context) => {
    const { order, row } = await lockReturn(context, input.id);
    if (row.status !== 'requested') throw stateTransition(row, 'rejected');
    const updated = await update(row, {
      status: 'rejected',
      rejection_reason: input.rejection_reason,
      rejected_at: deps.now(),
    });
    return transition(
      context,
      order,
      updated,
      { timeline: 'return_rejected', event: 'order.return.rejected', operation: 'return.reject' },
      { status: row.status },
    );
  }) satisfies OperationHandler<typeof returnReject>;

  const markInTransit = (async (input, context) => {
    const { order, row } = await lockReturn(context, input.id);
    if (row.status !== 'approved') throw stateTransition(row, 'in_transit');
    const updated = await update(row, {
      status: 'in_transit',
      in_transit_at: deps.now(),
      ...(input.tracking_number === undefined ? {} : { tracking_number: input.tracking_number }),
      ...(input.carrier === undefined ? {} : { carrier: input.carrier }),
    });
    return transition(
      context,
      order,
      updated,
      {
        timeline: 'return_in_transit',
        event: 'order.return.in_transit',
        operation: 'return.mark_in_transit',
      },
      { status: row.status },
    );
  }) satisfies OperationHandler<typeof returnMarkInTransit>;

  /** §9.6: the resolution of lines and what happens with the goods, until completion. */
  const updateLines = (async (input, context) => {
    const { order, row } = await lockReturn(context, input.id);
    if (!OPEN.has(row.status)) throw stateTransition(row, row.status);
    const settings = await loadOrderSettings(order.channel_id);
    const lines = await linesOf(row.id);
    const orderLines = await db
      .select({ id: schema.orderLine.id, product_id: schema.orderLine.product_id })
      .from(schema.orderLine)
      .where(eq(schema.orderLine.order_id, order.id));
    const productOf = new Map(orderLines.map((line) => [line.id, line.product_id]));
    const seen = new Set<string>();
    const exchanges: Parameters<typeof assertExchanges>[1] = [];
    const changes: { line: ReturnLineRow; set: Partial<ReturnLineRow> }[] = [];
    for (const [index, entry] of input.lines.entries()) {
      const field = `lines.${String(index)}`;
      const id = uuidOf('rtl', entry.return_line_id);
      const line = lines.find((candidate) => candidate.id === id);
      if (!line) throw notFound(`${field}.return_line_id`);
      if (seen.has(line.id)) throw invalid(`${field}.return_line_id`, 'duplicate_line');
      seen.add(line.id);
      const set: Partial<ReturnLineRow> = {};
      if (
        entry.restock_decision !== undefined &&
        entry.restock_decision !== line.restock_decision
      ) {
        // The units already inspected are back on hand (or not): the decision was carried out.
        if (line.quantity_received > 0) {
          throw invalid(`${field}.restock_decision`, 'already_received');
        }
        set.restock_decision = entry.restock_decision;
      }
      const resolution = entry.resolution ?? line.resolution;
      if (resolution !== line.resolution) {
        if (resolution !== 'none' && !settings.allowed_return_resolutions.includes(resolution)) {
          throw orderError('RESOLUTION_NOT_ALLOWED', `${field}.resolution`);
        }
        if (resolution === 'store_credit' && order.customer_id === null) {
          throw orderError('STORE_CREDIT_REQUIRES_CUSTOMER', `${field}.resolution`);
        }
        set.resolution = resolution;
      }
      if (resolution === 'exchange') {
        const variantId =
          entry.exchange_variant_id === undefined
            ? line.exchange_variant_id
            : (uuidOf('var', entry.exchange_variant_id) ?? null);
        if (variantId === null) throw invalid(`${field}.exchange_variant_id`, 'required');
        const quantity =
          entry.exchange_quantity ??
          line.exchange_quantity ??
          (row.status === 'requested' ? line.quantity_requested : line.quantity_approved);
        exchanges.push({
          field: `${field}.exchange_variant_id`,
          productId: productOf.get(line.order_line_id) ?? null,
          variantId,
          quantity,
        });
        set.exchange_variant_id = variantId;
        set.exchange_quantity = quantity;
      } else if (entry.exchange_variant_id !== undefined || entry.exchange_quantity !== undefined) {
        throw invalid(`${field}.exchange_variant_id`, 'not_an_exchange');
      } else if (line.exchange_variant_id !== null) {
        set.exchange_variant_id = null;
        set.exchange_quantity = null;
      }
      changes.push({ line, set });
    }
    await assertExchanges(order, exchanges);
    for (const { line, set } of changes) {
      if (Object.keys(set).length === 0) continue;
      await db
        .update(schema.orderReturnLine)
        .set({ ...set, updated_at: deps.now() })
        .where(eq(schema.orderReturnLine.id, line.id));
    }
    const updated = await update(row, {});
    const shown = (line: ReturnLineRow, set: Partial<ReturnLineRow> = {}) => ({
      return_line_id: rtlId(line.id),
      resolution: set.resolution ?? line.resolution,
      restock_decision: set.restock_decision ?? line.restock_decision,
    });
    await writeAudit(deps.audit, context, {
      operation: 'return.update_lines',
      action: 'update',
      resource: { type: 'order_return', id: row.id, display: row.number },
      before: { lines: changes.map(({ line }) => shown(line)) },
      after: { lines: changes.map(({ line, set }) => shown(line, set)) },
      context: { order_id: order.id },
    });
    return presentReturn(updated);
  }) satisfies OperationHandler<typeof returnUpdateLines>;

  const preview = (async (input, context) => {
    const { order, row } = await lockReturn(context, input.id);
    if (!OPEN.has(row.status)) throw stateTransition(row, 'completed');
    return previewResolution(deps, order, row, await linesOf(row.id));
  }) satisfies OperationHandler<typeof returnPreviewResolution>;

  /** BR-F18-55: inspected units, F10 restock, returned quantities on the order. */
  const receive = (async (input, context) => {
    const { order, row } = await lockReturn(context, input.id);
    if (row.status !== 'approved' && row.status !== 'in_transit') {
      throw stateTransition(row, 'received');
    }
    if (row.return_method === 'keep_item') throw stateTransition(row, 'received');
    const lines = await linesOf(row.id);
    const reasons = await reasonsOf(lines);
    const restock: Parameters<OrderDependencies['stock']['restock']>[1][number][] = [];
    const now = deps.now();
    for (const [index, item] of input.items.entries()) {
      const field = `items.${String(index)}`;
      const id = uuidOf('rtl', item.return_line_id);
      const line = lines.find((candidate) => candidate.id === id);
      if (!line) throw notFound(`${field}.return_line_id`);
      const received = line.quantity_received + item.quantity_received;
      if (received > line.quantity_approved) {
        throw orderError('RECEIVE_EXCEEDS_APPROVED', `${field}.quantity_received`, {
          approved: line.quantity_approved,
          received: line.quantity_received,
        });
      }
      const decision =
        item.restock_decision ??
        line.restock_decision ??
        (line.reason_id ? reasons.get(line.reason_id)?.default_restock_decision : undefined) ??
        'restock';
      const warehouseId =
        item.restock_warehouse_id === undefined
          ? (line.restock_warehouse_id ?? row.return_warehouse_id)
          : (uuidOf('wh', item.restock_warehouse_id) ?? null);
      if (item.restock_warehouse_id !== undefined && warehouseId === null) {
        throw notFound(`${field}.restock_warehouse_id`);
      }
      const [orderLine] = await db
        .select()
        .from(schema.orderLine)
        .where(eq(schema.orderLine.id, line.order_line_id))
        .for('update');
      const restocked =
        decision === 'restock' && item.quantity_received > 0 && orderLine?.variant_id && warehouseId
          ? item.quantity_received
          : 0;
      if (restocked > 0 && orderLine?.variant_id && warehouseId) {
        restock.push({
          variantId: orderLine.variant_id,
          warehouseId,
          quantity: restocked,
          reason: 'return_restock',
          reference: { type: 'return', id: row.id, number: row.number },
          orderId: order.id,
        });
      }
      await db
        .update(schema.orderReturnLine)
        .set({
          quantity_received: received,
          quantity_restocked: line.quantity_restocked + restocked,
          ...(item.condition === undefined ? {} : { condition: item.condition }),
          ...(item.note === undefined ? {} : { inspection_note: item.note }),
          restock_decision: decision,
          restock_warehouse_id: warehouseId,
          updated_at: now,
        })
        .where(eq(schema.orderReturnLine.id, line.id));
      line.quantity_received = received;
      if (item.quantity_received > 0) {
        await db
          .update(schema.orderLine)
          .set({
            quantity_returned: sql`${schema.orderLine.quantity_returned} + ${item.quantity_received}`,
            updated_at: now,
          })
          .where(eq(schema.orderLine.id, line.order_line_id));
        // The fulfillment lines of the order line take the units, oldest shipment first.
        let left = item.quantity_received;
        const fulfillmentLines = await db.execute<{ id: string; free: number }>(sql`
          select fl.id, (fl.quantity - fl.quantity_returned)::int as free
          from order_fulfillment_line fl join order_fulfillment f on f.id = fl.fulfillment_id
          where fl.order_line_id = ${line.order_line_id} and f.status <> 'cancelled'
            and fl.quantity > fl.quantity_returned
          order by f.sequence for update of fl`);
        for (const candidate of fulfillmentLines.rows) {
          if (left === 0) break;
          const take = Math.min(left, candidate.free);
          await db
            .update(schema.orderFulfillmentLine)
            .set({
              quantity_returned: sql`${schema.orderFulfillmentLine.quantity_returned} + ${take}`,
            })
            .where(eq(schema.orderFulfillmentLine.id, candidate.id));
          left -= take;
        }
      }
    }
    if (restock.length > 0) {
      await deps.stock.restock(context, restock);
      await recordEvent(context, order, 'return_items_restocked', {
        return_id: row.id,
        data: {
          return_id: retId(row.id),
          items: restock.map((item) => ({
            warehouse_id: whsId(item.warehouseId),
            quantity: item.quantity,
          })),
        },
      });
    }
    const done = lines.every((line) => line.quantity_received >= line.quantity_approved);
    if (!done && !input.close_remaining) {
      const updated = await update(row, {});
      await recomputeStatus(deps, context, order);
      return presentReturn(updated);
    }
    const updated = await update(row, { status: 'received', received_at: now });
    const [current] = await db
      .select()
      .from(schema.salesOrder)
      .where(eq(schema.salesOrder.id, order.id));
    await recomputeStatus(deps, context, current as OrderRow);
    return transition(
      context,
      order,
      updated,
      { timeline: 'return_received', event: 'order.return.received', operation: 'return.receive' },
      { status: row.status },
    );
  }) satisfies OperationHandler<typeof returnReceive>;

  /**
   * BR-F18-56: refund lines become one refund to the original payment, store credit lines one
   * F13 credit with the channel's bonus, exchange lines the exchange order. The fees go on the
   * refund first, then on the store credit, then on the exchange credit (BR-F18-57).
   */
  const complete = (async (input, context) => {
    const { order, row } = await lockReturn(context, input.id);
    const keepItem = row.return_method === 'keep_item';
    if (!(row.status === 'received' || (row.status === 'approved' && keepItem))) {
      throw stateTransition(row, 'completed');
    }
    const lines = await linesOf(row.id);
    const unitsOf = (line: ReturnLineRow) =>
      keepItem ? line.quantity_approved : line.quantity_received;
    const plan = await planResolution(row, lines, unitsOf);
    if (plan.storeCredit) {
      if (order.customer_id === null) throw orderError('STORE_CREDIT_REQUIRES_CUSTOMER', 'id');
      requireMethodPermission(context, 'store_credit');
    }
    const settle = async (
      method: 'original_payment' | 'manual' | 'store_credit',
      computed: ComputedRefund,
      idempotencyKey: string,
    ) => {
      const refund = await grant(
        deps,
        context,
        order,
        computed,
        {
          method,
          reason: row.number,
          reasonCode: 'return',
          reasonCustomerVisible: false,
          notifyCustomer: true,
          manualReference: null,
          idempotencyKey,
          settlement: false,
          returnId: row.id,
        },
        // Staff execute a manual refund once the money is handed over.
        method !== 'manual',
      );
      await writeAudit(deps.audit, context, {
        operation: 'order_refund.create',
        action: 'create',
        resource: { type: 'order_refund', id: refund.id, display: rfdId(refund.id) },
        after: { status: refund.status, amount: refund.amount, method: refund.method },
        context: { order_id: order.id, return_id: row.id },
      });
    };
    // A resolution the fees use up entirely is not made (BR-F18-57).
    if (plan.refund && plan.refund.value > plan.refund.fees) {
      const refunds = await computeReturnRefunds(deps, order, plan.refund);
      for (const [index, refund] of refunds.entries()) {
        const key = index === 0 ? `return:${row.id}` : `return:${row.id}:${refund.method}`;
        await settle(refund.method, refund.computed, key);
      }
    }
    if (plan.storeCredit && plan.storeCredit.value > plan.storeCredit.fees) {
      // AC-F18-22: the refund of method store_credit carries the bonus (refunds.ts) and its
      // F13 credit is amount + bonus with source `return_resolution`.
      const input = refundInput(plan.storeCredit, 'store_credit');
      const computed = await computeRefund(deps, order, input);
      await settle('store_credit', computed, `return:${row.id}:store_credit`);
    }
    let exchangeOrderId: string | null = null;
    if (plan.exchange) {
      exchangeOrderId = await settleExchange(
        context,
        order,
        row,
        plan.exchange.wanted,
        plan.exchange.returned,
        plan.exchange.value - plan.exchange.fees,
      );
    }
    if (keepItem) {
      for (const line of lines) {
        await db
          .update(schema.orderReturnLine)
          .set({ quantity_received: line.quantity_approved, updated_at: deps.now() })
          .where(eq(schema.orderReturnLine.id, line.id));
      }
    }
    const updated = await update(row, {
      status: 'completed',
      completed_at: deps.now(),
      ...(exchangeOrderId === null ? {} : { exchange_order_id: exchangeOrderId }),
    });
    return transition(
      context,
      order,
      updated,
      {
        timeline: 'return_completed',
        event: 'order.return.completed',
        operation: 'return.complete',
      },
      { status: row.status },
    );
  }) satisfies OperationHandler<typeof returnComplete>;

  const cancel = (async (input, context) => {
    const { order, row } = await lockReturn(context, input.id);
    if (row.status !== 'requested' && row.status !== 'approved') {
      throw stateTransition(row, 'cancelled');
    }
    const updated = await update(row, {
      status: 'cancelled',
      cancellation_reason: input.reason,
      cancelled_at: deps.now(),
    });
    return transition(
      context,
      order,
      updated,
      { timeline: 'return_cancelled', event: 'order.return.cancelled', operation: 'return.cancel' },
      { status: row.status },
    );
  }) satisfies OperationHandler<typeof returnCancel>;

  return {
    reasonList,
    reasonCreate,
    reasonUpdate,
    reasonTranslate,
    reasonDelete,
    list,
    get,
    eligibility,
    create,
    approve,
    reject,
    markInTransit,
    updateLines,
    preview,
    receive,
    complete,
    cancel,
    request,
  };
}
