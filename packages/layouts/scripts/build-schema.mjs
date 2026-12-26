// Generates schema/definitions.schema.json, the language-neutral meta-schema of F27 §8.1.
// `node scripts/build-schema.mjs` writes it; test/schema.test.ts fails when the file is stale.
import { writeFileSync } from 'node:fs';

const key = { type: 'string', pattern: '^[a-z][a-z0-9_]{0,47}$' };
const textMap = (max) => ({
  type: 'object',
  required: ['en'],
  additionalProperties: { type: 'string', minLength: 1, maxLength: max },
});
const bool = { type: 'boolean' };
const int = (min, max) => ({ type: 'integer', minimum: min, maximum: max });
const strings = (extra = {}) => ({ type: 'array', items: { type: 'string', ...extra } });
const common = {
  required: bool,
  translatable: bool,
  deprecated: bool,
  help: { $ref: '#/$defs/help' },
};
const field = (type, props = {}, { label = { $ref: '#/$defs/label' }, extra = [] } = {}) => ({
  type: 'object',
  required: ['type', ...extra],
  additionalProperties: false,
  properties: { type: { const: type }, label, default: true, ...common, ...props },
});
const entityTypes = ['product', 'category', 'collection', 'brand', 'page'];
const baseFields = [
  field('text', {
    max: int(1, 2000),
    multiline: bool,
    pattern: { type: 'string', maxLength: 200 },
    default: { type: 'string' },
  }),
  field('rich_text', { blocks: strings(), max_bytes: int(1, 65536) }),
  field('number', {
    min: { type: 'number' },
    max: { type: 'number' },
    step: { type: 'number', exclusiveMinimum: 0 },
    integer: bool,
    default: { type: 'number' },
  }),
  field('boolean', { default: bool }),
  field(
    'select',
    {
      options: {
        type: 'array',
        minItems: 1,
        maxItems: 50,
        items: {
          type: 'object',
          required: ['value', 'label'],
          additionalProperties: false,
          properties: { value: { type: 'string', minLength: 1 }, label: { $ref: '#/$defs/label' } },
        },
      },
    },
    { extra: ['options'] },
  ),
  field('date_time', { min: { type: 'string' }, max: { type: 'string' } }),
  field('asset', {
    kinds: strings({
      enum: [
        'image',
        'video',
        'external_video',
        'audio',
        'document',
        'model_3d',
        'spin_360',
        'other',
      ],
    }),
    aspect_ratio: {
      oneOf: [
        { type: 'string', pattern: '^[1-9][0-9]{0,2}:[1-9][0-9]{0,2}$' },
        { type: 'array', items: { type: 'string', pattern: '^[1-9][0-9]{0,2}:[1-9][0-9]{0,2}$' } },
      ],
    },
    min_width: int(1, 20000),
    min_height: int(1, 20000),
    alt: { enum: ['optional', 'required'] },
  }),
  field(
    'link',
    {
      allow: strings({ enum: ['entity', 'path', 'url'] }),
      entity_types: strings({ enum: entityTypes }),
      label_max: int(1, 200),
      name: { $ref: '#/$defs/label' },
    },
    { label: { oneOf: [{ $ref: '#/$defs/label' }, { enum: ['none', 'optional', 'required'] }] } },
  ),
  field('product', { allow_variant: bool }),
  field('product_list', {
    sources: strings({ enum: ['manual', 'collection', 'category'] }),
    min: int(0, 24),
    max: int(1, 24),
    sorts: strings(),
    exclude_out_of_stock: bool,
  }),
  field('category'),
  field('collection'),
  field('brand'),
  field('page', { page_types: strings() }),
];
const fieldMap = (ref) => ({
  type: 'object',
  maxProperties: 40,
  propertyNames: key,
  additionalProperties: { $ref: ref },
});
const listField = field(
  'list',
  {
    item: fieldMap('#/$defs/itemField'),
    min: int(0, 50),
    max: int(1, 50),
  },
  { extra: ['item'] },
);

const accepts = { type: 'array', minItems: 1, items: key, uniqueItems: true };
const areaRows = {
  type: 'array',
  minItems: 1,
  maxItems: 12,
  items: {
    type: 'string',
    pattern: '^\\s*(\\.+|[a-z][a-z0-9_]{0,15})(\\s+(\\.+|[a-z][a-z0-9_]{0,15})){0,11}\\s*$',
  },
};
const slotKey = { type: 'string', pattern: '^(\\*|[a-z][a-z0-9_]{0,15})$' };
const layoutKey = { type: 'string', pattern: '^[a-z0-9][a-z0-9_+]{0,47}$' };

