// F11 §9.1.3 bundles (slice F11.13): definition, components, choice groups, price preview and
// availability. Handlers: apps/api/src/merchandising/bundle.handlers.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { registry } from './registry.js';

export const BUNDLE_KIND_VALUES = ['fixed', 'mix_and_match'] as const;
export const BUNDLE_PRICE_STRATEGY_VALUES = [
  'fixed_price',
  'sum_of_components',
  'sum_minus_percent',
  'sum_minus_amount',
] as const;
export const BUNDLE_PRICE_ROUNDING_VALUES = ['none', 'to_99', 'to_95', 'to_whole'] as const;
export const BUNDLE_ALLOCATION_METHOD_VALUES = ['list_price', 'cost', 'manual_weight'] as const;
export const BUNDLE_RETURN_POLICY_VALUES = ['per_component', 'whole_bundle_only'] as const;
export const BUNDLE_OPTION_SOURCE_VALUES = ['variants', 'product_variants', 'selector'] as const;
/** §5.7: components per bundle variant. */
export const MAX_BUNDLE_COMPONENTS = 30;
/** §5.8: options a `selector` group offers, the first ones that match. */
export const MAX_BUNDLE_SELECTOR_OPTIONS = 100;

const Ref = z.string().min(1).max(100);
const Decimal = z.string().regex(/^-?\d+(\.\d{1,4})?$/, 'decimal');
const ChannelAmounts = z.record(z.string(), Decimal);
const Selector = z.record(z.string(), z.unknown());
const Locale = z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/);

export const BundleDefinitionSchema = z.object({
  product_id: z.string(),
  bundle_kind: z.enum(BUNDLE_KIND_VALUES),
  price_strategy: z.enum(BUNDLE_PRICE_STRATEGY_VALUES),
  discount_percent: z.string().nullable(),
  discount_amounts: z.record(z.string(), z.string()),
  price_rounding: z.enum(BUNDLE_PRICE_ROUNDING_VALUES),
  allocation_method: z.enum(BUNDLE_ALLOCATION_METHOD_VALUES),
  return_policy: z.enum(BUNDLE_RETURN_POLICY_VALUES),
  ship_together: z.boolean(),
  show_components_on_documents: z.boolean(),
  discountable: z.boolean(),
  components_count: z.number().int(),
  min_margin_percent: z.string().nullable(),
  price_managed: z.boolean(),
  version: z.number().int(),
});
export type BundleDefinition = z.infer<typeof BundleDefinitionSchema>;

export const BundleChoiceGroupTranslationSchema = z.object({
  locale: z.string(),
  name: z.string().nullable(),
  description: z.string().nullable(),
  status: z.enum(['draft', 'published']),
  translated_by: z.enum(['human', 'machine']),
  /** The default-language name or description changed since this translation was written. */
  is_outdated: z.boolean(),
});
export type BundleChoiceGroupTranslation = z.infer<typeof BundleChoiceGroupTranslationSchema>;

const BundleChoiceGroupTranslationInputSchema = z.object({
  locale: Locale,
  name: z.string().trim().max(120).nullable().optional(),
  description: z.string().trim().max(500).nullable().optional(),
  status: z.enum(['draft', 'published']).optional(),
  translated_by: z.enum(['human', 'machine']).optional(),
});

export const BundleChoiceGroupSchema = z.object({
  id: z.string(),
  bundle_product_id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  option_source: z.enum(BUNDLE_OPTION_SOURCE_VALUES),
  option_variant_ids: z.array(z.string()),
  option_product_id: z.string().nullable(),
  /** F13 catalogue predicate of a `selector` group. */
  option_selector: Selector.nullable(),
  min_choices: z.number().int(),
  max_choices: z.number().int(),
  allow_duplicates: z.boolean(),
  option_surcharges: z.record(z.string(), z.record(z.string(), z.string())),
  sort_order: z.number().int(),
  translations: z.array(BundleChoiceGroupTranslationSchema),
  version: z.number().int(),
});
export type BundleChoiceGroup = z.infer<typeof BundleChoiceGroupSchema>;

export const BundleComponentSchema = z.object({
  id: z.string(),
  component_variant_id: z.string().nullable(),
  choice_group_id: z.string().nullable(),
  quantity: z.number().int(),
  is_optional: z.boolean(),
  default_selected: z.boolean(),
  optional_price_deltas: z.record(z.string(), z.string()),
  allocation_weight: z.string().nullable(),
  sort_order: z.number().int(),
});
export type BundleComponent = z.infer<typeof BundleComponentSchema>;

