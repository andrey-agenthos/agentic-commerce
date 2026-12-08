import type { ResolvedLayout } from '@commerce/contracts';
import { defineBlock, defineLayouts, defineSection, defineTemplate } from '../src/index.js';

export const promo = defineBlock({
  label: { en: 'Promo' },
  fields: {
    headline: { type: 'text', max: 60, required: true, translatable: true },
    tone: {
      type: 'select',
      options: [
        { value: 'info', label: { en: 'Info' } },
        { value: 'sale', label: { en: 'Sale' } },
      ],
    },
  },
});

export const productCard = defineBlock({
  label: { en: 'Product' },
  fields: { product: { type: 'product', required: true } },
});

export const hero = defineSection({
  label: { en: 'Hero' },
  fields: { heading: { type: 'text', max: 60, translatable: true, default: 'Welcome' } },
  default_layout: '1+2',
  layouts: {
    '1+2': {
      areas: { desktop: ['a b', 'a c'] },
      slots: {
        a: { accepts: ['promo'] },
        b: { accepts: ['product_card'] },
        c: { accepts: ['product_card'] },
      },
    },
  },
});

export const strip = defineSection({
  label: { en: 'Strip' },
  fields: { message: { type: 'text', max: 120, required: true, default: 'Free shipping' } },
  layouts: { strip: { areas: { desktop: ['a'] }, slots: { a: { accepts: ['promo'] } } } },
});

export const definitions = defineLayouts({
  blocks: { promo, product_card: productCard },
  sections: { hero, strip },
  templates: {
    home: defineTemplate({
      label: { en: 'Home' },
      targets: ['home'],
      zones: [
        {
          key: 'top',
          accepts: ['hero'],
          max: 1,
          default: [{ type: 'hero', slots: { a: { type: 'promo', fields: { headline: 'Hi' } } } }],
        },
        { key: 'body', accepts: ['strip'], max: 4 },
      ],
    }),
  },
});

export const layout: ResolvedLayout = {
  layout_id: 'lay_1',
  revision: 3,
  resolved_from: { target: { type: 'home', id: null, key: null }, channel_id: null },
  template: 'home',
  locale: 'en',
  zones: {
    top: [
      {
        id: 'heroAAAAAA',
        type: 'hero',
        layout: '1+2',
        areas: { desktop: ['a b', 'a c'] },
        variant: null,
        fields: { heading: 'Winter sale' },
        slots: {
          a: {
            id: 'promoAAAAA',
            type: 'promo',
            fields: { headline: 'Up to 40%' },
            available: true,
          },
          b: { id: 'unknownAAA', type: 'gift_card', fields: {}, available: true },
        },
      },
    ],
    body: [
      {
        id: 'legacyAAAA',
        type: 'carousel',
        layout: 'row',
        areas: null,
        variant: null,
        fields: {},
        slots: {},
      },
      {
        id: 'brokenAAAA',
        type: 'strip',
        layout: 'strip',
        areas: { desktop: ['a'] },
        variant: null,
        fields: { message: 'boom' },
        slots: {},
      },
      {
        id: 'stripAAAAA',
        type: 'strip',
        layout: 'strip',
        areas: { desktop: ['a'] },
        variant: null,
        fields: { message: 'Free returns' },
        slots: {},
      },
    ],
  },
};
