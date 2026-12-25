import { randomBytes } from 'node:crypto';
import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  draftOrderCompleted,
  draftOrderCreated,
  draftOrderUpdated,
  orderError,
  resolveList,
  shippingError,
  type DraftOrderSummary,
  type draftOrderApplyVoucher,
  type draftOrderBulkDelete,
  type draftOrderCalculate,
  type draftOrderComplete,
  type draftOrderCreate,
  type draftOrderDelete,
  type draftOrderDeliveryOptions,
  type draftOrderGet,
  type draftOrderLineRemove,
  type draftOrderLinesAdd,
  type draftOrderLineUpdate,
  type draftOrderList,
  type draftOrderRefreshPrices,
  type draftOrderRemoveManualDiscount,
  type draftOrderRemoveVoucher,
  type draftOrderSetDelivery,
  type draftOrderSetManualDiscount,
  type draftOrderUpdate,
  type ListSpec,
  type orderCreate,
  type orderReissue,
} from '@commerce/contracts';
import { and, db, eq, newId, schema, sql, type SQL } from '@commerce/db';
import { environmentOf, writeAudit } from '../attributes/support.js';
import { DbCheckoutCustomers } from '../customers/checkout-customers.js';
import { commitDiscounts } from '../discounts/redemptions.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { allocationService } from '../inventory/allocations.js';
import { resolveInventoryDependencies } from '../inventory/ports.js';
import { loadPolicy } from '../inventory/stock-locks.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { unpaidDueAt } from './create.js';
import {
  assertListed,
  createdColumns,
  draftCustomer,
  draftEventData,
  draftLines,
  draftStateOf,
  findDraft,
  insertDraftLines,
  missingOf,
  presentDraft,
  priceDraft,
  pricingAddress,
  type DraftState,
} from './drafts.js';
import { orderDelivery } from './edits.js';
import { autoIssueInvoice } from './invoices.js';
import { allocateNumber } from './numbering.js';
import { confirmOrder, recomputePayment } from './payment-status.js';
import type { OrderDependencies } from './ports.js';
import { eventData, loadView, ordersByIds, presentOrder, presentSummaries } from './present.js';
import { defaultLocale, loadOrderSettings } from './settings.js';
import {
  actorColumns,
  chnId,
  cusId,
  emitOrder,
  findChannel,
  findOrder,
  idList,
  invalid,
  orlId,
  ordId,
  recordEvent,
  uuidOf,
  varId,
  type OrderRow,
} from './support.js';

// F18 §9.3 draft order operations (slice F18.4). Every change locks the draft, checks the
// version, writes, prices again through F15.15 (§8.6) and records `draft_updated` with
// `draft_order.updated`. Completion turns the row into a placed order (BR-F18-23/24).

type Context = OperationContext;
type DraftCreateInput = Parameters<OperationHandler<typeof draftOrderCreate>>[0];
type DraftCompleteInput = Parameters<OperationHandler<typeof draftOrderComplete>>[0];

/** How a draft starts: staff or API draft, an `order.create` call or an `order.reissue`. */
type DraftOrigin = {
  kind: 'draft' | 'api' | 'reissue';
  reissueReason?: 'replacement' | 'reship';
  originalOrderId?: string;
  /** The caller sets the prices itself (reissue): no override permission is asked. */
  trusted?: boolean;
};

function assertPermission(context: Context, permission: string, field?: string): void {
  if (!context.principal.permissions.has(permission)) {
    throw new ApiError({
      code: 'PERMISSION_DENIED',
      ...(field === undefined ? {} : { field }),
      details: { missing_permissions: [permission], reason: 'missing_permissions' },
    });
  }
}

function normalizeTags(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const [index, raw] of values.entries()) {
    const tag = raw.trim().toLowerCase();
    if (tag === '' || tag.length > 64) throw invalid(`tags[${String(index)}]`, 'invalid_tag');
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
}

