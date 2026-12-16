import { ApiError, encodePublicId } from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import type { ChannelListingWriter, ChannelPriceChange } from '../price-lists/ports.js';
import { attributeIntegration } from './attribute-integration.js';
import { listingService } from './listings.js';
import type { DiscountedPriceResult, DiscountedPriceRow } from './price-ledger.js';
import { resolveProductDependencies, type ProductsModuleOptions } from './products.module.js';
import { productService } from './service.js';
import type { EventContext } from '../attributes/support.js';

/**
 * The internal price operations other modules call (F07 §8.7). They run in the caller's
 * transaction and scope: F13 calls `setDiscountedPrices` from its recompute job, inside
 * `runInScope`, with a system context.
 */
export function productPricing(options: ProductsModuleOptions = {}) {
  const deps = resolveProductDependencies(options);
  const listings = () => listingService(deps, productService(deps), attributeIntegration(deps));
  return {
    /** `variant_channel_listing.set_discounted_prices` (≤ 1 000 rows per call). */
    setDiscountedPrices(
      context: EventContext,
      rows: readonly DiscountedPriceRow[],
    ): Promise<DiscountedPriceResult[]> {
      return listings().ledger.setDiscountedPrices(context, rows);
    },
  };
}
export type ProductPricing = ReturnType<typeof productPricing>;

/**
 * F07 `variant_channel_listing.bulk_update` with `source = price_rule` for F12 channel price rules
 * (BR-F12-66, BR-F12-67): each variant in its own savepoint, so one refused write does not stop the
 * run. A missing product listing is created unpublished unless `publish`. The writes run with the
 * rule's authority: the caller's identity, plus cost and publish rights (the rule decides those).
 */
export function productListingWriter(options: ProductsModuleOptions = {}): ChannelListingWriter {
  const deps = resolveProductDependencies(options);
  const listings = () => listingService(deps, productService(deps), attributeIntegration(deps));
  return {
    async write(
      context: OperationContext,
      channelId: string,
      changes: readonly ChannelPriceChange[],
      writeOptions: { publish: boolean },
    ) {
      const service = listings();
      const elevated: OperationContext = {
        ...context,
        principal: {
          ...context.principal,
          permissions: new Set([
            ...context.principal.permissions,
            'products:write',
            'products:read_cost',
            'products:publish',
          ]),
        },
      };
      const channel = encodePublicId('chn', channelId);
      const failures = new Map<string, { code: string; message: string }>();
      for (const change of changes) {
        try {
          await db.transaction(async () => {
            const [variant] = await db
              .select()
              .from(schema.productVariant)
              .where(eq(schema.productVariant.id, change.variant_id))
              .for('update')
              .limit(1);
            if (!variant) throw new ApiError({ code: 'NOT_FOUND', field: 'variant' });
            const [product] = await db
              .select()
              .from(schema.product)
              .where(eq(schema.product.id, variant.product_id))
              .for('update')
              .limit(1);
            if (!product) throw new ApiError({ code: 'NOT_FOUND', field: 'product' });
            if (change.create) {
              const listed = await db.execute(sql`
                select 1 from product_channel_listing
                where product_id = ${product.id}::uuid and channel_id = ${channelId}::uuid`);
              if (listed.rows.length === 0) {
                await service.updateProductListings(
                  elevated,
                  product,
                  { add_or_update: [{ channel, is_published: writeOptions.publish }] },
                  { field: 'channel_listings', operation: 'channel_price_rule.run' },
                );
              }
            }
            await service.updateVariantListings(
              elevated,
              product,
              variant,
              {
                add_or_update: [
                  {
                    channel,
                    price: change.price,
                    compare_at: change.compare_at,
                    cost: change.cost,
                  },
                ],
              },
              { field: 'items', operation: 'channel_price_rule.run', source: 'price_rule' },
            );
          });
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          failures.set(change.variant_id, {
            code: error.items[0]?.code ?? 'INVALID',
            message: error.message,
          });
        }
      }
      return failures;
    },
  };
}
