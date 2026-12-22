// F19 §8.17 last-click attribution (slice F19.20 part 1). The worker stores order events as
// `attribution_signal`; this job reads the order as it is now through F18 `order.get` and counts
// it for at most one email: the last one clicked in the window before the order (BR-F19-110,
// opens only when the merchant turns a window on). A later cancellation or refund corrects the
// row from the order's current state, so a repeated or late event changes nothing twice.
import { decodePublicId, encodePublicId, orderGet, type Order } from '@commerce/contracts';
import { db, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { customerAddress, hashOf } from '../automations/consent.js';
import type { AutomationDependencies } from '../automations/ports.js';
import { bumpStats, recordEvent, systemOperationContext } from '../automations/sending.js';
import { ensureSettings } from '../automations/store.js';
import type { OperationHandlers } from '../gateway/handlers.js';
import { invoke } from '../gateway/invoke.js';
import type { EnvironmentKind } from '../gateway/ports.js';

export const ATTRIBUTION_TICK_JOB = 'automations.attribution_tick';

const HOUR_MS = 60 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const PER_TICK = 200;

type Signal = { event_id: string; event_type: string; order_id: string; attempts: number };

const orderRef = (id: string) => encodePublicId('ord', id);

/** What the merchant was not paid for: successful refunds of value the total still includes. */
export function refundedOf(order: Order): number {
  return order.refunds
    .filter((refund) => refund.status === 'succeeded' && !refund.is_settlement)
    .reduce((sum, refund) => sum + Number(refund.amount), 0);
}

const reversed = (order: Order) => order.status === 'cancelled' || order.status === 'expired';

type Touch = {
  message_id: string;
  touch: 'click' | 'open';
  at: Date;
};

async function findTouch(
  deps: AutomationDependencies,
  input: {
    environmentId: string;
    customerId: string | null;
    email: string | null;
    orderAt: Date;
    hours: number;
    touch: 'click' | 'open';
    transactional: boolean;
  },
): Promise<Touch | null> {
  if (input.hours <= 0) return null;
  const address = input.email
    ? customerAddress({ email: input.email } as Parameters<typeof customerAddress>[0], 'email')
    : null;
  const hash = address ? hashOf(deps, input.environmentId, address) : null;
  if (!input.customerId && !hash) return null;
  const since = new Date(input.orderAt.getTime() - input.hours * HOUR_MS);
  const found = await db.execute<{ message_id: string; at: string | Date }>(sql`
    select m.id::text as message_id, e.occurred_at as at
      from message m
      join message_event e on e.message_id = m.id
     where (${input.customerId ? sql`m.customer_id = ${input.customerId}::uuid` : sql`false`}
            or ${hash ? sql`m.to_address_hash = ${hash}` : sql`false`})
       and m.audience = 'customer' and m.is_test = false
       and m.sent_at is not null and m.sent_at < ${input.orderAt}
       and (
         (m.message_class = 'marketing' and m.source_type in ('journey', 'broadcast'))
         ${input.transactional ? sql`or m.source_type in ('journey', 'broadcast', 'notification')` : sql``}
       )
       and e.event_type = ${input.touch === 'click' ? 'clicked' : 'opened'}
       and ${
         input.touch === 'click'
           ? sql`coalesce(e.is_bot_click, false) = false`
           : sql`coalesce(e.is_machine_open, false) = false`
       }
       and e.occurred_at >= ${since} and e.occurred_at <= ${input.orderAt}
     order by e.occurred_at desc, m.sent_at desc
     limit 1`);
  const row = found.rows[0];
  return row ? { message_id: row.message_id, touch: input.touch, at: new Date(row.at) } : null;
}

/** Creates or corrects the attribution of one order. */
export async function attributeOrder(
  deps: AutomationDependencies,
  environmentId: string,
  order: Order,
  eventType: string,
): Promise<void> {
  const orderId = decodePublicId('ord', order.id);
  if (!orderId) return;
  const now = deps.now();
  const [existing] = await db
    .select()
    .from(schema.conversionAttribution)
    .where(
      sql`${schema.conversionAttribution.order_id} = ${orderId}::uuid
          and ${schema.conversionAttribution.model} = 'last_touch'`,
    )
    .limit(1)
    .for('update');
  if (existing) {
    await db
      .update(schema.conversionAttribution)
      .set({
        status: reversed(order) ? 'reversed' : 'active',
        revenue_amount: order.totals.total.gross,
        refunded_amount: String(refundedOf(order)),
        updated_at: now,
      })
      .where(sql`${schema.conversionAttribution.id} = ${existing.id}::uuid`);
    return;
  }
  // Only the order events that the settings name create one.
  if (eventType !== 'order.created' && eventType !== 'order.paid') return;
  const settings = await ensureSettings(environmentId);
  if (settings.attribution_event === 'order_paid' && order.paid_at === null) return;
  if (order.is_test || order.status === 'draft' || reversed(order)) return;
  const orderAt = new Date(order.placed_at ?? order.created_at);
  const customerId = order.customer?.id ? (decodePublicId('cus', order.customer.id) ?? null) : null;
  const base = {
    environmentId,
    customerId,
    email: order.customer_email,
    orderAt,
    transactional: settings.attribution_include_transactional,
  };
  const found =
    (await findTouch(deps, {
      ...base,
      touch: 'click',
      hours: settings.attribution_click_window_hours,
    })) ??
    (await findTouch(deps, {
      ...base,
      touch: 'open',
      hours: settings.attribution_open_window_hours,
    }));
  if (!found) return;
  const [message] = await db
    .select()
    .from(schema.message)
    .where(sql`${schema.message.id} = ${found.message_id}::uuid`)
    .limit(1);
  if (!message) return;
  const inserted = await db
    .insert(schema.conversionAttribution)
    .values({
      environment_id: environmentId,
      order_id: orderId,
      customer_id: customerId,
      model: 'last_touch',
      touch_type: found.touch,
      message_id: message.id,
      source_type: message.source_type as 'journey' | 'broadcast' | 'notification',
      journey_id: message.journey_id,
      journey_version_id: message.journey_version_id,
      enrollment_id: message.enrollment_id,
      node_id: message.node_id,
      broadcast_id: message.broadcast_id,
      template_id: message.template_id,
      channel: message.channel,
      touch_at: found.at,
      order_created_at: orderAt,
      window_hours:
        found.touch === 'click'
          ? settings.attribution_click_window_hours
          : settings.attribution_open_window_hours,
      revenue_amount: order.totals.total.gross,
      currency: order.currency,
      refunded_amount: String(refundedOf(order)),
    })
    .onConflictDoNothing()
    .returning({ id: schema.conversionAttribution.id });
  if (inserted.length === 0 || message.converted_at !== null) return;
  const [converted] = await db
    .update(schema.message)
    .set({ converted_at: orderAt, updated_at: now })
    .where(sql`${schema.message.id} = ${message.id}::uuid`)
    .returning();
  if (!converted) return;
  await recordEvent(converted, 'converted', now);
  await bumpStats(converted, now, { converted: 1 });
}

async function processSignal(
  handlers: OperationHandlers,
  deps: AutomationDependencies,
  environment: { id: string; organization_id: string; type: string; store_id: string },
  signal: Signal,
): Promise<void> {
  const base = systemOperationContext({
    id: environment.id,
    organizationId: environment.organization_id,
    kind: environment.type as EnvironmentKind,
  });
  const context = {
    ...base,
    environment: base.environment && { ...base.environment, storeId: environment.store_id },
    principal: { ...base.principal, permissions: new Set(['orders:read']) },
  };
  let order: Order;
  try {
    order = await invoke(handlers, orderGet, { id: orderRef(signal.order_id) }, context);
  } catch (error) {
    if ((error as { code?: unknown }).code === 'NOT_FOUND') return;
    throw error;
  }
  await attributeOrder(deps, environment.id, order, signal.event_type);
}

export async function attributionTick(
  handlers: OperationHandlers,
  deps: AutomationDependencies,
): Promise<number> {
  const environments = await runCrossEnv('attribution_signals', async () => {
    const found = await db.execute<{
      id: string;
      organization_id: string;
      type: string;
      store_id: string;
    }>(sql`
      select distinct e.id, e.organization_id, e.type, e.store_id from attribution_signal s
        join environment e on e.id = s.environment_id
       where s.status = 'pending' limit 500`);
    return found.rows;
  });
  let handled = 0;
  for (const environment of environments) {
    const scope = {
      kind: 'environment' as const,
      organizationId: environment.organization_id,
      environmentId: environment.id,
    };
    const pending = await runInScope(scope, () =>
      db.execute<{ event_id: string }>(sql`
        select event_id::text as event_id from attribution_signal
         where status = 'pending' order by occurred_at, created_at limit ${PER_TICK}`),
    );
    for (const { event_id: eventId } of pending.rows) {
      try {
        await runInScope(scope, async () => {
          const [signal] = (
            await db.execute<Signal>(sql`
              select event_id::text as event_id, event_type, order_id::text as order_id, attempts
                from attribution_signal
               where event_id = ${eventId}::uuid and status = 'pending'
               for update skip locked`)
          ).rows;
          if (!signal) return;
          await processSignal(handlers, deps, environment, signal);
          await db.execute(
            sql`update attribution_signal set status = 'done' where event_id = ${eventId}::uuid`,
          );
          handled += 1;
        });
      } catch (error) {
        await runInScope(scope, () =>
          db.execute(sql`
            update attribution_signal
               set attempts = attempts + 1,
                   status = case when attempts + 1 >= ${MAX_ATTEMPTS} then 'failed' else 'pending' end,
                   last_error = ${String(error).slice(0, 500)}
             where event_id = ${eventId}::uuid`),
        );
      }
    }
  }
  return handled;
}