const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://schemas.commerce.example/layouts/definitions.schema.json',
  title: 'Storefront layout definition set (F27 §8.1)',
  description:
    'Structural rules only. Cross-references (accepts, default_layout, areas, zone defaults) and limits that count across the document are in the conformance fixtures: fixtures/definitions/*.json.',
  type: 'object',
  required: ['format', 'blocks', 'sections', 'templates'],
  additionalProperties: false,
  properties: {
    format: { const: 1 },
    blocks: {
      type: 'object',
      maxProperties: 200,
      propertyNames: key,
      additionalProperties: { $ref: '#/$defs/block' },
    },
    sections: {
      type: 'object',
      maxProperties: 100,
      propertyNames: key,
      additionalProperties: { $ref: '#/$defs/section' },
    },
    templates: {
      type: 'object',
      maxProperties: 50,
      propertyNames: key,
      additionalProperties: { $ref: '#/$defs/template' },
    },
  },
  $defs: {
    label: textMap(64),
    help: textMap(200),
    itemField: { oneOf: baseFields },
    field: { oneOf: [...baseFields, listField] },
    block: {
      type: 'object',
      additionalProperties: false,
      properties: {
        label: { $ref: '#/$defs/label' },
        help: { $ref: '#/$defs/help' },
        fields: fieldMap('#/$defs/field'),
        on_unavailable: { enum: ['hide_block', 'keep_empty'] },
        deprecated: bool,
      },
    },
    layoutOption: {
      type: 'object',
      required: ['areas', 'slots'],
      additionalProperties: false,
      properties: {
        label: { $ref: '#/$defs/label' },
        help: { $ref: '#/$defs/help' },
        areas: {
          type: 'object',
          required: ['desktop'],
          additionalProperties: false,
          properties: { desktop: areaRows, tablet: areaRows, mobile: areaRows },
        },
        slots: {
          type: 'object',
          minProperties: 1,
          maxProperties: 13,
          propertyNames: slotKey,
          additionalProperties: {
            type: 'object',
            required: ['accepts'],
            additionalProperties: false,
            properties: { accepts, required: bool },
          },
        },
        deprecated: bool,
      },
    },
    section: {
      type: 'object',
      required: ['layouts'],
      additionalProperties: false,
      properties: {
        label: { $ref: '#/$defs/label' },
        help: { $ref: '#/$defs/help' },
        fields: fieldMap('#/$defs/field'),
        variants: { type: 'array', maxItems: 8, items: key, uniqueItems: true },
        default_layout: layoutKey,
        hide_when_empty: bool,
        layouts: {
          type: 'object',
          minProperties: 1,
          maxProperties: 8,
          propertyNames: layoutKey,
          additionalProperties: { $ref: '#/$defs/layoutOption' },
        },
        deprecated: bool,
      },
    },
    zone: {
      type: 'object',
      required: ['key'],
      additionalProperties: false,
      properties: {
        key,
        label: { $ref: '#/$defs/label' },
        help: { $ref: '#/$defs/help' },
        accepts,
        min: int(0, 30),
        max: int(0, 30),
        mode: { enum: ['open', 'content_only', 'fixed'] },
        default: {
          type: 'array',
          maxItems: 30,
          items: {
            type: 'object',
            required: ['type'],
            additionalProperties: false,
            properties: {
              type: key,
              layout: layoutKey,
              variant: key,
              fields: { type: 'object' },
              slots: {
                type: 'object',
                propertyNames: slotKey,
                additionalProperties: {
                  type: 'object',
                  required: ['type'],
                  additionalProperties: false,
                  properties: { type: key, fields: { type: 'object' } },
                },
              },
            },
          },
        },
      },
    },
    template: {
      type: 'object',
      required: ['targets', 'zones'],
      additionalProperties: false,
      properties: {
        label: { $ref: '#/$defs/label' },
        help: { $ref: '#/$defs/help' },
        targets: {
          type: 'array',
          minItems: 1,
          uniqueItems: true,
          items: { enum: ['home', 'custom', 'product', 'category', 'collection', 'brand', 'page'] },
        },
        custom_keys: { type: 'array', minItems: 1, items: key },
        zones: { type: 'array', minItems: 1, maxItems: 10, items: { $ref: '#/$defs/zone' } },
        deprecated: bool,
      },
    },
  },
};
writeFileSync(
  new URL('../schema/definitions.schema.json', import.meta.url),
  `${JSON.stringify(schema, null, 2)}\n`,
);
