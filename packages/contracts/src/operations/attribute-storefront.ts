// F06 §9.3 Storefront operations (slice F06.9): the attributes of the catalog for filter UIs, an
// attribute with its values, the values with product counts, and the disjunctive facets.
// Handlers: apps/api/src/attributes/storefront.ts. Never exposes `description`,
// `private_metadata`, `external_reference`, `usage_count` or attributes that are not
// `visible_in_storefront`.
import { z } from 'zod';
import { listOutput } from '../list.js';
import { registry } from './registry.js';

const STOREFRONT = { permissions: [] as const, mcp: { exclude: true } };
const Channel = z.string().min(1).max(100).optional();
const Locale = z.string().min(2).max(35).optional();
const Bool = z.preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean());
const Decimal = z.string().regex(/^-?\d+(\.\d+)?$/, 'decimal');
const Json = z.record(z.string(), z.unknown());

export const StorefrontAttributeInfoSchema = z.object({
  /** The public id (`atr_…`), as F08 category facet configurations name attributes (B1A.3). */
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  input_type: z.string(),
  unit: z.string().nullable(),
  unit_system: z.string(),
  help_text: z.string().nullable(),
  facet_display: z.string(),
  group: z.object({ slug: z.string(), name: z.string() }).nullable(),
  value_sort: z.string(),
});
export type StorefrontAttributeInfo = z.infer<typeof StorefrontAttributeInfoSchema>;

export const StorefrontAttributeValueSchema = z.object({
  slug: z.string(),
  name: z.string(),
  swatch: z
    .object({ hex: z.string().nullable(), image: z.object({ url: z.string() }).nullable() })
    .optional(),
  product_count: z.number().int().optional(),
});

const PageInput = {
  first: z.coerce.number().int().min(1).max(100).default(50),
  after: z.string().min(1).max(2048).optional(),
};

export const storefrontAttributeList = registry.define({
  name: 'storefront_attribute.list',
  surface: 'storefront',
  kind: 'read_action',
  title: 'List attributes',
  summary:
    'The `visible_in_storefront` product attributes of the environment, for building filter UIs. `filter` (an object, or JSON text in a GET query) takes `slugs`, `ids` (public `atr_…` ids, as category facet configurations name them), `filterable`, `in_category` (id or slug) and `product_type` (slug). Sorted by group, then name.',
  input: z.object({
    channel: Channel,
    locale: Locale,
    filter: z.union([Json, z.string().max(8192)]).optional(),
    ...PageInput,
  }),
  output: listOutput(StorefrontAttributeInfoSchema),
  http: { method: 'GET', path: '/attribute' },
  channelScoped: true,
  ...STOREFRONT,
});

export const storefrontAttributeGet = registry.define({
  name: 'storefront_attribute.get',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get an attribute',
  summary:
    'One visible attribute by `slug` (a previous slug works) with its predefined values in value order, without archived values that no visible product holds. `values_first` limits the values returned.',
  input: z.object({
    slug: z.string().min(1).max(255),
    channel: Channel,
    locale: Locale,
    values_first: z.coerce.number().int().min(1).max(1000).optional(),
  }),
  output: StorefrontAttributeInfoSchema.extend({ values: z.array(StorefrontAttributeValueSchema) }),
  http: { method: 'GET', path: '/attribute/get' },
  channelScoped: true,
  ...STOREFRONT,
});

export const storefrontAttributeValueList = registry.define({
  name: 'storefront_attribute_value.list',
  surface: 'storefront',
  kind: 'read_action',
  title: 'List the values of an attribute',
  summary:
    'The values of a dropdown, multiselect, swatch or boolean attribute with `product_count` in the channel. `only_with_products` (default true) drops the values no visible product holds.',
  input: z.object({
    attribute: z.string().min(1).max(255),
    channel: Channel,
    locale: Locale,
    search: z.string().min(1).max(200).optional(),
    only_with_products: Bool.default(true),
    ...PageInput,
  }),
  output: listOutput(StorefrontAttributeValueSchema),
  http: { method: 'GET', path: '/attribute/values' },
  channelScoped: true,
  ...STOREFRONT,
});

/** One attribute filter of §8.12.1. */
export const StorefrontFacetFilterSchema = z
  .object({
    slug: z.string().min(1).max(255),
    values: z.array(z.string().min(1).max(255)).max(100).optional(),
    match: z.enum(['any', 'all']).optional(),
    range: z
      .object({
        gte: Decimal.optional(),
        lte: Decimal.optional(),
        unit: z.string().max(20).optional(),
      })
      .optional(),
    boolean: z.boolean().optional(),
    date_range: z.object({ gte: z.iso.date().optional(), lte: z.iso.date().optional() }).optional(),
    within_last_days: z.number().int().min(1).max(3650).optional(),
  })
  .strict();