/** §8.10.1 selections: the options of a choice group, or an optional component switched on/off. */
export const BundleSelectionSchema = z.union([
  z.object({ choice_group_id: Ref, variant_ids: z.array(Ref).min(1).max(20) }),
  z.object({ optional_component_id: Ref, selected: z.boolean() }),
]);
export type BundleSelection = z.infer<typeof BundleSelectionSchema>;

export const BundlePriceSchema = z.object({
  channel_id: z.string(),
  currency: z.string(),
  /** Null when a component (or the bundle variant for `fixed_price`) has no price in the channel. */
  unit_price: z.string().nullable(),
  /** Σ component prices × quantity per bundle. */
  compare_at: z.string().nullable(),
  savings: z.string().nullable(),
  allocation: z.array(
    z.object({ variant_id: z.string(), quantity: z.number().int(), amount: z.string() }),
  ),
});
export type BundlePrice = z.infer<typeof BundlePriceSchema>;

export const BundleSchema = z.object({
  definition: BundleDefinitionSchema,
  choice_groups: z.array(BundleChoiceGroupSchema),
  variants: z.array(
    z.object({
      variant_id: z.string(),
      components: z.array(BundleComponentSchema),
      /** The default selection's price in every channel the bundle variant is listed in. */
      prices: z.array(BundlePriceSchema),
    }),
  ),
});
export type Bundle = z.infer<typeof BundleSchema>;

export const bundleGet = registry.define({
  name: 'bundle.get',
  surface: 'admin',
  kind: 'read_action',
  title: 'Get a bundle',
  summary:
    'The bundle definition of a product of kind `bundle`, its choice groups and the components and default-selection prices of every variant. A bundle product without a saved definition answers the defaults.',
  input: z.object({ product_id: Ref }),
  output: BundleSchema,
  permissions: ['products:read'],
  http: { method: 'GET', path: '/product/{product_id}/bundle' },
});

export const bundleUpdateDefinition = registry.define({
  name: 'bundle.update_definition',
  surface: 'admin',
  kind: 'action',
  title: 'Update a bundle definition',
  summary:
    'Sets kind, price strategy, discount, rounding, allocation, return policy and document flags of a bundle product. Strategies other than `fixed_price` make the price managed: F11 writes the default-selection price to every channel listing (BR-F11-20).',
  input: z.object({
    product_id: Ref,
    bundle_kind: z.enum(BUNDLE_KIND_VALUES).optional(),
    price_strategy: z.enum(BUNDLE_PRICE_STRATEGY_VALUES).optional(),
    discount_percent: Decimal.nullable().optional(),
    discount_amounts: ChannelAmounts.optional(),
    price_rounding: z.enum(BUNDLE_PRICE_ROUNDING_VALUES).optional(),
    allocation_method: z.enum(BUNDLE_ALLOCATION_METHOD_VALUES).optional(),
    return_policy: z.enum(BUNDLE_RETURN_POLICY_VALUES).optional(),
    ship_together: z.boolean().optional(),
    show_components_on_documents: z.boolean().optional(),
    discountable: z.boolean().optional(),
    min_margin_percent: Decimal.nullable().optional(),
    expected_version: z.number().int().optional(),
  }),
  output: BundleDefinitionSchema,
  permissions: ['products:write'],
  http: { method: 'PATCH', path: '/product/{product_id}/bundle' },
});

export const BundleComponentInputSchema = z
  .object({
    component_variant_id: Ref.optional(),
    choice_group_id: Ref.optional(),
    quantity: z.number().int().min(1).max(100).default(1),
    is_optional: z.boolean().default(false),
    default_selected: z.boolean().default(true),
    optional_price_deltas: ChannelAmounts.default({}),
    allocation_weight: Decimal.nullable().default(null),
    sort_order: z.number().int().min(0).optional(),
  })
  .refine(
    (value) => (value.component_variant_id === undefined) !== (value.choice_group_id === undefined),
    {
      error: 'Exactly one of component_variant_id and choice_group_id.',
    },
  );

