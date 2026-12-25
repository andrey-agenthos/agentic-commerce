import {
  ApiError,
  assertExpectedVersion,
  newRequestId,
  orderError,
  type orderReactivate,
} from '@commerce/contracts';
import { db, eq, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { environmentOf, writeAudit, type EventContext } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { currencyDecimals, formatAmount, parseAmount } from '../payments/money.js';
import { chargeBasisOf, recomputePayment, refundTotals } from './payment-status.js';
import type { OrderDependencies } from './ports.js';
import { eventData, loadView, presentOrder } from './present.js';
import { recomputeStatus } from './status.js';
import { emitOrder, findOrder, ordId, recordEvent, type OrderRow } from './support.js';

// F18 §8.14 unpaid order lifecycle (slice F18.14): payment reminders before `payment_due_at`,
// expiry of orders nobody paid for, the overdue alert of partially paid ones, draft expiry and the
// cleanup of expired orders without payments (BR-F18-08), plus `order.reactivate` (§7.1, BR-F18-74).
// The worker schedules `orders.unpaid` every minute; the API runs it per environment. Messages to
// the customer are F19's: F18 emits `order.payment_reminder_due` / `order.expired` and F19 sends.

export const ORDERS_UNPAID_JOB = 'orders.unpaid';
const BATCH = 200;
const MINUTE_MS = 60_000;
/** The scan looks this far ahead of due dates for reminders (§5.14: offsets < the expiry ≤ 30 days). */
const MAX_OFFSET_DAYS = 31;

const units = (value: string | null | undefined) => parseAmount(value ?? '0');

/** The environment a run works in (for the audit entries of the job). */
export type UnpaidTenancy = { organizationId: string; storeId: string; environmentId: string };

export type UnpaidRun = {
  reminders: number;
  expired: number;
  overdue: number;
  draftsDeleted: number;
  ordersDeleted: number;
};

/**
 * BR-F18-73: how many reminders are due at `now` for a due date and the channel offsets (minutes
 * before the due date; the largest offset is the first reminder).
 */
export function remindersDue(dueAt: Date, offsets: readonly number[], now: Date): number {
  return offsets.filter((offset) => now.getTime() >= dueAt.getTime() - offset * MINUTE_MS).length;
}

const systemContext = (): EventContext => ({
  requestId: newRequestId(),
  principal: { actor: { type: 'system', id: null } },
});

type Candidate = { id: string };

export function unpaidOrders(deps: OrderDependencies) {
  const lockOrder = async (id: string): Promise<OrderRow | undefined> => {
    const [row] = await db
      .select()
      .from(schema.salesOrder)
      .where(eq(schema.salesOrder.id, id))
      .for('update');
    return row;
  };

  const audit = (
    tenancy: UnpaidTenancy,
    context: EventContext,
    entry: {
      operation: string;
      action: 'update' | 'delete';
      order: OrderRow;
      before?: Record<string, unknown>;
      after?: Record<string, unknown>;
      reason: string;
    },
  ) =>
    deps.audit.write({
      operation: entry.operation,
      action: entry.action,
      organizationId: tenancy.organizationId,
      storeId: tenancy.storeId,
      environmentId: tenancy.environmentId,
      resource: {
        type: 'order',
        id: entry.order.id,
        display: entry.order.number ?? entry.order.draft_number ?? entry.order.id,
        channelId: entry.order.channel_id,
      },
      actor: { type: 'system', id: null },
      before: entry.before ?? null,
      after: entry.after ?? null,
      context: { reason: entry.reason },
      requestId: context.requestId,
    });

  const emitSnapshot = async (context: EventContext, order: OrderRow, type: string) => {
    const view = eventData(await presentOrder(await loadView(order), new Set()));
    await emitOrder(context, type, order.id, view, {
      channelId: order.channel_id,
      isTest: order.is_test,
    });
  };

  /**
   * §8.14 `expire(o)`: stock and discounts are released, awaited offline payments cancelled
   * (BR-F16-32), the order becomes `expired` and its charge basis 0.
   */
  async function expire(context: EventContext, order: OrderRow, now: Date): Promise<OrderRow> {
    const lines = await db
      .select()
      .from(schema.orderLine)
      .where(eq(schema.orderLine.order_id, order.id))
      .for('update');
    for (const line of lines) await deps.stock.deallocate(context, line.id, 'all');
    await deps.discounts.release(context, order, 'order_expired');
    await deps.payments.cancelOffline(context, order.id);
    const [row] = await db
      .update(schema.salesOrder)
      .set({
        status: 'expired',
        expired_at: now,
        version: sql`${schema.salesOrder.version} + 1`,
        updated_at: now,
      })
      .where(eq(schema.salesOrder.id, order.id))
      .returning();
    const expired = row as OrderRow;
    await recordEvent(context, expired, 'expired', {
      is_customer_visible: true,
      data: { reason: 'payment_due_passed', payment_due_at: order.payment_due_at?.toISOString() },
    });
    await recordEvent(context, expired, 'status_changed', {
      is_customer_visible: true,
      data: { from: order.status, to: 'expired' },
    });
    const settled = (await recomputePayment(deps, context, order.id))?.order ?? expired;
    const view = eventData(await presentOrder(await loadView(settled), new Set()));
    const options = { channelId: settled.channel_id, isTest: settled.is_test };
    await emitOrder(context, 'order.updated', settled.id, view, {
      ...options,
      changes: { status: [order.status, 'expired'] },
    });
    await emitOrder(context, 'order.expired', settled.id, view, options);
    return settled;
  }

  /** Each order in its own savepoint: one failure does not stop the others. */
  const each = async (
    candidates: readonly Candidate[],
    fn: (order: OrderRow) => Promise<boolean>,
  ): Promise<number> => {
    let done = 0;
    for (const candidate of candidates) {
      try {
        const changed = await db.transaction(async () => {
          const order = await lockOrder(candidate.id);
          return order ? fn(order) : false;
        });
        if (changed) done += 1;
      } catch (error) {
        console.error(`orders.unpaid: order ${candidate.id}`, error);
      }
    }
    return done;
  };

  const candidates = async (query: ReturnType<typeof sql>) =>
    (await db.execute<Candidate>(query)).rows;

  /** One run of §8.14 in the environment in scope, at `now`. */
  async function runEnvironment(
    tenancy: UnpaidTenancy,
    now: Date = deps.now(),
  ): Promise<UnpaidRun> {
    const at = now.toISOString();
    const context = systemContext();

    // Expiry: nothing charged or authorized, nothing fulfilled (§8.14).
    const expired = await each(
      await candidates(sql`
        select o.id from sales_order o
        where o.payment_due_at <= ${at}::timestamptz
          and o.status in ('unconfirmed', 'unfulfilled')
          and o.charge_status = 'none' and o.authorize_status = 'none'
          and not exists (select 1 from order_fulfillment f
                          where f.order_id = o.id and f.status <> 'cancelled')
        order by o.payment_due_at limit ${BATCH}`),
      async (order) => {
        // The cached payment figures may be behind F16: refresh before deciding.
        const fresh = (await recomputePayment(deps, context, order.id))?.order ?? order;
        if (
          !['unconfirmed', 'unfulfilled'].includes(fresh.status) ||
          fresh.charge_status !== 'none' ||
          fresh.authorize_status !== 'none' ||
          fresh.payment_due_at === null ||
          fresh.payment_due_at > now
        ) {
          return false;
        }
        await expire(context, fresh, now);
        await audit(tenancy, context, {
          operation: 'order.expire',
          action: 'update',
          order: fresh,
          before: { status: fresh.status },
          after: { status: 'expired' },
          reason: 'payment_due_passed',
        });
        return true;
      },
    );

    // Overdue: the due date passed but a payment, authorization or fulfillment keeps it open.
    const overdue = await each(
      await candidates(sql`
        select o.id from sales_order o
        where o.payment_due_at <= ${at}::timestamptz and o.payment_overdue_at is null
          and o.charge_status in ('none', 'partial')
          and o.status not in ('draft', 'cancelled', 'expired')
        order by o.payment_due_at limit ${BATCH}`),
      async (order) => {
        const [row] = await db
          .update(schema.salesOrder)
          .set({ payment_overdue_at: now, updated_at: now })
          .where(eq(schema.salesOrder.id, order.id))
          .returning();
        await emitSnapshot(context, row as OrderRow, 'order.payment_overdue');
        return true;
      },
    );

    // Reminders before the due date (BR-F18-73): one message per run, however many offsets passed.
    const reminders = await each(
      await candidates(sql`
        select o.id from sales_order o
        left join channel_order_settings s on s.channel_id = o.channel_id
        where o.payment_due_at > ${at}::timestamptz
          and o.charge_status in ('none', 'partial')
          and o.status not in ('draft', 'cancelled', 'expired')
          and o.payment_reminders_sent < cardinality(coalesce(s.unpaid_reminder_offsets_minutes, '{1440,4320}'))
          and o.payment_due_at - make_interval(mins => (
                select max(x) from unnest(coalesce(s.unpaid_reminder_offsets_minutes, '{1440,4320}')) x
              )) <= ${at}::timestamptz
        order by o.payment_due_at limit ${BATCH}`),
      async (order) => {
        if (order.payment_due_at === null || order.payment_due_at <= now) return false;
        const [settings] = await db
          .select({ offsets: schema.channelOrderSettings.unpaid_reminder_offsets_minutes })
          .from(schema.channelOrderSettings)
          .where(eq(schema.channelOrderSettings.channel_id, order.channel_id));
        const due = remindersDue(order.payment_due_at, settings?.offsets ?? [1440, 4320], now);
        if (due <= order.payment_reminders_sent) return false;
        const [row] = await db
          .update(schema.salesOrder)
          .set({ payment_reminders_sent: due, updated_at: now })
          .where(eq(schema.salesOrder.id, order.id))
          .returning();
        const reminded = row as OrderRow;
        await recordEvent(context, reminded, 'payment_reminder_sent', { data: { n: due } });
        await emitOrder(
          context,
          'order.payment_reminder_due',
          reminded.id,
          {
            order_id: ordId(reminded.id),
            number: reminded.number,
            customer_email: reminded.customer_email,
            customer_locale: reminded.customer_locale,
            currency: reminded.currency,
            reminder_index: due,
            payment_due_at: order.payment_due_at.toISOString(),
            amount_due: formatAmount(
              units(reminded.amount_due),
              await currencyDecimals(reminded.currency),
            ),
            // F16 `payment.create_order_payment_link` is not built yet.
            payment_url: null,
          },
          { channelId: reminded.channel_id, isTest: reminded.is_test },
        );
        return true;
      },
    );

    // Drafts past `draft_expires_at` without an outstanding payment link (BR-F18-26).
    const draftsDeleted = await each(
      await candidates(sql`
        select o.id from sales_order o
        where o.status = 'draft' and o.draft_expires_at <= ${at}::timestamptz
          and o.payment_link_sent_at is null
          and not exists (select 1 from order_invoice i
                          where i.order_id = o.id and i.kind = 'invoice' and i.number is not null)
        order by o.draft_expires_at limit ${BATCH}`),
      async (draft) => {
        await audit(tenancy, context, {
          operation: 'draft_order.delete',
          action: 'delete',
          order: draft,
          before: { status: draft.status, draft_number: draft.draft_number },
          reason: 'expired',
        });
        await db.delete(schema.salesOrder).where(eq(schema.salesOrder.id, draft.id));
        await emitOrder(
          context,
          'draft_order.deleted',
          draft.id,
          { id: ordId(draft.id), draft_number: draft.draft_number, reason: 'expired' },
          { channelId: draft.channel_id, isTest: draft.is_test },
        );
        return true;
      },
    );

    // Expired orders without payments, after `delete_expired_orders_after_days` (BR-F18-08 a).
    const ordersDeleted = await each(
      await candidates(sql`
        select o.id from sales_order o
        join channel_order_settings s on s.channel_id = o.channel_id
        where o.status = 'expired' and s.delete_expired_orders_after_days is not null
          and o.expired_at <= ${at}::timestamptz - make_interval(days => s.delete_expired_orders_after_days)
          and o.total_charged_amount = 0 and o.total_authorized_amount = 0
          and not exists (select 1 from order_refund r where r.order_id = o.id)
        order by o.expired_at limit ${BATCH}`),
      async (order) => {
        const facts = await deps.payments.summary(order.id);
        if (facts && (facts.charged !== 0n || facts.authorized !== 0n)) return false;
        await audit(tenancy, context, {
          operation: 'order.delete',
          action: 'delete',
          order,
          before: { status: order.status, number: order.number },
          reason: 'expired_order_cleanup',
        });
        await db.delete(schema.salesOrder).where(eq(schema.salesOrder.id, order.id));
        await emitOrder(
          context,
          'order.deleted',
          order.id,
          { id: ordId(order.id), number: order.number },
          { channelId: order.channel_id, isTest: order.is_test },
        );
        return true;
      },
    );

    return { reminders, expired, overdue, draftsDeleted, ordersDeleted };
  }

  /** One run of the job: every environment with due work, each in its own scope. */
  async function tick(now: Date = deps.now()): Promise<UnpaidRun> {
    const at = now.toISOString();
    const environments = await runCrossEnv('order_unpaid_scan', async () => {
      const found = await db.execute<{
        environment_id: string;
        organization_id: string;
        store_id: string;
      }>(sql`
        select e.id as environment_id, e.organization_id, e.store_id from environment e
        where exists (
          select 1 from sales_order o where o.environment_id = e.id and (
            (o.payment_due_at is not null and o.charge_status in ('none', 'partial')
              and o.status not in ('draft', 'cancelled', 'expired')
              and o.payment_due_at <= ${at}::timestamptz + interval '${sql.raw(String(MAX_OFFSET_DAYS))} days')
            or (o.status = 'draft' and o.draft_expires_at <= ${at}::timestamptz)
            or (o.status = 'expired' and o.expired_at <= ${at}::timestamptz - interval '1 day')))
        limit 500`);
      return found.rows;
    });
    const total: UnpaidRun = {
      reminders: 0,
      expired: 0,
      overdue: 0,
      draftsDeleted: 0,
      ordersDeleted: 0,
    };
    for (const environment of environments) {
      const tenancy = {
        organizationId: environment.organization_id,
        storeId: environment.store_id,
        environmentId: environment.environment_id,
      };
      const run = await runInScope(
        {
          kind: 'environment',
          organizationId: tenancy.organizationId,
          environmentId: tenancy.environmentId,
        },
        () => runEnvironment(tenancy, now),
      );
      total.reminders += run.reminders;
      total.expired += run.expired;
      total.overdue += run.overdue;
      total.draftsDeleted += run.draftsDeleted;
      total.ordersDeleted += run.ordersDeleted;
    }
    return total;
  }

  /** §9.2 `order.reactivate` (§7.1 expired → unfulfilled, BR-F18-74). */
  const reactivate = (async (input, context) => {
    const environment = environmentOf(context);
    const order = await findOrder(deps, context, environment.id, input.id, { lock: true });
    assertExpectedVersion(order.version, input.expected_version);
    if (order.status !== 'expired') {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        field: 'id',
        details: { from: order.status, to: 'unfulfilled' },
      });
    }
    // Paid: what was charged covers the charge basis the order has once it counts again.
    const current = (await recomputePayment(deps, context, order.id))?.order ?? order;
    const refunds = await refundTotals(order.id);
    const basis = chargeBasisOf({ ...current, status: 'unfulfilled' }, refunds.refundedToOriginal);
    if (units(current.total_charged_amount) < basis) {
      throw orderError('ORDER_NOT_PAID', 'id', {
        charged: current.total_charged_amount,
        required: formatAmount(basis, 4),
      });
    }

    // Stock again, without overselling (INSUFFICIENT_STOCK rolls the reactivation back).
    const lines = await db
      .select()
      .from(schema.orderLine)
      .where(eq(schema.orderLine.order_id, order.id))
      .for('update');
    const open = (line: schema.OrderLineRow) =>
      line.quantity - line.quantity_cancelled - line.quantity_fulfilled;
    const stockLines = lines.filter((line) => line.variant_id !== null && open(line) > 0);
    if (stockLines.length > 0) {
      await deps.stock.allocateLines(
        context,
        {
          id: order.id,
          number: order.number ?? undefined,
          channelId: order.channel_id,
          origin: order.origin,
          pickupWarehouseId: order.collection_point_warehouse_id ?? undefined,
          lines: stockLines.map((line) => ({
            id: line.id,
            variantId: line.variant_id as string,
            quantity: open(line),
            parentLineId: line.bundle_parent_line_id ?? undefined,
          })),
        },
        new Map(stockLines.map((line) => [line.id, open(line)])),
        undefined,
        { strict: true },
      );
    }

    const now = deps.now();
    const to = current.confirmed_at === null ? 'unconfirmed' : 'unfulfilled';
    const [row] = await db
      .update(schema.salesOrder)
      .set({
        status: to,
        expired_at: null,
        payment_due_at: null,
        payment_reminders_sent: 0,
        payment_overdue_at: null,
        version: sql`${schema.salesOrder.version} + 1`,
        updated_at: now,
      })
      .where(eq(schema.salesOrder.id, order.id))
      .returning();
    await recordEvent(context, row as OrderRow, 'status_changed', {
      is_customer_visible: true,
      data: { from: 'expired', to, reason: 'reactivated' },
    });
    let reactivated = await recomputeStatus(deps, context, row as OrderRow);
    reactivated = (await recomputePayment(deps, context, order.id))?.order ?? reactivated;
    const view = eventData(await presentOrder(await loadView(reactivated), new Set()));
    const options = { channelId: reactivated.channel_id, isTest: reactivated.is_test };
    await emitOrder(context, 'order.updated', reactivated.id, view, {
      ...options,
      changes: { status: ['expired', reactivated.status] },
    });
    await emitOrder(context, 'order.reactivated', reactivated.id, view, options);
    await writeAudit(deps.audit, context, {
      operation: 'order.reactivate',
      action: 'update',
      resource: { type: 'order', id: order.id, display: order.number ?? order.id },
      before: { status: 'expired' },
      after: { status: reactivated.status },
    });
    return presentOrder(await loadView(reactivated), context.principal.permissions);
  }) satisfies OperationHandler<typeof orderReactivate>;

  return { runEnvironment, tick, expire, reactivate };
}
