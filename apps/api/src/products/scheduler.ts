import { randomUUID } from 'node:crypto';
import { db, runCrossEnv, runInScope, sql } from '@commerce/db';
import { attributeIntegration } from './attribute-integration.js';
import { listingService, systemContext } from './listings.js';
import { resolveProductDependencies, type ProductsModuleOptions } from './products.module.js';
import { productService } from './service.js';

/**
 * The visibility scheduler (F07 §8.16): flips the channel listings whose publish or unpublish
 * time has passed and emits `product.published` / `product.unpublished` (cause `schedule`). The
 * worker calls `tick()` every minute; it only touches environments that have something due.
 * Returns how many listings changed.
 */
export function productVisibilityScheduler(options: ProductsModuleOptions = {}) {
  const deps = resolveProductDependencies(options);
  return {
    async tick(limit = 5000): Promise<number> {
      const now = deps.now();
      const environments = await runCrossEnv('product_visibility_schedule', async () => {
        const result = await db.execute<{ environment_id: string; organization_id: string }>(sql`
          select distinct l.environment_id, e.organization_id
            from product_channel_listing l join environment e on e.id = l.environment_id
           where (l.is_published and not l.is_visible_cached and l.published_at <= ${now})
              or (l.is_visible_cached and l.unpublish_at is not null and l.unpublish_at <= ${now})`);
        return result.rows;
      });
      let flips = 0;
      for (const item of environments) {
        flips += await runInScope(
          {
            kind: 'environment',
            organizationId: item.organization_id,
            environmentId: item.environment_id,
          },
          async () => {
            const service = productService(deps);
            const listings = listingService(deps, service, attributeIntegration(deps));
            return listings.refreshDue(systemContext(randomUUID()), limit);
          },
        );
      }
      return flips;
    },
  };
}