const LIST_SPEC: ListSpec = {
  filters: {},
  sortable: ['created_at', 'updated_at', 'total_gross'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  created_at: sql`created_at`,
  updated_at: sql`updated_at`,
  total_gross: sql`total_gross_amount`,
};
const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

function rawId(prefix: string, ref: string, field: string): string {
  const id = uuidOf(prefix, ref);
  if (id === undefined) throw invalid(field, 'invalid_id');
  return id;
}

/** The context `insertOrder`-style helpers and F10 take (environment facts included). */
function ledgerContext(context: Context) {
  const environment = environmentOf(context);
  return {
    requestId: context.requestId,
    principal: context.principal,
    ...(context.via ? { via: context.via } : {}),
    environmentId: environment.id,
    environmentKind: environment.kind,
  };
}

export function draftHandlers(deps: OrderDependencies) {
  let allocations: ReturnType<typeof allocationService> | undefined;
  const allocator = () => {
    allocations ??= allocationService(resolveInventoryDependencies());
    return allocations;
  };

  /** Locks the draft, checks the version, runs `change`, prices and records the update. */
  async function mutate(
    input: { id: string; expected_version?: number | undefined },
    context: Context,
    operation: string,
    change: (
      row: OrderRow,
    ) => Promise<{ added?: Set<string>; changes: Record<string, unknown> } | undefined>,
    options: { refresh?: boolean } = {},
  ) {
    const current = await findDraft(deps, context, input.id, { lock: true });
    assertExpectedVersion(current.version, input.expected_version);
    const outcome = await change(current);
    const [fresh] = await db
      .select()
      .from(schema.salesOrder)
      .where(eq(schema.salesOrder.id, current.id));
    const { row, result } = await priceDraft(deps, context, fresh ?? current, {
      refresh: options.refresh ?? false,
    });
    if (outcome?.added) assertListed(result, outcome.added);
    await recordEvent(context, row, 'draft_updated', { data: { changes: outcome?.changes ?? {} } });
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'order', id: row.id },
      before: current,
      after: row,
    });
    await emitOrder(context, draftOrderUpdated.type, row.id, draftEventData(row), {
      channelId: row.channel_id,
      isTest: row.is_test,
    });
    return presentDraft(row, context);
  }

  async function lineOf(row: OrderRow, ref: string) {
    const id = uuidOf('orl', ref);
    if (id === undefined) throw new ApiError({ code: 'NOT_FOUND', field: 'line_id' });
    const [line] = await db
      .select()
      .from(schema.orderLine)
      .where(and(eq(schema.orderLine.order_id, row.id), eq(schema.orderLine.id, id)));
    if (!line) throw new ApiError({ code: 'NOT_FOUND', field: 'line_id' });
    return line;
  }

  async function setState(row: OrderRow, patch: Partial<DraftState>) {
    await db
      .update(schema.salesOrder)
      .set({ draft_state: { ...draftStateOf(row), ...patch } })
      .where(eq(schema.salesOrder.id, row.id));
  }

  /** A delivery choice as the state keeps it; the method id comes from the option id. */
  const deliveryOf = (
    input: NonNullable<DraftCreateInput['delivery']>,
  ): NonNullable<DraftState['delivery']> => ({
    option_id: input.option_id,
    method_id: input.option_id.startsWith('shm_')
      ? (decodePublicId('shm', input.option_id) ?? null)
      : null,
    pickup_point_id: input.pickup_point_id ?? null,
    price_override: input.price_override ?? null,
    reason: input.reason ?? null,
  });

  /**
   * `draft_order.create`, also the first step of `order.create` (origin api, no draft events) and
   * of `order.reissue` (origin reissue, linked to the original order).
   */
  async function createDraft(
    input: DraftCreateInput,
    context: Context,
    origin: DraftOrigin = { kind: 'draft' },
  ): Promise<OrderRow> {
    const environment = environmentOf(context);
    const channel = await findChannel(input.channel_id);
    const allowed = await deps.channels.allowed(context);
    if (allowed !== null && !allowed.has(channel.id)) {
      throw new ApiError({ code: 'NOT_FOUND', field: 'channel_id' });
    }
    // A reissue sets its own prices (free or the price paid): no override permission.
    if (!origin.trusted && input.lines.some((line) => line.price_override !== undefined)) {
      assertPermission(context, 'draft_orders:override_price', 'lines');
    }
    if (input.manual_discounts.length > 0) {
      assertPermission(context, 'discounts:apply_manual', 'manual_discounts');
    }
    if (input.delivery?.price_override !== undefined) {
      if (!origin.trusted) {
        assertPermission(context, 'draft_orders:override_price', 'delivery.price_override');
      }
      if (!input.delivery.reason) {
        throw orderError('PRICE_OVERRIDE_REASON_REQUIRED', 'delivery.reason');
      }
    }
    const customer = (await draftCustomer(input.customer_id, input.customer_email)) ?? {
      customerId: null,
      email: null,
    };
    const now = deps.now();
    const settings = await loadOrderSettings(channel.id);
    const orderManual = input.manual_discounts.filter((entry) => entry.scope === 'order');
    if (orderManual.length > 1) throw invalid('manual_discounts', 'one_order_discount');
    const firstManual = orderManual[0];
    const state: DraftState = {
      voucher_codes: input.voucher_codes.map((code) => ({
        code,
        status: 'inactive',
        error_code: null,
      })),
      manual_order_discount: firstManual
        ? {
            value_type: firstManual.value_type,
            value: firstManual.value,
            reason: firstManual.reason,
          }
        : null,
      delivery: input.delivery ? deliveryOf(input.delivery) : null,
      no_shipping: false,
      warnings: [],
      tax_status: 'not_calculated',
      delivery_status: 'not_required',
    };
    // `from_order_id` copies the open quantities, the customer and the addresses of an order.
    let source: OrderRow | null = null;
    let lines = input.lines;
    if (input.from_order_id) {
      source = await findOrder(deps, context, environment.id, input.from_order_id, {
        field: 'from_order_id',
      });
      const copied = await draftLines(source.id);
      lines = [
        ...copied.flatMap((line) =>
          line.variant_id && line.quantity - line.quantity_cancelled > 0
            ? [
                {
                  variant_id: varId(line.variant_id),
                  quantity: line.quantity - line.quantity_cancelled,
                },
              ]
            : [],
        ),
        ...lines,
      ];
    }
    const numbering = await deps.numbering.numbering();
    const draftNumber = await allocateNumber(
      'draft_order',
      {
        numbering,
        environmentKind: environment.kind,
        at: now,
        channelId: channel.id,
        channelCode: channel.code,
      },
      async (candidate) => {
        const [row] = await db
          .select({ id: schema.salesOrder.id })
          .from(schema.salesOrder)
          .where(eq(schema.salesOrder.draft_number, candidate))
          .limit(1);
        return row !== undefined;
      },
    );
    const id = newId();
    const [created] = await db
      .insert(schema.salesOrder)
      .values({
        id,
        environment_id: environment.id,
        draft_number: draftNumber,
        public_token: randomBytes(24).toString('base64url'),
        status: 'draft',
        origin: origin.kind,
        reissue_reason: origin.reissueReason ?? null,
        original_order_id: origin.originalOrderId ?? null,
        channel_id: channel.id,
        customer_id: customer.customerId ?? source?.customer_id ?? null,
        customer_email: customer.email ?? source?.customer_email ?? null,
        customer_phone: input.customer_phone ?? source?.customer_phone ?? null,
        customer_locale:
          input.customer_locale ?? source?.customer_locale ?? (await defaultLocale()) ?? 'en',
        customer_note: input.customer_note ?? null,
        billing_address:
          (input.billing_address as schema.OrderAddress | undefined) ??
          source?.billing_address ??
          null,
        shipping_address:
          (input.shipping_address as schema.OrderAddress | undefined) ??
          source?.shipping_address ??
          null,
        requires_shipping: true,
        currency: channel.currency_code,
        prices_entered_with_tax: true,
        display_gross_prices: true,
        tax_calculation_strategy: 'flat_rates',
        tags: input.tags ? normalizeTags(input.tags) : [],
        is_test: environment.kind !== 'production',
        draft_state: state,
        draft_expires_at:
          settings.draft_order_expiry_days === null
            ? null
            : new Date(now.getTime() + settings.draft_order_expiry_days * 86_400_000),
        metadata: input.metadata ?? {},
        ...createdColumns(context),
      })
      .returning();
    const draft = created as OrderRow;
    const added = await insertDraftLines(context, draft, lines);
    // A manual line discount on create names the line by its variant (§9.3).
    const inserted = await draftLines(id);
    for (const entry of input.manual_discounts.filter((item) => item.scope === 'line')) {
      const variantId = entry.line_id ? decodePublicId('var', entry.line_id) : undefined;
      const target = inserted.find(
        (line) => variantId !== undefined && line.variant_id === variantId,
      );
      if (!target) throw invalid('manual_discounts', 'unknown_line');
      await db
        .update(schema.orderLine)
        .set({
          unit_discount_type: entry.value_type,
          unit_discount_value: entry.value,
          unit_discount_reason: entry.reason,
        })
        .where(eq(schema.orderLine.id, target.id));
    }
    const { row, result } = await priceDraft(deps, context, draft, { touch: false });
    assertListed(result, added);
    // `order.create` places the order at once: its draft step leaves no draft trace.
    if (origin.kind === 'api') return row;
    if (origin.originalOrderId) {
      await recordEvent(context, row, 'draft_created_from_replace', {
        data: { original_order_id: ordId(origin.originalOrderId), reason: origin.reissueReason },
      });
      await recordEvent(
        context,
        { id: origin.originalOrderId, environment_id: row.environment_id },
        'reissued',
        { data: { new_order_id: ordId(row.id), reason: origin.reissueReason } },
      );
    } else {
      await recordEvent(context, row, 'draft_created', {
        data: {
          source: source ? 'from_order' : context.via ? 'api' : 'staff',
          ...(source ? { order_id: ordId(source.id) } : {}),
        },
      });
    }
    await writeAudit(deps.audit, context, {
      operation: 'draft_order.create',
      action: 'create',
      resource: { type: 'order', id: row.id },
      after: row,
    });
    await emitOrder(context, draftOrderCreated.type, row.id, draftEventData(row), {
      channelId: row.channel_id,
      isTest: row.is_test,
    });
    return row;
  }

  /** `draft_order.complete`, also the last step of `order.create`. */
  async function completeDraft(input: DraftCompleteInput, context: Context) {
    const current = await findDraft(deps, context, input.id, { lock: true });
    assertExpectedVersion(current.version, input.expected_version);
    // §8.6: the final pricing refreshes the prices that are no longer frozen.
    const { row: priced, result } = await priceDraft(deps, context, current, { touch: false });
    const state = draftStateOf(priced);
    const missing = missingOf(priced, state);
    if (missing.length > 0) throw orderError('DRAFT_INCOMPLETE', undefined, { missing });

    const environment = environmentOf(context);
    const now = deps.now();
    const settings = await loadOrderSettings(priced.channel_id);
    const channel = await findChannel(priced.channel_id);
    const number = await allocateNumber(
      'order',
      {
        numbering: await deps.numbering.numbering(),
        environmentKind: environment.kind,
        at: now,
        channelId: priced.channel_id,
        channelCode: channel.code,
      },
      async (candidate) => {
        const [row] = await db
          .select({ id: schema.salesOrder.id })
          .from(schema.salesOrder)
          .where(eq(schema.salesOrder.number, candidate))
          .limit(1);
        return row !== undefined;
      },
    );
    const owes = Number(priced.total_gross_amount) > 0;
    const [placed] = await db
      .update(schema.salesOrder)
      .set({
        number,
        status: 'unconfirmed',
        placed_at: now,
        payment_due_at: unpaidDueAt(settings, now, { awaitingPayment: owes }),
        draft_expires_at: null,
        prices_frozen_until: null,
        version: sql`${schema.salesOrder.version} + 1`,
        updated_at: now,
        ...actorColumns(context),
      })
      .where(eq(schema.salesOrder.id, priced.id))
      .returning();
    if (!placed) throw new ApiError({ code: 'INTERNAL' });

    // F13 §8.16: the draft's discounts are redeemed (`is_draft_order`).
    const codeIds = result.codeStates.flatMap((entry) =>
      entry.status === 'applied' && entry.voucherCodeId ? [entry.voucherCodeId] : [],
    );
    if (result.discounts.length > 0 || codeIds.length > 0) {
      await commitDiscounts(
        {
          checkoutId: null,
          orderId: placed.id,
          isDraftOrder: true,
          channelId: placed.channel_id,
          currency: placed.currency,
          customer:
            placed.customer_id === null && placed.customer_email === null
              ? null
              : { id: placed.customer_id, email: placed.customer_email },
          applied: result.discounts
            .filter((discount) => discount.source !== 'manual')
            .map((discount) => ({
              source: discount.source,
              source_id: discount.sourceId,
              promotion_rule_id: discount.promotionRuleId,
              voucher_code_id: discount.voucherCodeId,
              amount: discount.amount,
              application_count: discount.applicationCount,
            })),
          codeIds,
          now,
        },
        context,
      );
    }

    // F10 (§8.5.1): staff orders fail on a shortage unless `allow_oversell`; with
    // `allocate_on = payment` the order allocates when it is paid.
    const lines = await draftLines(placed.id);
    const policy = await loadPolicy(placed.channel_id);
    const allocatable = lines.flatMap((line) =>
      line.variant_id ? [{ id: line.id, variantId: line.variant_id, quantity: line.quantity }] : [],
    );
    if (allocatable.length > 0 && policy.allocateOn !== 'payment') {
      const ship = placed.shipping_address;
      await allocator().allocate(
        ledgerContext(context),
        {
          id: placed.id,
          number,
          channelId: placed.channel_id,
          origin: placed.origin,
          ...(ship?.country
            ? {
                destination: {
                  country: ship.country,
                  ...(ship.country_area ? { country_area: ship.country_area } : {}),
                  ...(ship.postal_code ? { postal_code: ship.postal_code } : {}),
                },
              }
            : {}),
          ...(placed.collection_point_warehouse_id
            ? { pickupWarehouseId: placed.collection_point_warehouse_id }
            : {}),
          lines: allocatable,
        },
        { source: 'order_created', allowOversell: input.allow_oversell },
      );
    }

    // `order.create` (origin api) has no draft step to speak of: `placed {origin}`.
    const fromDraft = placed.origin !== 'api';
    await recordEvent(context, placed, fromDraft ? 'placed_from_draft' : 'placed', {
      is_customer_visible: true,
      data: fromDraft ? { draft_number: placed.draft_number } : { origin: placed.origin, number },
      occurred_at: now,
    });
    // BR-F18-24: a draft is staff-confirmed, unless it is held.
    let order = placed;
    if (!placed.is_on_hold) order = await confirmOrder(deps, context, placed, 'manual');
    order = (await recomputePayment(deps, context, order.id))?.order ?? order;
    await writeAudit(deps.audit, context, {
      operation: fromDraft ? 'draft_order.complete' : 'order.create',
      action: 'update',
      resource: { type: 'order', id: order.id },
      before: current,
      after: order,
      context: { allow_oversell: input.allow_oversell, notify_customer: input.notify_customer },
    });
    const view = eventData(await presentOrder(await loadView(order), new Set()));
    const options = { channelId: order.channel_id, isTest: order.is_test };
    if (fromDraft) {
      await emitOrder(
        context,
        draftOrderCompleted.type,
        order.id,
        { ...draftEventData(order), order_number: number },
        options,
      );
    }
    await emitOrder(context, 'order.created', order.id, view, options);
    if (order.confirmed_at !== null) {
      await emitOrder(context, 'order.confirmed', order.id, view, options);
    }
    // §5.14 `auto_issue_invoice_on = order_placed` (F18.13).
    await autoIssueInvoice(deps, order, 'order_placed', context);
    return presentOrder(await loadView(order), context.principal.permissions);
  }

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'draft_order.list',
        search: list.search,
        filter: [
          input.channel_ids ?? null,
          input.customer_id ?? null,
          input.created_by ?? null,
          input.expires_before ?? null,
        ],
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const allowed = await deps.channels.allowed(context);
      const parts: SQL[] = [sql`status = 'draft'`];
      if (allowed !== null) {
        parts.push(allowed.size === 0 ? sql`false` : sql`channel_id in (${idList([...allowed])})`);
      }
      if (input.channel_ids?.length) {
        const ids = input.channel_ids.map((ref, index) =>
          rawId('chn', ref, `channel_ids[${String(index)}]`),
        );
        parts.push(sql`channel_id in (${idList(ids)})`);
      }
      if (input.customer_id) {
        parts.push(sql`customer_id = ${rawId('cus', input.customer_id, 'customer_id')}`);
      }
      if (input.created_by) {
        const actor = decodePublicId('usr', input.created_by) ?? input.created_by;
        parts.push(sql`created_by_id::text = ${actor}`);
      }
      if (input.expires_before) {
        parts.push(sql`draft_expires_at < ${new Date(input.expires_before)}`);
      }
      if (list.search !== undefined) {
        const like = `%${escapeLike(list.search.trim().replace(/^#/, ''))}%`;
        parts.push(sql`(draft_number ilike ${like} or customer_email::text ilike ${like}
          or (coalesce(billing_address->>'first_name', '') || ' ' || coalesce(billing_address->>'last_name', '')) ilike ${like})`);
      }
      const conditions = sql.join(parts, sql` and `);
      const found = await db.execute<Record<string, unknown> & { id: string }>(sql`
        select id, created_at, updated_at, total_gross_amount as total_gross
        from sales_order
        where environment_id = ${environment.id} and ${conditions}
          and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      const rows = await ordersByIds(page.items.map((row) => row.id));
      const summaries = await presentSummaries(rows);
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from sales_order where environment_id = ${environment.id} and ${conditions}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: rows.map((row, index): DraftOrderSummary => ({
          ...(summaries[index] as DraftOrderSummary),
          draft_number: row.draft_number,
          draft_expires_at: row.draft_expires_at?.toISOString() ?? null,
          created_at: row.created_at.toISOString(),
        })),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof draftOrderList>,

    get: (async (input, context) =>
      presentDraft(await findDraft(deps, context, input.id), context)) satisfies OperationHandler<
      typeof draftOrderGet
    >,

    create: (async (input, context) =>
      presentDraft(await createDraft(input, context), context)) satisfies OperationHandler<
      typeof draftOrderCreate
    >,

    update: (async (input, context) =>
      mutate(input, context, 'draft_order.update', async (row) => {
        const values: Partial<OrderRow> = {};
        const customer = await draftCustomer(input.customer_id, input.customer_email);
        if (customer) {
          if (input.customer_id !== undefined) values.customer_id = customer.customerId;
          values.customer_email = customer.email;
        }
        if (input.customer_phone !== undefined) values.customer_phone = input.customer_phone;
        if (input.billing_address !== undefined) {
          values.billing_address = input.billing_address as schema.OrderAddress | null;
        }
        if (input.shipping_address !== undefined) {
          values.shipping_address = input.shipping_address as schema.OrderAddress | null;
        }
        if (input.customer_note !== undefined) values.customer_note = input.customer_note;
        if (input.customer_locale !== undefined) values.customer_locale = input.customer_locale;
        if (input.tags !== undefined) values.tags = normalizeTags(input.tags);
        if (input.metadata !== undefined) values.metadata = { ...row.metadata, ...input.metadata };
        if (Object.keys(values).length > 0) {
          await db.update(schema.salesOrder).set(values).where(eq(schema.salesOrder.id, row.id));
        }
        const customerId = values.customer_id === undefined ? row.customer_id : values.customer_id;
        if (input.save_addresses_to_customer && customerId) {
          await new DbCheckoutCustomers().saveAddresses(
            customerId,
            {
              billing: pricingAddress(values.billing_address ?? row.billing_address),
              shipping: pricingAddress(values.shipping_address ?? row.shipping_address),
            },
            context,
          );
        }
        return { changes: Object.fromEntries(Object.keys(values).map((key) => [key, true])) };
      })) satisfies OperationHandler<typeof draftOrderUpdate>,

    linesAdd: (async (input, context) => {
      if (input.lines.some((line) => line.price_override !== undefined)) {
        assertPermission(context, 'draft_orders:override_price', 'lines');
      }
      return mutate(input, context, 'draft_order.lines_add', async (row) => ({
        added: await insertDraftLines(context, row, input.lines),
        changes: { lines_added: input.lines.length },
      }));
    }) satisfies OperationHandler<typeof draftOrderLinesAdd>,

    lineUpdate: (async (input, context) => {
      if (input.price_override !== undefined) {
        assertPermission(context, 'draft_orders:override_price', 'price_override');
        if (input.price_override !== null && !input.reason) {
          throw orderError('PRICE_OVERRIDE_REASON_REQUIRED', 'reason');
        }
      }
      return mutate(input, context, 'draft_order.line_update', async (row) => {
        const line = await lineOf(row, input.line_id);
        const values: Partial<schema.OrderLineRow> = {};
        if (input.quantity !== undefined) values.quantity = input.quantity;
        if (input.metadata !== undefined) values.metadata = { ...line.metadata, ...input.metadata };
        if (input.price_override === null) {
          values.is_price_overridden = false;
          values.price_override_reason = null;
          values.price_frozen_at = null;
        } else if (input.price_override !== undefined) {
          values.is_price_overridden = true;
          values.price_override_reason = input.reason ?? null;
          values.base_unit_price_amount = input.price_override;
        }
        if (Object.keys(values).length > 0) {
          await db.update(schema.orderLine).set(values).where(eq(schema.orderLine.id, line.id));
        }
        return {
          changes: {
            line_id: orlId(line.id),
            ...Object.fromEntries(Object.keys(values).map((key) => [key, true])),
          },
        };
      });
    }) satisfies OperationHandler<typeof draftOrderLineUpdate>,

    lineRemove: (async (input, context) =>
      mutate(input, context, 'draft_order.line_remove', async (row) => {
        const line = await lineOf(row, input.line_id);
        await db
          .delete(schema.orderDiscount)
          .where(eq(schema.orderDiscount.order_line_id, line.id));
        await db.delete(schema.orderLine).where(eq(schema.orderLine.id, line.id));
        return { changes: { line_removed: orlId(line.id) } };
      })) satisfies OperationHandler<typeof draftOrderLineRemove>,

    applyVoucher: (async (input, context) => {
      const code = input.code.trim();
      const draft = await mutate(input, context, 'draft_order.apply_voucher', async (row) => {
        const state = draftStateOf(row);
        if (state.voucher_codes.some((entry) => entry.code.toLowerCase() === code.toLowerCase())) {
          return undefined;
        }
        if (state.voucher_codes.length >= 5) throw invalid('code', 'too_many_codes');
        await setState(row, {
          voucher_codes: [...state.voucher_codes, { code, status: 'inactive', error_code: null }],
        });
        return { changes: { voucher_code: code } };
      });
      // A code F13 cannot use at all is refused (the transaction rolls back); `inactive` stays.
      const found = draft.draft.voucher_codes.find(
        (entry) => entry.code.toLowerCase() === code.toLowerCase(),
      );
      if (found?.status === 'invalid') {
        throw orderError('VOUCHER_NOT_APPLICABLE', 'code', { reason_codes: [found.error_code] });
      }
      return draft;
    }) satisfies OperationHandler<typeof draftOrderApplyVoucher>,

    removeVoucher: (async (input, context) =>
      mutate(input, context, 'draft_order.remove_voucher', async (row) => {
        const state = draftStateOf(row);
        const code = input.code.trim().toLowerCase();
        const rest = state.voucher_codes.filter((entry) => entry.code.toLowerCase() !== code);
        if (rest.length === state.voucher_codes.length) {
          throw new ApiError({ code: 'NOT_FOUND', field: 'code' });
        }
        await setState(row, { voucher_codes: rest });
        return { changes: { voucher_code_removed: input.code } };
      })) satisfies OperationHandler<typeof draftOrderRemoveVoucher>,

    setManualDiscount: (async (input, context) => {
      if (input.value_type === 'percentage' && Number(input.value) > 100) {
        throw invalid('value', 'percentage_over_100');
      }
      return mutate(input, context, 'draft_order.set_manual_discount', async (row) => {
        if (input.scope === 'order') {
          if (
            input.value_type === 'fixed' &&
            Number(input.value) >
              Number(row.subtotal_gross_amount) + Number(row.order_discount_amount)
          ) {
            throw invalid('value', 'fixed_over_subtotal');
          }
          await setState(row, {
            manual_order_discount: {
              value_type: input.value_type,
              value: input.value,
              reason: input.reason,
            },
          });
          return { changes: { manual_discount: 'order' } };
        }
        if (!input.line_id) throw invalid('line_id', 'required');
        const line = await lineOf(row, input.line_id);
        if (
          input.value_type === 'fixed' &&
          Number(input.value) > Number(line.undiscounted_total_price_gross_amount)
        ) {
          throw invalid('value', 'fixed_over_line_total');
        }
        await db
          .update(schema.orderLine)
          .set({
            unit_discount_type: input.value_type,
            unit_discount_value: input.value,
            unit_discount_reason: input.reason,
          })
          .where(eq(schema.orderLine.id, line.id));
        return { changes: { manual_discount: orlId(line.id) } };
      });
    }) satisfies OperationHandler<typeof draftOrderSetManualDiscount>,

    removeManualDiscount: (async (input, context) =>
      mutate(input, context, 'draft_order.remove_manual_discount', async (row) => {
        if (input.scope === 'order') {
          await setState(row, { manual_order_discount: null });
          return { changes: { manual_discount_removed: 'order' } };
        }
        if (!input.line_id) throw invalid('line_id', 'required');
        const line = await lineOf(row, input.line_id);
        await db
          .update(schema.orderLine)
          .set({ unit_discount_type: null, unit_discount_value: null, unit_discount_reason: null })
          .where(eq(schema.orderLine.id, line.id));
        return { changes: { manual_discount_removed: orlId(line.id) } };
      })) satisfies OperationHandler<typeof draftOrderRemoveManualDiscount>,

    deliveryOptions: (async (input, context) => {
      const row = await findDraft(deps, context, input.id);
      if (!row.shipping_address?.country) return { options: [] };
      const { result, document } = await priceDraft(deps, context, row, { persist: false });
      return { options: await deps.draftPricing.deliveryOptions(document, result) };
    }) satisfies OperationHandler<typeof draftOrderDeliveryOptions>,

    setDelivery: (async (input, context) => {
      if (input.price_override !== undefined) {
        assertPermission(context, 'draft_orders:override_price', 'price_override');
        if (!input.reason) throw orderError('PRICE_OVERRIDE_REASON_REQUIRED', 'reason');
      }
      const noShipping = input.no_shipping === true;
      if (noShipping) {
        assertPermission(context, 'draft_orders:override_price', 'no_shipping');
        if (input.option_id !== null) throw invalid('option_id', 'no_shipping');
      }
      const draft = await mutate(input, context, 'draft_order.set_delivery', async (row) => {
        await setState(row, {
          delivery:
            input.option_id === null ? null : deliveryOf({ ...input, option_id: input.option_id }),
          no_shipping: noShipping,
        });
        return { changes: { delivery: noShipping ? 'no_shipping' : input.option_id } };
      });
      const problem = draft.draft.warnings.find(
        (entry) => entry.code === 'DELIVERY_METHOD_INVALID',
      );
      if (input.option_id !== null && problem) {
        const reason = problem.details?.['reason'];
        if (reason === 'PHONE_REQUIRED') throw shippingError(reason, 'customer_phone');
        if (reason === 'PICKUP_POINT_REQUIRED' || reason === 'PICKUP_POINT_INCOMPATIBLE') {
          throw shippingError(reason, 'pickup_point_id');
        }
        throw shippingError('OPTION_NO_LONGER_AVAILABLE', 'option_id');
      }
      return draft;
    }) satisfies OperationHandler<typeof draftOrderSetDelivery>,

    refreshPrices: (async (input, context) =>
      mutate(
        input,
        context,
        'draft_order.refresh_prices',
        () => Promise.resolve({ changes: { prices: 'refreshed' } }),
        { refresh: true },
      )) satisfies OperationHandler<typeof draftOrderRefreshPrices>,

    calculate: (async (input, context) => {
      const row = await findDraft(deps, context, input.id);
      const priced = await priceDraft(deps, context, row, { persist: false });
      return presentDraft(priced.row, context);
    }) satisfies OperationHandler<typeof draftOrderCalculate>,

    complete: ((input, context) => completeDraft(input, context)) satisfies OperationHandler<
      typeof draftOrderComplete
    >,

    /** F18.17 `order.create`: a draft priced and completed in one call (`origin = api`). */
    orderCreate: (async (input, context) => {
      const { allow_oversell, notify_customer, ...draft } = input;
      const created = await createDraft({ ...draft }, context, { kind: 'api' });
      return completeDraft({ id: ordId(created.id), allow_oversell, notify_customer }, context);
    }) satisfies OperationHandler<typeof orderCreate>,

    /** F18.17 `order.reissue`: a draft that sends fulfilled units again (§5.1 `reissue`). */
    orderReissue: (async (input, context) => {
      const environment = environmentOf(context);
      const order = await findOrder(deps, context, environment.id, input.id);
      const orderLines = await draftLines(order.id);
      const free = input.charge === 'free';
      const reason = `reissue:${input.reason}`;
      const lines = input.lines.map((entry, index) => {
        const at = `lines[${String(index)}]`;
        const lineId = uuidOf('orl', entry.order_line_id);
        const line = orderLines.find((candidate) => candidate.id === lineId);
        if (!line) throw new ApiError({ code: 'NOT_FOUND', field: `${at}.order_line_id` });
        if (!line.variant_id) throw invalid(`${at}.order_line_id`, 'variant_deleted');
        if (entry.quantity > line.quantity_fulfilled) {
          throw invalid(`${at}.quantity`, 'quantity_exceeded');
        }
        return {
          variant_id: varId(line.variant_id),
          quantity: entry.quantity,
          price_override: free ? '0' : line.unit_price_gross_amount,
          price_override_reason: reason,
        };
      });
      const delivery = orderDelivery(order);
      const row = await createDraft(
        {
          channel_id: chnId(order.channel_id),
          ...(order.customer_id ? { customer_id: cusId(order.customer_id) } : {}),
          ...(order.customer_email ? { customer_email: order.customer_email } : {}),
          ...(order.customer_phone ? { customer_phone: order.customer_phone } : {}),
          ...(order.billing_address ? { billing_address: order.billing_address } : {}),
          ...(order.shipping_address ? { shipping_address: order.shipping_address } : {}),
          customer_locale: order.customer_locale,
          lines,
          voucher_codes: [],
          manual_discounts: [],
          ...(delivery
            ? {
                delivery: {
                  option_id: delivery.optionId,
                  ...(delivery.pickupPointId ? { pickup_point_id: delivery.pickupPointId } : {}),
                  ...(free ? { price_override: '0', reason } : {}),
                },
              }
            : {}),
        },
        context,
        { kind: 'reissue', reissueReason: input.reason, originalOrderId: order.id, trusted: true },
      );
      return presentDraft(row, context);
    }) satisfies OperationHandler<typeof orderReissue>,

    delete: (async (input, context) => {
      const row = await findDraft(deps, context, input.id, { lock: true });
      await deleteDraft(deps, context, row);
      return { id: ordId(row.id), deleted: true as const };
    }) satisfies OperationHandler<typeof draftOrderDelete>,

    bulkDelete: (async (input, context) => {
      const deleted: string[] = [];
      const failed: { id: string; code: string }[] = [];
      for (const ref of input.ids) {
        try {
          const row = await findDraft(deps, context, ref, { lock: true });
          await deleteDraft(deps, context, row);
          deleted.push(ordId(row.id));
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          failed.push({ id: ref, code: error.items[0]?.code ?? 'INTERNAL' });
        }
      }
      return { deleted, failed };
    }) satisfies OperationHandler<typeof draftOrderBulkDelete>,
  };
}

/** BR-F18-08 (b): a draft is deleted for good; the audit entry and the event come first. */
export async function deleteDraft(
  deps: Pick<OrderDependencies, 'audit'>,
  context: Context,
  row: OrderRow,
): Promise<void> {
  // The number of an issued invoice may not disappear (BR-F18-71); proformas go with the draft.
  const [invoice] = await db
    .select({ id: schema.orderInvoice.id })
    .from(schema.orderInvoice)
    .where(
      and(
        eq(schema.orderInvoice.order_id, row.id),
        eq(schema.orderInvoice.kind, 'invoice'),
        sql`${schema.orderInvoice.number} is not null`,
      ),
    )
    .limit(1);
  if (invoice) throw new ApiError({ code: 'CONFLICT', details: { reason: 'has_invoice' } });
  await writeAudit(deps.audit, context, {
    operation: 'draft_order.delete',
    action: 'delete',
    resource: { type: 'order', id: row.id },
    before: row,
    context: { reason: 'deleted' },
  });
  await emitOrder(
    context,
    'draft_order.deleted',
    row.id,
    { id: ordId(row.id), draft_number: row.draft_number, reason: 'deleted' },
    { channelId: row.channel_id, isTest: row.is_test },
  );
  await db.delete(schema.salesOrder).where(eq(schema.salesOrder.id, row.id));
}
