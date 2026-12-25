import { db, runCrossEnv, runInScope, sql } from '@commerce/db';
import type { OperationHandlers } from '../gateway/handlers.js';
import { systemOperationContext, type Tenancy } from '../gateway/system-context.js';
import type { ServerMessages } from '../i18n/server-messages.js';
import { invoiceHandlers } from './invoice.handlers.js';
import type { OrderDependencies } from './ports.js';

// F18.13 §8.16 what the automatic rules leave to be done outside the order's transaction. The
// worker's `orders.invoices` tick (every 15 s, processed by the API) draws the PDF of issued
// documents without a file (BR-F18-71), hands new documents to the invoice app and asks it again
// after a failure, three times.

export const ORDERS_INVOICES_JOB = 'orders.invoices';
const BATCH = 100;

const waitedSince = (now: string, minutes: ReturnType<typeof sql>) =>
  sql`i.updated_at <= ${now}::timestamptz - make_interval(mins => ${minutes})`;

/** Documents of the internal numbering without a file; the wait doubles after a failure, up to a day. */
const withoutPdf = (now: string) => sql`(i.provider = 'internal' and i.status = 'issued'
  and i.asset_id is null and i.number is not null and i.content_snapshot is not null
  and (i.attempts = 0
       or ${waitedSince(now, sql`least(power(2, least(i.attempts, 11))::int, 1440)`)}))`;

/** Never handed over yet, or failed up to three times: after 1, 5 and 30 minutes. */
const forProvider = (now: string) => sql`(i.provider in ('app', 'integration')
  and ((i.status = 'requested' and i.attempts = 0)
       or (i.status = 'failed' and i.attempts between 1 and 3
           and ${waitedSince(now, sql`(array[1, 5, 30])[i.attempts]`)})))`;

const due = (now: string) => sql`(${withoutPdf(now)} or ${forProvider(now)})`;

export function invoiceJob(
  deps: OrderDependencies,
  handlers: OperationHandlers,
  messages?: ServerMessages,
) {
  const invoices = invoiceHandlers(deps, handlers, messages);

  /** One environment (in scope): each document in its own transaction. */
  async function runEnvironment(tenancy: Tenancy, now: Date): Promise<number> {
    const found = await db.execute<{ id: string }>(sql`
      select i.id from order_invoice i where ${due(now.toISOString())}
      order by i.created_at limit ${BATCH}`);
    let done = 0;
    for (const { id } of found.rows) {
      try {
        await db.transaction(() =>
          invoices.resume(id, systemOperationContext(tenancy, 'order_invoice.retry')),
        );
        done += 1;
      } catch (error) {
        console.error(`${ORDERS_INVOICES_JOB}: invoice ${id}`, error);
      }
    }
    return done;
  }

  /** One run of the job over every environment with a waiting document. */
  async function tick(now: Date = deps.now()): Promise<number> {
    const environments = await runCrossEnv(
      'order_invoice_job_scan',
      async () =>
        (
          await db.execute<{
            environment_id: string;
            organization_id: string;
            store_id: string;
            type: string;
          }>(sql`
            select e.id as environment_id, e.organization_id, e.store_id, e.type from environment e
            where exists (select 1 from order_invoice i where i.environment_id = e.id
                          and ${due(now.toISOString())})
            limit 500`)
        ).rows,
    );
    let total = 0;
    for (const environment of environments) {
      const tenancy: Tenancy = {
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

  return { runEnvironment, tick };
}