export const bundleSetComponents = registry.define({
  name: 'bundle.set_components',
  surface: 'admin',
  kind: 'action',
  title: 'Set the components of a bundle variant',
  summary:
    'Replaces the components of one bundle variant: fixed component variants and choice groups with their quantity per bundle. A component cannot be a bundle or a gift card; at most 30 per variant.',
  input: z.object({
    bundle_variant_id: Ref,
    components: z.array(BundleComponentInputSchema).max(MAX_BUNDLE_COMPONENTS),
  }),
  output: z.object({ components: z.array(BundleComponentSchema) }),
  permissions: ['products:write'],
  http: { method: 'PUT', path: '/variant/{bundle_variant_id}/bundle-components' },
});

const ChoiceGroupFields = {
  name: z.string().min(1).max(120),
  description: z.string().max(500).nullable().optional(),
  option_source: z.enum(BUNDLE_OPTION_SOURCE_VALUES).optional(),
  option_variant_ids: z.array(Ref).max(500).optional(),
  option_product_id: Ref.nullable().optional(),
  option_selector: Selector.nullable().optional(),
  min_choices: z.number().int().min(1).max(20).optional(),
  max_choices: z.number().int().min(1).max(20).optional(),
  allow_duplicates: z.boolean().optional(),
  option_surcharges: z.record(z.string(), ChannelAmounts).optional(),
  sort_order: z.number().int().min(0).optional(),
  translations: z.array(BundleChoiceGroupTranslationInputSchema).max(100).optional(),
};

export const bundleChoiceGroupCreate = registry.define({
  name: 'bundle_choice_group.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a bundle choice group',
  summary:
    'A group of options the shopper picks from ("choose 2 shirts"): an explicit variant list, all variants of one product, or the variants that match a catalogue predicate (`option_selector`, F13; the first 100). `translations` replaces the stored ones.',
  input: z.object({ bundle_product_id: Ref, ...ChoiceGroupFields }),
  output: BundleChoiceGroupSchema,
  permissions: ['products:write'],
});

export const bundleChoiceGroupUpdate = registry.define({
  name: 'bundle_choice_group.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a bundle choice group',
  summary: 'Changes the name, options, choice limits and translations of a group.',
  input: z.object({
    id: Ref,
    ...ChoiceGroupFields,
    name: ChoiceGroupFields.name.optional(),
    expected_version: z.number().int().optional(),
  }),
  output: BundleChoiceGroupSchema,
  permissions: ['products:write'],
});

export const bundleChoiceGroupDelete = registry.define({
  name: 'bundle_choice_group.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a bundle choice group',
  summary: 'Deletes a group no component uses (`DEPENDENCY` otherwise).',
  input: z.object({ id: Ref }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['products:write'],
  destructive: true,
});

export const bundlePricePreview = registry.define({
  name: 'bundle.price_preview',
  surface: 'admin',
  kind: 'read_action',
  title: 'Preview a bundle price',
  summary:
    'The unit price of a bundle variant for given selections in a channel, the sum of its components and the allocation of the price to them (§8.10.2, §8.10.4). Without selections the default selection.',
  input: z.object({
    bundle_variant_id: Ref,
    channel_id: Ref,
    selections: z.array(BundleSelectionSchema).max(50).default([]),
  }),
  output: BundlePriceSchema,
  permissions: ['products:read'],
  http: { method: 'POST', path: '/variant/{bundle_variant_id}/bundle-price-preview' },
});

export const bundleAvailability = registry.define({
  name: 'bundle.availability',
  surface: 'admin',
  kind: 'read_action',
  title: 'Availability of a bundle variant',
  summary:
    'How many units of the bundle can be sold in a channel (F10 derives it from the required components) and the component that limits it.',
  input: z.object({ bundle_variant_id: Ref, channel_id: Ref }),
  output: z.object({
    available_quantity: z.number().int().nullable(),
    is_available: z.boolean(),
    limiting_component: z.string().nullable(),
  }),
  permissions: ['products:read', 'inventory:read'],
  http: { method: 'GET', path: '/variant/{bundle_variant_id}/bundle-availability' },
});

export const bundleListContaining = registry.define({
  name: 'bundle.list_containing',
  surface: 'admin',
  kind: 'read_action',
  title: 'Bundles containing a variant',
  summary: 'The bundle variants that use a variant as a fixed component or as a choice option.',
  input: z.object({ variant_id: Ref }),
  output: z.object({
    items: z.array(z.object({ bundle_product_id: z.string(), bundle_variant_id: z.string() })),
  }),
  permissions: ['products:read'],
  http: { method: 'GET', path: '/variant/{variant_id}/bundles' },
});

/** §9.2.2 a component or option as the storefront shows it in the channel and locale. */
const StorefrontBundleItemSchema = z.object({
  product: z
    .object({
      id: z.string(),
      name: z.string(),
      slug: z.string(),
      image: z.object({ url: z.string(), alt: z.string().nullable() }).nullable(),
    })
    .nullable(),
  variant: z.object({
    id: z.string(),
    name: z.string(),
    unit_price: z.object({ amount: z.string(), currency: z.string() }).nullable(),
    purchasable: z.boolean(),
  }),
});

export const StorefrontBundleSchema = z.object({
  product_id: z.string(),
  bundle_kind: z.enum(BUNDLE_KIND_VALUES),
  price_strategy: z.enum(BUNDLE_PRICE_STRATEGY_VALUES),
  variants: z.array(
    z.object({
      variant_id: z.string(),
      /** The default selection in the channel; null when a component has no price there. */
      price: z
        .object({
          currency: z.string(),
          unit_price: z.string().nullable(),
          compare_at: z.string().nullable(),
          savings: z.string().nullable(),
        })
        .nullable(),
      components: z.array(
        StorefrontBundleItemSchema.extend({
          quantity: z.number().int(),
          is_optional: z.boolean(),
          default_selected: z.boolean(),
        }),
      ),
    }),
  ),
  choice_groups: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      description: z.string().nullable().optional(),
      min_choices: z.number().int(),
      max_choices: z.number().int(),
      options: z.array(StorefrontBundleItemSchema),
    }),
  ),
});
export type StorefrontBundle = z.infer<typeof StorefrontBundleSchema>;