export type StorefrontFacetFilter = z.infer<typeof StorefrontFacetFilterSchema>;

export const StorefrontFacetsInputSchema = z.object({
  channel: Channel,
  locale: Locale,
  context: z
    .object({
      category: z.string().min(1).max(255).optional(),
      include_descendants: z.boolean().optional(),
      search: z.string().min(1).max(200).optional(),
      product_types: z.array(z.string().min(1).max(100)).max(50).optional(),
    })
    .strict()
    .optional(),
  filter: z
    .object({
      attributes: z.array(StorefrontFacetFilterSchema).max(20).optional(),
      price: z.object({ gte: Decimal.optional(), lte: Decimal.optional() }).optional(),
      on_sale: z.boolean().optional(),
      in_stock: z.boolean().optional(),
    })
    .strict()
    .optional(),
  facets: z.array(z.string().min(1).max(255)).max(50).optional(),
  unit_system: z.enum(['metric', 'imperial']).optional(),
  units: z.record(z.string(), z.string().max(20)).optional(),
  max_values_per_facet: z.number().int().min(1).max(200).optional(),
});

const FacetAttribute = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  input_type: z.string(),
});

export const StorefrontFacetSchema = z.discriminatedUnion('kind', [
  z.object({
    key: z.string(),
    kind: z.literal('term'),
    display: z.string(),
    /** Null on the system facets `price`, `on_sale` and `in_stock`. */
    attribute: FacetAttribute.nullable(),
    values: z.array(
      z.object({
        slug: z.string(),
        name: z.string(),
        count: z.number().int(),
        selected: z.boolean(),
        swatch: z
          .object({ hex: z.string().nullable(), image: z.object({ url: z.string() }).nullable() })
          .optional(),
      }),
    ),
    has_more: z.boolean(),
  }),
  z.object({
    key: z.string(),
    kind: z.literal('range'),
    display: z.string(),
    /** Null on the system facets `price`, `on_sale` and `in_stock`. */
    attribute: FacetAttribute.nullable(),
    unit: z.string().nullable(),
    min: z.string().nullable(),
    max: z.string().nullable(),
    selected: z.object({ gte: z.string().optional(), lte: z.string().optional() }).nullable(),
    buckets: z.array(
      z.object({
        from: z.string().nullable(),
        to: z.string().nullable(),
        label: z.string(),
        count: z.number().int(),
      }),
    ),
  }),
  z.object({
    key: z.string(),
    kind: z.literal('boolean'),
    display: z.string(),
    /** Null on the system facets `price`, `on_sale` and `in_stock`. */
    attribute: FacetAttribute.nullable(),
    true_count: z.number().int(),
    false_count: z.number().int(),
  }),
]);

export const StorefrontFacetsOutputSchema = z.object({
  total_count: z.number().int(),
  approximate: z.boolean(),
  facets: z.array(StorefrontFacetSchema),
  ignored_filters: z.array(
    z.object({ slug: z.string(), reason: z.string(), value: z.string().optional() }),
  ),
});

export const storefrontProductFacets = registry.define({
  name: 'storefront_product.facets',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Facets of the products of a channel',
  summary:
    'Disjunctive attribute facets (each facet ignores its own filter) for the products visible in a channel, with `total_count` and `ignored_filters` (unknown or non-filterable attributes and unknown values are ignored, never an error). Filters: OR within an attribute, AND across; variant-level filters must hold on the same variant. `filter`, `context`, `facets` and `units` may be JSON text in a GET query. Counts are products. The system facets `price` (range of the lowest shown price, in the channel currency), `on_sale` and `in_stock` (booleans) are returned when `facets` names them; their `attribute` is null and each leaves out its own filter (`filter.price`, `filter.on_sale`, `filter.in_stock`).',
  input: StorefrontFacetsInputSchema.extend({
    context: z.union([Json, z.string().max(8192)]).optional(),
    filter: z.union([Json, z.string().max(8192)]).optional(),
    facets: z.union([z.array(z.string().min(1).max(255)).max(50), z.string().max(4096)]).optional(),
    units: z.union([z.record(z.string(), z.string().max(20)), z.string().max(1024)]).optional(),
    max_values_per_facet: z.coerce.number().int().min(1).max(200).optional(),
  }),
  output: StorefrontFacetsOutputSchema,
  http: { method: 'GET', path: '/product/facets' },
  channelScoped: true,
  ...STOREFRONT,
});
