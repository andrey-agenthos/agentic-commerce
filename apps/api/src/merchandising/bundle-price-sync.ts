import { ApiError, encodePublicId } from '@commerce/contracts';
import { db, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import { systemOperationContext, type Tenancy } from '../gateway/system-context.js';
import type { MerchandisingProducts } from './ports.js';

// F11 §8.10.2 `bundle_price_sync` (F11.14): the worker queues the managed bundles of a component
// whose base price changed as a `relation_rule_run`; this job writes their prices again.

export const BUNDLE_PRICES_JOB = 'merchandising.bundle_prices';

/** A run still `running` after this died with its process; the sync is repeatable, so it reruns. */
const STALE = sql`interval '10 minutes'`;

/** Writes the managed prices of one bundle; returns how many channel prices changed. */
export type SyncBundlePrices = (productId: string, context: OperationContext) => Promise<number>;

type Claimed = { id: string; scope: { variant_ids?: string[]; product_ids?: string[] } };

async function claim(): Promise<Claimed | undefined> {
  const { rows } = await db.execute<Claimed>(sql`
    update relation_rule_run set status = 'running', started_at = now(), progress = 0
     where id = (select id from relation_rule_run
                  where job_type = 'bundle_price_sync'
                    and (status = 'queued' or (status = 'running' and started_at < now() - ${STALE}))
                  order by created_at limit 1 for no key update skip locked)
    returning id, scope`);
  return rows[0];
}

/** One run per environment that has one queued; returns the runs finished. */
export async function bundlePricesTick(
  products: Pick<MerchandisingProducts, 'variantOwners'>,
  sync: SyncBundlePrices,
  onError: (error: unknown) => void = () => undefined,
): Promise<number> {
  const environments = await runCrossEnv('merchandising_bundle_price_scan', async () => {
    const found = await db.execute<{
      environment_id: string;
      organization_id: string;
      store_id: string;
      type: string;
    }>(sql`
      select e.id as environment_id, e.organization_id, e.store_id, e.type from environment e
       where exists (select 1 from relation_rule_run r
                      where r.environment_id = e.id and r.job_type = 'bundle_price_sync'
                        and r.status in ('queued', 'running'))`);
    return found.rows;
  });
  let ran = 0;
  for (const environment of environments) {
    const tenancy: Tenancy = {
      organizationId: environment.organization_id,
      storeId: environment.store_id,
      environmentId: environment.environment_id,
      type: environment.type,
    };
    const scope = {
      kind: 'environment',
      organizationId: tenancy.organizationId,
      environmentId: tenancy.environmentId,
    } as const;
    const run = await runInScope(scope, claim);
    if (!run) continue;
    const stats = { bundles: 0, prices_updated: 0 };
    let failed = false;
    const owners = await runInScope(scope, () =>
      products.variantOwners(tenancy.environmentId, run.scope.variant_ids ?? []),
    );
    for (const productId of new Set([...(run.scope.product_ids ?? []), ...owners.values()])) {
      try {
        stats.prices_updated += await runInScope(scope, () =>
          sync(
            encodePublicId('prd', productId),
            systemOperationContext(tenancy, 'variant.update_channel_listings'),
          ),
        );
        stats.bundles += 1;
      } catch (error) {
        // The bundle was deleted meanwhile.
        if (error instanceof ApiError && error.status === 404) continue;
        failed = true;
        onError(error);
      }
    }
    await runInScope(scope, () =>
      db
        .update(schema.relationRuleRun)
        .set({
          status: failed ? 'failed' : 'completed',
          error: failed ? 'internal' : null,
          progress: '100',
          stats,
          completed_at: new Date(),
        })
        .where(sql`id = ${run.id} and status = 'running'`),
    );
    ran += 1;
  }
  return ran;
}