export const storefrontBundleGet = registry.define({
  name: 'storefront_bundle.get',
  surface: 'storefront',
  kind: 'get',
  title: 'Get a bundle',
  summary:
    'The components, choice groups and price of a bundle product in a channel (§9.2.2). `id` is the product id or slug, as for `storefront_product.get`. A product that is not visible in the channel is NOT_FOUND; one that is not a bundle is INVALID.',
  input: z.object({
    id: z.string().min(1).max(300),
    channel: z.string().min(1).max(100).optional(),
    locale: z.string().min(2).max(35).optional(),
  }),
  output: StorefrontBundleSchema,
  http: { path: '/bundle/{id}' },
  channelScoped: true,
  permissions: [],
  mcp: { exclude: true },
});

export const StorefrontBundlePriceSchema = z.object({
  currency: z.string(),
  unit_price: z.string().nullable(),
  compare_at: z.string().nullable(),
  savings: z.string().nullable(),
});
export type StorefrontBundlePrice = z.infer<typeof StorefrontBundlePriceSchema>;

export const storefrontBundlePrice = registry.define({
  name: 'storefront_bundle.price',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Price a bundle for chosen options',
  summary:
    "The unit price, the sum of the components and the savings of one bundle variant for the shopper's choices in a channel (§9.2.3), as the cart will charge it. `selections` take the shape of `bundle_choices` in `checkout.lines_add`; empty means the default selection. Errors: NOT_FOUND, INVALID (not a bundle), BUNDLE_CHOICES_REQUIRED, BUNDLE_CHOICES_INVALID.",
  input: z.object({
    id: z.string().min(1).max(300),
    variant_id: Ref.optional(),
    selections: z.array(BundleSelectionSchema).max(50).default([]),
    channel: z.string().min(1).max(100).optional(),
    locale: z.string().min(2).max(35).optional(),
  }),
  output: StorefrontBundlePriceSchema,
  http: { method: 'POST', path: '/bundle/{id}/price' },
  channelScoped: true,
  permissions: [],
  mcp: { exclude: true },
});

export const bundleUpdated = eventRegistry.define({
  type: 'bundle.updated',
  emitterModule: 'F11',
  subjectType: 'product',
  description: 'The definition, components or choice groups of a bundle product changed.',
  data: z.object({
    product_id: z.string(),
    changed: z.enum(['definition', 'components', 'choice_groups']),
  }),
  sample: { product_id: 'prd_0000000000000000000000', changed: 'components' as const },
  requiredPermission: 'products:read',
});
