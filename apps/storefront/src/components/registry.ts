import { createLayoutRegistry } from '@commerce/sdk-storefront/react';
import { CategoryTile, ProductCard, Promo } from './blocks';
import { Hero, ProductRow, PromoStrip } from './sections';

/** The storefront's components by section and block type of `layouts/definitions.ts`. */
export const registry = createLayoutRegistry({
  sections: { hero: Hero, product_row: ProductRow, promo_strip: PromoStrip },
  blocks: { promo: Promo, product_card: ProductCard, category_tile: CategoryTile },
});
