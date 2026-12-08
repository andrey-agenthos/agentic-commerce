import {
  defineBlock,
  defineLayouts,
  defineSection,
  defineTemplate,
} from '@commerce/sdk-storefront';

// The reference storefront's layout definitions (F27 §8.1, 03 C-24 h). `layouts check` validates
// them in CI and `layouts push` sends them before a build goes live (BR-F27-43). Every page
// template renders its zones through <LayoutZone>; the zone defaults render when no layout exists.

export const promo = defineBlock({
  label: { en: 'Promo tile' },
  fields: {
    headline: { type: 'text', max: 60, required: true, translatable: true },
    image: { type: 'asset', kinds: ['image'], translatable: true },
    cta: { type: 'link', allow: ['entity', 'path'], label: 'required', label_max: 24 },
  },
});

export const productCard = defineBlock({
  label: { en: 'Product' },
  fields: { product: { type: 'product', required: true } },
  on_unavailable: 'hide_block',
});

export const categoryTile = defineBlock({
  label: { en: 'Category' },
  fields: {
    category: { type: 'category', required: true },
    image: { type: 'asset', kinds: ['image'] },
  },
});

export const hero = defineSection({
  label: { en: 'Hero' },
  fields: {
    heading: { type: 'text', max: 60, translatable: true, default: 'New season' },
  },
  variants: ['light', 'dark'],
  default_layout: '1+2',
  hide_when_empty: true,
  layouts: {
    '1+2': {
      label: { en: '1 large + 2 small' },
      areas: { desktop: ['a b', 'a c'], mobile: ['a', 'b', 'c'] },
      slots: {
        a: { accepts: ['promo'], required: true },
        b: { accepts: ['product_card', 'category_tile'] },
        c: { accepts: ['product_card', 'category_tile'] },
      },
    },
    '3x2': {
      label: { en: '3 × 2 grid' },
      areas: { desktop: ['a b c', 'd e f'], mobile: ['a', 'b', 'c', 'd', 'e', 'f'] },
      slots: { '*': { accepts: ['product_card', 'category_tile', 'promo'] } },
    },
    full: {
      label: { en: 'Full width' },
      areas: { desktop: ['a'] },
      slots: { a: { accepts: ['promo'], required: true } },
    },
  },
});

export const productRow = defineSection({
  label: { en: 'Product row' },
  fields: {
    heading: { type: 'text', max: 80, translatable: true, default: 'Recommended' },
    products: {
      type: 'product_list',
      sources: ['manual', 'collection', 'category'],
      sorts: ['newest', 'best_selling'],
      min: 1,
      max: 12,
      required: true,
    },
  },
  layouts: {
    row: { label: { en: 'Row' }, areas: { desktop: ['a'] }, slots: { a: { accepts: ['promo'] } } },
  },
});

export const promoStrip = defineSection({
  label: { en: 'Promo strip' },
  fields: {
    message: {
      type: 'text',
      max: 120,
      required: true,
      translatable: true,
      default: 'Free shipping on every order',
    },
    link: { type: 'link', allow: ['entity', 'path'], label: 'optional' },
  },
  variants: ['info', 'sale'],
  layouts: {
    strip: {
      label: { en: 'Strip' },
      areas: { desktop: ['a'] },
      slots: { a: { accepts: ['promo'] } },
    },
  },
});

export const definitions = defineLayouts({
  blocks: { promo, product_card: productCard, category_tile: categoryTile },
  sections: { hero, product_row: productRow, promo_strip: promoStrip },
  templates: {
    home: defineTemplate({
      label: { en: 'Home page' },
      targets: ['home'],
      zones: [
        {
          key: 'top',
          accepts: ['hero'],
          min: 1,
          max: 1,
          default: [
            {
              type: 'hero',
              layout: 'full',
              slots: {
                a: {
                  type: 'promo',
                  fields: { headline: 'Welcome to the store' },
                },
              },
            },
          ],
        },
        {
          key: 'body',
          accepts: ['product_row', 'promo_strip'],
          max: 8,
          default: [{ type: 'promo_strip' }],
        },
      ],
    }),
    category: defineTemplate({
      label: { en: 'Category page' },
      targets: ['category'],
      zones: [
        { key: 'top', accepts: ['promo_strip', 'hero'], max: 2 },
        { key: 'below_grid', accepts: ['product_row', 'promo_strip'], max: 4 },
      ],
    }),
    product: defineTemplate({
      label: { en: 'Product page' },
      targets: ['product'],
      zones: [{ key: 'below_details', accepts: ['product_row', 'promo_strip'], max: 4 }],
    }),
    cart_drawer: defineTemplate({
      label: { en: 'Cart drawer' },
      targets: ['custom'],
      custom_keys: ['cart_drawer'],
      zones: [{ key: 'upsell', accepts: ['product_row'], max: 1 }],
    }),
  },
});
