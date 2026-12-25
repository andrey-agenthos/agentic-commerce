import { encodePublicId } from '@commerce/contracts';
import { db, eq, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { systemOperationContext, type Tenancy } from '../gateway/system-context.js';
import type { OrderDependencies } from './ports.js';
import { presentReturn, returnHandlers } from './returns.js';
import { emitOrder, ordId } from './support.js';

// F18.11 §7.3 the ship-by date of approved returns: 3 days before `return_deadline_at` the customer
// is reminded once (F19 sends the message from the event), after it a return nobody sent back is
// cancelled. A return that moved (in transit, or with received units) and one the customer keeps
// (`keep_item`) have no deadline to miss.

export const ORDERS_RETURN_DEADLINES_JOB = 'orders.return_deadlines';
const BATCH = 200;
const REMIND_BEFORE = sql.raw(`interval '3 days'`);
/** `cancellation_reason` of a return the job cancelled (a code, shown translated). */
export const RETURN_DEADLINE_PASSED = 'deadline_passed';

/** Approved returns without any movement. */
const WAITING = sql`r.status = 'approved' and r.return_method <> 'keep_item'
  and not exists (select 1 from order_return_line l
                  where l.return_id = r.id and l.quantity_received > 0)`;
const pastDeadline = (at: string) => sql`r.return_deadline_at <= ${at}::timestamptz`;
/** Not when the whole time to ship is 3 days or less: the approval has just told the date. */
const nearDeadline = (at: string) => sql`r.return_deadline_at > ${at}::timestamptz
  and r.return_deadline_at - ${REMIND_BEFORE} <= ${at}::timestamptz
  and r.deadline_reminded_at is null
  and r.approved_at < r.return_deadline_at - ${REMIND_BEFORE}`;

export type ReturnDeadlineRun = { reminded: number; cancelled: number };

export function returnDeadlines(deps: OrderDependencies) {
  const returns = returnHandlers(deps);

  async function each(ids: readonly string[], fn: (id: string) => Promise<void>): Promise<number> {
    let done = 0;
    for (const id of ids) {
      try {
        await db.transaction(() => fn(id));
        done += 1;
      } catch (error) {
        console.error(`${ORDERS_RETURN_DEADLINES_JOB}: return ${id}`, error);
      }
    }
    return done;
  }

  async function runEnvironment(
    tenancy: Tenancy,
    now: Date = deps.now(),
  ): Promise<ReturnDeadlineRun> {
    const at = now.toISOString();
    // Rows another run or a staff action holds are left for the next run.
    const due = async (condition: ReturnType<typeof sql>) =>
      (
        await db.execute<{ id: string }>(sql`
          select r.id from order_return r where ${WAITING} and ${condition}
          order by r.return_deadline_at limit ${BATCH} for update of r skip locked`)
      ).rows.map((row) => row.id);

    const cancelled = await each(await due(pastDeadline(at)), async (id) => {
      await returns.cancel(
        { id: encodePublicId('ret', id), reason: RETURN_DEADLINE_PASSED },
        systemOperationContext(tenancy, 'return.cancel'),
      );
    });

    const reminded = await each(await due(nearDeadline(at)), async (id) => {
      const [row] = await db
        .update(schema.orderReturn)
        .set({ deadline_reminded_at: now })
        .where(eq(schema.orderReturn.id, id))
        .returning();
      if (!row) return;
      const [order] = await db
        .select()
        .from(schema.salesOrder)
        .where(eq(schema.salesOrder.id, row.order_id));
      if (!order) return;
      const context = systemOperationContext(tenancy, ORDERS_RETURN_DEADLINES_JOB);
      const presented = await presentReturn(row);
      await emitOrder(
        context,
        'order.return.deadline_approaching',
        row.id,
        { return: presented, order: { id: ordId(order.id), number: order.number } },
        { channelId: order.channel_id, isTest: order.is_test },
      );
    });
    return { reminded, cancelled };
  }

  /** One run of the job: every environment with a due return, each in its own scope. */
  async function tick(now: Date = deps.now()): Promise<ReturnDeadlineRun> {
    const at = now.toISOString();
    const environments = await runCrossEnv(
      'order_return_deadline_scan',
      async () =>
        (
          await db.execute<{
            environment_id: string;
            organization_id: string;
            store_id: string;
            type: string;
          }>(sql`
            select e.id as environment_id, e.organization_id, e.store_id, e.type from environment e
            where exists (select 1 from order_return r where r.environment_id = e.id
                          and ${WAITING} and (${pastDeadline(at)} or (${nearDeadline(at)})))
            limit 500`)
        ).rows,
    );
    const total: ReturnDeadlineRun = { reminded: 0, cancelled: 0 };
    for (const environment of environments) {
      const tenancy: Tenancy = {
        organizationId: environment.organization_id,
        storeId: environment.store_id,
        environmentId: environment.environment_id,
        type: environment.type,
      };
      const run = await runInScope(
        {
          kind: 'environment',
          organizationId: tenancy.organizationId,
          environmentId: tenancy.environmentId,
        },
        () => runEnvironment(tenancy, now),
      );
      total.reminded += run.reminded;
      total.cancelled += run.cancelled;
    }
    return total;
  }

  return { runEnvironment, tick };
}
