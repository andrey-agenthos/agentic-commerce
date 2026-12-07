import type { Attribute, ProductType } from '@commerce/contracts';
import { type productTypesMessages as m } from './messages';

type TemplateAttribute = {
  slug: string;
  name: keyof typeof m.templates.attributes;
  input_type: Attribute['input_type'];
  unit_system?: Attribute['unit_system'];
  unit?: string;
  level: 'product' | 'variant';
  option?: boolean;
};

export type Template = {
  key: keyof typeof m.templates.names;
  kind: ProductType['kind'];
  has_variants: boolean;
  variant_name_template?: string;
  attributes: readonly TemplateAttribute[];
};

/**
 * The "Start from a template" catalogue (F06 §12.5). A template creates the missing attributes
 * (matched by slug) and then the type; existing attributes with the same slug are reused.
 */
export const TEMPLATES: readonly Template[] = [
  {
    key: 'apparel',
    kind: 'standard',
    has_variants: true,
    variant_name_template: '{color} / {size}',
    attributes: [
      { slug: 'color', name: 'color', input_type: 'swatch', level: 'variant', option: true },
      { slug: 'size', name: 'size', input_type: 'dropdown', level: 'variant', option: true },
      { slug: 'material', name: 'material', input_type: 'multiselect', level: 'product' },
      { slug: 'care-instructions', name: 'care', input_type: 'rich_text', level: 'product' },
    ],
  },
  {
    key: 'footwear',
    kind: 'standard',
    has_variants: true,
    variant_name_template: '{color} / {shoe-size}',
    attributes: [
      { slug: 'color', name: 'color', input_type: 'swatch', level: 'variant', option: true },
      {
        slug: 'shoe-size',
        name: 'shoe_size',
        input_type: 'dropdown',
        level: 'variant',
        option: true,
      },
      { slug: 'width-fit', name: 'width_fit', input_type: 'dropdown', level: 'variant' },
      { slug: 'upper-material', name: 'upper_material', input_type: 'dropdown', level: 'product' },
    ],
  },
  {
    key: 'electronics',
    kind: 'standard',
    has_variants: true,
    variant_name_template: '{storage}',
    attributes: [
      { slug: 'storage', name: 'storage', input_type: 'dropdown', level: 'variant', option: true },
      {
        slug: 'screen-size',
        name: 'screen_size',
        input_type: 'numeric',
        unit_system: 'length',
        unit: 'in',
        level: 'product',
      },
      {
        slug: 'warranty',
        name: 'warranty',
        input_type: 'numeric',
        unit_system: 'time',
        unit: 'mo',
        level: 'product',
      },
    ],
  },
  {
    key: 'books',
    kind: 'standard',
    has_variants: true,
    variant_name_template: '{format}',
    attributes: [
      {
        slug: 'format',
        name: 'isbn_format',
        input_type: 'dropdown',
        level: 'variant',
        option: true,
      },
      { slug: 'author', name: 'author', input_type: 'plain_text', level: 'product' },
      { slug: 'publisher', name: 'publisher', input_type: 'plain_text', level: 'product' },
      { slug: 'pages', name: 'pages', input_type: 'numeric', level: 'variant' },
    ],
  },
  {
    key: 'digital',
    kind: 'digital',
    has_variants: false,
    attributes: [
      { slug: 'file-format', name: 'file_format', input_type: 'multiselect', level: 'product' },
      { slug: 'license', name: 'license', input_type: 'dropdown', level: 'product' },
    ],
  },
  {
    key: 'gift_card',
    kind: 'gift_card',
    has_variants: true,
    variant_name_template: '{denomination}',
    attributes: [
      {
        slug: 'denomination',
        name: 'denomination',
        input_type: 'dropdown',
        level: 'variant',
        option: true,
      },
    ],
  },
  {
    key: 'service',
    kind: 'service',
    has_variants: false,
    attributes: [
      {
        slug: 'duration',
        name: 'duration',
        input_type: 'numeric',
        unit_system: 'time',
        unit: 'min',
        level: 'product',
      },
      { slug: 'location', name: 'location', input_type: 'plain_text', level: 'product' },
    ],
  },
];

export const templateOf = (key: string | undefined): Template | undefined =>
  TEMPLATES.find((template) => template.key === key);
