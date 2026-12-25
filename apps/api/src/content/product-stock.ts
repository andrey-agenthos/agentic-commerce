import { DatabaseMerchandisingProducts } from '../products/merchandising-links.js';
import type { StockAvailability } from '../products/ports.js';

// Which products a channel can sell now, for the sitemap option `exclude_out_of_stock` (F21
// BR-F21-51): F07 names the variants, F10 their availability.

export interface ProductStock {
  /** The products (raw ids) with at least one variant available in the channel. */
  available(
    environmentId: string,
    productIds: readonly string[],
    channelId: string,
  ): Promise<Set<string>>;
}

/** Without F10 wired every product counts as available. */
export const NO_PRODUCT_STOCK: ProductStock = {
  available: (_environmentId, productIds) => Promise.resolve(new Set(productIds)),
};

export class EngineProductStock implements ProductStock {
  constructor(
    private readonly stock: Pick<StockAvailability, 'describe'>,
    private readonly products: Pick<
      DatabaseMerchandisingProducts,
      'variantsOf'
    > = new DatabaseMerchandisingProducts(),
  ) {}

  async available(environmentId: string, productIds: readonly string[], channelId: string) {
    const variants = await this.products.variantsOf(environmentId, productIds);
    const described = await this.stock.describe?.(
      [...variants.values()].flat(),
      channelId,
      undefined,
    );
    return new Set(
      productIds.filter((id) =>
        (variants.get(id) ?? []).some((variant) => described?.get(variant)?.is_available === true),
      ),
    );
  }
}
