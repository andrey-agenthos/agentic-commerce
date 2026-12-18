import { newRequestId } from '@commerce/contracts';
import { db, runCrossEnv, runInScope, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import { fulfillmentHandlers } from './fulfillments.js';
import type { OrderDependencies } from './ports.js';

// F18.7 §8.10 automatic fulfillments. The worker's `orders.auto_fulfill` tick (every 15 s,
// processed by the API) scans paid orders not on hold that still hold digital or service units to
// fulfil, so a payment, a confirmation and a released hold are all picked up without a consumer.

export const ORDERS_AUTO_FULFILL_JOB = 'orders.auto_fulfill';
const BATCH = 200;
/** Orders paid longer ago than this are left to staff. */
const WINDOW = sql`interval '7 days'`;

const candidates = (now: string) => sql`
  o.paid_at is not null and o.paid_at >= ${now}::timestamptz - ${WINDOW}
  and not o.is_on_hold and o.status in ('unfulfilled', 'partially_fulfilled')
  and exists (select 1 from order_line l where l.order_id = o.id
    and l.product_type_kind in ('digital', 'service')
    and l.quantity - l.quantity_cancelled - l.quantity_fulfilled - l.quantity_in_pending_fulfillments > 0)`;

type Tenancy = { organizationId: string; storeId: string; environmentId: string; type: string };

/** The system as the actor of an automatic fulfillment, in one environment. */
function systemContext(tenancy: Tenancy): OperationContext {
  return {
    requestId: newRequestId(),
    operation: 'order.fulfill',
    inputHash: '',
    principal: {
      actor: { type: 'system', id: null },
      organizationId: tenancy.organizationId,
      environmentId: tenancy.environmentId,
      environmentAccess: 'all',
      permissions: new Set<string>(),
    },
    scope: {
      kind: 'environment',
      organizationId: tenancy.organizationId,
      environmentId: tenancy.environmentId,
    },
    environment: {
      id: tenancy.environmentId,
      organizationId: tenancy.organizationId,
      storeId: tenancy.storeId,
      kind: tenancy.type,
      status: 'active',
    },
    apiVersion: '',
    request: { ip: null, userAgent: null },
    response: { headers: {} },
  } as unknown as OperationContext;
}

export function autoFulfillment(deps: OrderDependencies) {
  const fulfillments = fulfillmentHandlers(deps);

  /** One environment (in scope): each candidate order in its own transaction. */
  async function runEnvironment(tenancy: Tenancy, now: Date): Promise<number> {
    const found = await db.execute<{ id: string }>(sql`
      select o.id from sales_order o where ${candidates(now.toISOString())}
      order by o.paid_at limit ${BATCH}`);
    let done = 0;
    for (const { id } of found.rows) {
      try {
        done += await db.transaction(() => fulfillments.autoFulfill(systemContext(tenancy), id));
      } catch (error) {
        console.error(`orders.auto_fulfill: order ${id}`, error);
      }
    }
    return done;
  }

  /** One run of the job over every environment with candidates. */
  async function tick(now: Date = deps.now()): Promise<number> {
    const at = now.toISOString();
    const environments = await runCrossEnv('order_auto_fulfill_scan', async () => {
      const found = await db.execute<{
        environment_id: string;
        organization_id: string;
        store_id: string;
        type: string;
      }>(sql`
        select e.id as environment_id, e.organization_id, e.store_id, e.type from environment e
        where exists (select 1 from sales_order o where o.environment_id = e.id and ${candidates(at)})
        limit 500`);
      return found.rows;
    });
    let total = 0;
    for (const environment of environments) {
      const tenancy = {
        organizationId: environment.organization_id,
        storeId: environment.store_id,
        environmentId: environment.environment_id,
        type: environment.type,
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

  return { tick, runEnvironment };
}
