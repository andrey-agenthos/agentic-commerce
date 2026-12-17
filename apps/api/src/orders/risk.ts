import {
  ApiError,
  assertExpectedVersion,
  newRequestId,
  RISK_SIGNALS,
  riskLevelOf,
  type orderPlaceHold,
  type orderReleaseHold,
  type RiskSignalCode,
} from '@commerce/contracts';
import { db, eq, runCrossEnv, runInScope, schema, sql, type ActorType } from '@commerce/db';
import { environmentOf, writeAudit, type EventContext } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { parseAmount } from '../payments/money.js';
import { autoConfirm } from './payment-status.js';
import type { OrderDependencies, RiskAppAssessment } from './ports.js';
import { eventData, loadView, presentOrder } from './present.js';
import { loadOrderSettings } from './settings.js';
import { emitOrder, findOrder, ordId, recordEvent, type OrderRow } from './support.js';

// F18 §8.15 risk assessment and holds (slice F18.15). New orders are assessed shortly after they
// are placed (the worker's `orders.risk` tick, BR-F18-18: ≤ 30 s), by the channel's risk app
// (`order.assess_risk`, fail-open) or the built-in v1 score; a level at or above
// `hold_risk_level`, or an app asking for a review, puts the order on hold (`risk_review`). A hold
// blocks confirmation, fulfillment and capture (BR-F18-19); staff place and release holds.

export const ORDERS_RISK_JOB = 'orders.risk';
const BATCH = 100;
const HOUR_MS = 60 * 60 * 1000;

type Signal = { code: string; label: string; severity: string; source: string };
type HoldReason = schema.SalesOrderRow['hold_reason'] & string;

/** A small v1 list of disposable email domains (§8.15 "email"). */
export const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com',
  'guerrillamail.com',
  '10minutemail.com',
  'tempmail.com',
  'temp-mail.org',
  'yopmail.com',
  'trashmail.com',
  'sharklasers.com',
  'getnada.com',
  'dispostable.com',
  'maildrop.cc',
  'throwawaymail.com',
]);

/** Known freight forwarder / parcel reshipping services (§8.15 "address"). */
const FORWARDERS = [
  'shipito',
  'myus',
  'stackry',
  'borderlinx',
  'planet express',
  'planetexpress',
  'reship',
  'forward2me',
  'parcl',
  'comgateway',
];

const PO_BOX =
  /\b(p\.?\s*o\.?\s*box|post\s*office\s*box|postfach|po[sš]tanski\s+pretinac|po[sš]tanski\s+fah|p\.?\s*fah)\b/i;

const signal = (code: RiskSignalCode): Signal => ({
  code,
  label: RISK_SIGNALS[code].message.source,
  severity: RISK_SIGNALS[code].severity,
  source: 'built_in',
});

/** §8.15 the built-in score of signals: the sum of their weights, at most 100. */
export function builtInScore(codes: readonly RiskSignalCode[]): number {
  return Math.min(
    100,
    codes.reduce((total, code) => total + RISK_SIGNALS[code].weight, 0),
  );
}

const LEVEL_RANK = { unknown: 0, low: 1, medium: 2, high: 3 } as const;

/** Does `level` reach the channel's `hold_risk_level` (`none` = never)? */
export function reachesHold(
  level: 'low' | 'medium' | 'high',
  threshold: 'none' | 'medium' | 'high',
): boolean {
  return threshold !== 'none' && LEVEL_RANK[level] >= LEVEL_RANK[threshold];
}

const systemContext = (): EventContext => ({
  requestId: newRequestId(),
  principal: { actor: { type: 'system', id: null } },
});

/** The built-in checks of §8.15 on the order (in the environment in scope). */
async function builtInSignals(order: OrderRow): Promise<RiskSignalCode[]> {
  const codes: RiskSignalCode[] = [];
  const placed = order.placed_at ?? order.created_at;
  const since = new Date(placed.getTime() - HOUR_MS).toISOString();
  const until = placed.toISOString();
  const email = order.customer_email?.toLowerCase() ?? null;

  if (email) {
    const found = await db.execute<{ n: number }>(sql`
      select count(*)::int as n from sales_order
      where lower(customer_email) = ${email} and status <> 'draft'
        and placed_at between ${since}::timestamptz and ${until}::timestamptz`);
    if ((found.rows[0]?.n ?? 0) > 3) codes.push('velocity_email');
    const domain = email.split('@')[1];
    if (domain && DISPOSABLE_DOMAINS.has(domain)) codes.push('disposable_email');
  }
  if (order.client_ip) {
    const found = await db.execute<{ n: number }>(sql`
      select count(*)::int as n from sales_order
      where client_ip = ${order.client_ip}::inet and status <> 'draft'
        and placed_at between ${since}::timestamptz and ${until}::timestamptz`);
    if ((found.rows[0]?.n ?? 0) > 3) codes.push('velocity_ip');
  }

  // p95 of the channel's order totals of the last 90 days (needs 20 orders to mean anything).
  const stats = await db.execute<{ n: number; p95: string | null }>(sql`
    select count(*)::int as n,
      percentile_cont(0.95) within group (order by total_gross_amount)::text as p95
    from sales_order
    where channel_id = ${order.channel_id} and id <> ${order.id}
      and status not in ('draft', 'cancelled', 'expired')
      and placed_at >= ${until}::timestamptz - interval '90 days'`);
  const row = stats.rows[0];
  const highValue =
    row !== undefined &&
    row.n >= 20 &&
    row.p95 !== null &&
    parseAmount(order.total_gross_amount) > parseAmount(Number(row.p95).toFixed(4));
  if (highValue) {
    const earlier = await db.execute<{ n: number }>(sql`
      select count(*)::int as n from sales_order
      where id <> ${order.id} and status <> 'draft' and placed_at < ${until}::timestamptz
        and (${order.customer_id === null ? sql`false` : sql`customer_id = ${order.customer_id}`}
          or ${email === null ? sql`false` : sql`lower(customer_email) = ${email}`})`);
    if ((earlier.rows[0]?.n ?? 0) === 0) codes.push('first_order_high_value');
  }

  const address = order.shipping_address;
  if (address) {
    const text = [
      address.company_name,
      address.street_address_1,
      address.street_address_2,
      address.city_area,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (FORWARDERS.some((name) => text.includes(name))) codes.push('freight_forwarder');
    if (highValue && PO_BOX.test(text)) codes.push('po_box_high_value');
  }
  return codes;
}

export function riskService(deps: OrderDependencies) {
  /** §8.15 `place_hold`: the hold columns, timeline, `order.updated` + `order.hold_placed`. */
  async function placeHold(
    context: EventContext,
    order: OrderRow,
    reason: HoldReason,
    note: string | null,
  ): Promise<OrderRow> {
    const now = deps.now();
    const actorId = context.principal.actor.id;
    const [row] = await db
      .update(schema.salesOrder)
      .set({
        is_on_hold: true,
        hold_reason: reason,
        hold_note: note,
        held_at: now,
        held_by_type: context.principal.actor.type as ActorType,
        held_by_id: actorId,
        version: sql`${schema.salesOrder.version} + 1`,
        updated_at: now,
      })
      .where(eq(schema.salesOrder.id, order.id))
      .returning();
    const held = row as OrderRow;
    await recordEvent(context, held, 'hold_placed', { data: { reason, note } });
    const view = eventData(await presentOrder(await loadView(held), new Set()));
    const options = { channelId: held.channel_id, isTest: held.is_test };
    await emitOrder(context, 'order.updated', held.id, view, {
      ...options,
      changes: { is_on_hold: [false, true], hold_reason: [order.hold_reason, reason] },
    });
    await emitOrder(context, 'order.hold_placed', held.id, view, options);
    return held;
  }

  /** §8.15 `release_hold`: clears the hold, then automatic confirmation resumes (§8.5). */
  async function releaseHold(
    context: EventContext,
    order: OrderRow,
    note: string | null,
  ): Promise<OrderRow> {
    const now = deps.now();
    const [row] = await db
      .update(schema.salesOrder)
      .set({
        is_on_hold: false,
        hold_reason: null,
        hold_note: null,
        held_at: null,
        held_by_type: null,
        held_by_id: null,
        version: sql`${schema.salesOrder.version} + 1`,
        updated_at: now,
      })
      .where(eq(schema.salesOrder.id, order.id))
      .returning();
    let released = row as OrderRow;
    await recordEvent(context, released, 'hold_released', {
      data: { note, reason: order.hold_reason },
    });
    const confirmed = await autoConfirm(deps, context, released);
    if (confirmed) released = confirmed;
    const view = eventData(await presentOrder(await loadView(released), new Set()));
    const options = { channelId: released.channel_id, isTest: released.is_test };
    await emitOrder(context, 'order.updated', released.id, view, {
      ...options,
      changes: { is_on_hold: [true, false] },
    });
    await emitOrder(context, 'order.hold_released', released.id, view, options);
    if (confirmed) await emitOrder(context, 'order.confirmed', released.id, view, options);
    return released;
  }

  /** The request of `order.assess_risk` (§9.10). */
  async function appRequest(order: OrderRow): Promise<Record<string, unknown>> {
    const view = eventData(await presentOrder(await loadView(order), new Set()));
    const email = order.customer_email?.toLowerCase() ?? null;
    const history = await db.execute<{ n: number; first: string | null }>(sql`
      select count(*)::int as n, min(placed_at)::text as first from sales_order
      where status <> 'draft'
        and (${order.customer_id === null ? sql`false` : sql`customer_id = ${order.customer_id}`}
          or ${email === null ? sql`false` : sql`lower(customer_email) = ${email}`})`);
    return {
      order: view,
      customer: {
        id: view.customer?.id ?? null,
        orders_count: history.rows[0]?.n ?? 0,
        first_order_at: history.rows[0]?.first
          ? new Date(history.rows[0].first).toISOString()
          : null,
      },
      client: { ip: order.client_ip, user_agent: order.client_user_agent },
      payment: {
        method_summary: order.payment_method_summary,
        charged: view.payment.total_charged,
        authorized: view.payment.total_authorized,
      },
    };
  }

  /**
   * §8.15 one assessment of the locked order: app (fail-open) or built-in, stored with its
   * timeline entry and `order.risk_assessed`; holds when the threshold or the app says so.
   */
  async function assess(context: EventContext, order: OrderRow): Promise<OrderRow> {
    const settings = await loadOrderSettings(order.channel_id);
    let answer: RiskAppAssessment | null = null;
    if (settings.risk_app_id) {
      answer = await deps.riskApps.assess(settings.risk_app_id, await appRequest(order));
    }
    let level: 'low' | 'medium' | 'high';
    let score: number;
    let signals: Signal[];
    let provider: string;
    if (answer) {
      level = answer.level;
      score = answer.score;
      signals = answer.signals.map((entry) => ({ ...entry, source: 'app' }));
      provider = `app:${settings.risk_app_id ?? ''}`;
    } else {
      const codes = await builtInSignals(order);
      score = builtInScore(codes);
      level = riskLevelOf(score);
      signals = codes.map(signal);
      provider = 'built_in';
    }
    const now = deps.now();
    const [row] = await db
      .update(schema.salesOrder)
      .set({
        risk_level: level,
        risk_score: score.toFixed(2),
        risk_signals: signals,
        risk_provider: provider,
        version: sql`${schema.salesOrder.version} + 1`,
        updated_at: now,
      })
      .where(eq(schema.salesOrder.id, order.id))
      .returning();
    let assessed = row as OrderRow;
    await recordEvent(context, assessed, 'risk_assessed', {
      data: { level, score: score.toFixed(2), provider, signals },
    });
    await emitOrder(
      context,
      'order.risk_assessed',
      assessed.id,
      {
        order_id: ordId(assessed.id),
        number: assessed.number,
        level,
        score: score.toFixed(2),
        provider,
        recommendation: answer?.recommendation ?? null,
        signals,
      },
      { channelId: assessed.channel_id, isTest: assessed.is_test },
    );
    const closed = ['cancelled', 'expired', 'draft'].includes(assessed.status);
    const review = answer?.recommendation === 'review' || answer?.recommendation === 'cancel';
    if (
      !assessed.is_on_hold &&
      !closed &&
      (reachesHold(level, settings.hold_risk_level) || review)
    ) {
      // Never cancelled automatically in v1 (§8.15): `cancel` becomes a hold for staff.
      assessed = await placeHold(context, assessed, 'risk_review', null);
    }
    return assessed;
  }

  /** One run in the environment in scope: orders placed in the last day and not assessed yet. */
  async function runEnvironment(
    tenancy: { organizationId: string; storeId: string; environmentId: string },
    now: Date = deps.now(),
  ): Promise<number> {
    const found = await db.execute<{ id: string }>(sql`
      select id from sales_order
      where risk_provider is null and status <> 'draft' and origin <> 'import'
        and placed_at >= ${now.toISOString()}::timestamptz - interval '1 day'
      order by placed_at limit ${BATCH}`);
    let done = 0;
    for (const { id } of found.rows) {
      const context = systemContext();
      try {
        await db.transaction(async () => {
          const [order] = await db
            .select()
            .from(schema.salesOrder)
            .where(eq(schema.salesOrder.id, id))
            .for('update', { skipLocked: true });
          if (!order || order.risk_provider !== null) return;
          const assessed = await assess(context, order);
          if (assessed.is_on_hold && !order.is_on_hold) {
            await deps.audit.write({
              operation: 'order.place_hold',
              action: 'update',
              organizationId: tenancy.organizationId,
              storeId: tenancy.storeId,
              environmentId: tenancy.environmentId,
              resource: {
                type: 'order',
                id: order.id,
                display: order.number ?? order.id,
                channelId: order.channel_id,
              },
              actor: { type: 'system', id: null },
              before: { is_on_hold: false },
              after: { is_on_hold: true, hold_reason: 'risk_review' },
              context: { reason: 'risk_review', risk_level: assessed.risk_level },
              requestId: context.requestId,
            });
          }
          done += 1;
        });
      } catch (error) {
        console.error(`orders.risk: order ${id}`, error);
      }
    }
    return done;
  }

  /** One run of the job: every environment with orders to assess. */
  async function tick(now: Date = deps.now()): Promise<number> {
    const at = now.toISOString();
    const environments = await runCrossEnv('order_risk_scan', async () => {
      const found = await db.execute<{
        environment_id: string;
        organization_id: string;
        store_id: string;
      }>(sql`
        select e.id as environment_id, e.organization_id, e.store_id from environment e
        where exists (select 1 from sales_order o where o.environment_id = e.id
          and o.risk_provider is null and o.status <> 'draft' and o.origin <> 'import'
          and o.placed_at >= ${at}::timestamptz - interval '1 day')
        limit 500`);
      return found.rows;
    });
    let total = 0;
    for (const environment of environments) {
      const tenancy = {
        organizationId: environment.organization_id,
        storeId: environment.store_id,
        environmentId: environment.environment_id,
      };
      total += await runInScope(
        {
          kind: 'environment',
          organizationId: tenancy.organizationId,
          environmentId: tenancy.environmentId,
        },
        () => runEnvironment(tenancy, now),
      );
    }
    return total;
  }

  const stateTransition = (order: OrderRow, to: string) =>
    new ApiError({ code: 'STATE_TRANSITION', field: 'id', details: { from: order.status, to } });

  const handlers = {
    placeHold: (async (input, context) => {
      const environment = environmentOf(context);
      const order = await findOrder(deps, context, environment.id, input.id, { lock: true });
      assertExpectedVersion(order.version, input.expected_version);
      if (order.is_on_hold) throw stateTransition(order, 'on_hold');
      if (['cancelled', 'expired', 'returned'].includes(order.status)) {
        throw stateTransition(order, 'on_hold');
      }
      const held = await placeHold(context, order, input.reason, input.note ?? null);
      await writeAudit(deps.audit, context, {
        operation: 'order.place_hold',
        action: 'update',
        resource: { type: 'order', id: order.id, display: order.number ?? order.id },
        before: { is_on_hold: false },
        after: { is_on_hold: true, hold_reason: input.reason },
      });
      return presentOrder(await loadView(held), context.principal.permissions);
    }) satisfies OperationHandler<typeof orderPlaceHold>,

    releaseHold: (async (input, context) => {
      const environment = environmentOf(context);
      const order = await findOrder(deps, context, environment.id, input.id, { lock: true });
      assertExpectedVersion(order.version, input.expected_version);
      if (!order.is_on_hold) throw stateTransition(order, 'released');
      const released = await releaseHold(context, order, input.note ?? null);
      await writeAudit(deps.audit, context, {
        operation: 'order.release_hold',
        action: 'update',
        resource: { type: 'order', id: order.id, display: order.number ?? order.id },
        before: { is_on_hold: true, hold_reason: order.hold_reason },
        after: { is_on_hold: false },
      });
      return presentOrder(await loadView(released), context.principal.permissions);
    }) satisfies OperationHandler<typeof orderReleaseHold>,
  };

  return { assess, placeHold, releaseHold, runEnvironment, tick, handlers };
}
