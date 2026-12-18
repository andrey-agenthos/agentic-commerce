// F06 §9.2.4 product types (slice F06.5) and their events (§10). Handlers:
// apps/api/src/attributes/product-type.handlers.ts. Bulk
// upsert and impact preview arrive with the schema-change engine (F06.7).
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { ImpactReportSchema } from './impact.js';
import { registry } from './registry.js';

export const PRODUCT_TYPE_KIND_VALUES = [
  'standard',
  'gift_card',
  'bundle',
  'digital',
  'service',
] as const;
export const SELECTION_DISPLAY_VALUES = ['auto', 'dropdown', 'buttons', 'swatch', 'image'] as const;
export const ATTRIBUTE_LEVEL_VALUES = ['product', 'variant'] as const;

/** Limits of BR-F06-20 and §9.2.4. */
export const MAX_PRODUCT_ATTRIBUTES = 200;
/** B1A.4: key specifications per type, across both levels. */
export const MAX_KEY_SPECS = 6;
export const MAX_VARIANT_ATTRIBUTES = 50;
export const MAX_SELECTION_ATTRIBUTES = 5;
export const MAX_ASSIGN_ITEMS = 100;
export const MAX_BULK_PRODUCT_TYPES = 100;

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
/** `pty_…`, `slug:<slug>` or `ext:<external_reference>`. */
const Reference = z.string().min(1).max(300);
/** `atr_…`, `slug:<slug>` or `ext:<external_reference>`. */
const AttributeReference = z.string().min(1).max(300);
const GroupId = z.string().max(100);

// ---------------------------------------------------------------------------------------------
// Output shapes

const AttributeSummary = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  input_type: z.string(),
});
const GroupSummary = z.object({ id: z.string(), slug: z.string(), name: z.string() });

const assignmentFields = {
  attribute: AttributeSummary,
  sort_order: z.number().int(),
  /** The override of the assignment, else the default group of the attribute. */
  group: GroupSummary.nullable(),
  value_required_override: z.boolean().nullable(),
  /** A key specification of the type, shown first on the product page (B1A.4). */
  is_key_spec: z.boolean(),
  /** `coalesce(value_required_override, attribute.value_required)`; selection attributes are always required. */
  effective_required: z.boolean(),
};

export const ProductAttributeAssignmentSchema = z.object(assignmentFields);
export const VariantAttributeAssignmentSchema = z.object({
  ...assignmentFields,
  is_variant_selection: z.boolean(),
  selection_display: z.enum(SELECTION_DISPLAY_VALUES),
});

/** A note on a change that went through, with a machine-readable code and its parameters. */
export const WarningSchema = z.object({ code: z.string(), details: Json.optional() });

export const ProductTypeSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  kind: z.enum(PRODUCT_TYPE_KIND_VALUES),
  has_variants: z.boolean(),
  is_shipping_required: z.boolean(),
  tax_class: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  default_weight_grams: z.string().nullable(),
  default_length_mm: z.string().nullable(),
  default_width_mm: z.string().nullable(),
  default_height_mm: z.string().nullable(),
  track_inventory_default: z.boolean().nullable(),
  variant_name_template: z.string().nullable(),
  sku_template: z.string().nullable(),
  product_attributes: z.array(ProductAttributeAssignmentSchema),
  variant_attributes: z.array(VariantAttributeAssignmentSchema),
  variant_selection_count: z.number().int(),
  product_count: z.number().int(),
  external_reference: z.string().nullable(),
  warnings: z.array(WarningSchema),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type ProductType = z.infer<typeof ProductTypeSchema>;

const ProductTypeOrImpact = z.union([ProductTypeSchema, ImpactReportSchema]);

// ---------------------------------------------------------------------------------------------
// Input shapes

const productAttributeInput = z.object({
  attribute: AttributeReference,
  group_id: Nullable(GroupId),
  value_required_override: Nullable(z.boolean()),
});
const variantAttributeInput = productAttributeInput.extend({
  is_variant_selection: z.boolean().optional(),
  selection_display: z.enum(SELECTION_DISPLAY_VALUES).optional(),
});

const typeFields = {
  description: Nullable(z.string().max(2000)),
  has_variants: z.boolean().optional(),
  is_shipping_required: z.boolean().optional(),
  /** `txc_…` (F12). */
  tax_class_id: Nullable(z.string().max(100)),
  default_weight_grams: Nullable(z.number().min(0).max(10_000_000)),
  default_length_mm: Nullable(z.number().min(0).max(99_999_999)),
  default_width_mm: Nullable(z.number().min(0).max(99_999_999)),
  default_height_mm: Nullable(z.number().min(0).max(99_999_999)),
  track_inventory_default: Nullable(z.boolean()),
  variant_name_template: Nullable(z.string().max(255)),
  sku_template: Nullable(z.string().max(255)),
  external_reference: Nullable(z.string().min(1).max(255)),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
};

// ---------------------------------------------------------------------------------------------
// Operations

export const productTypeList = registry.define({
  name: 'product_type.list',
  surface: 'admin',
  kind: 'list',
  title: 'List product types',
  summary:
    'Product types of the environment. Filter by kind, has_variants, is_shipping_required, tax_class_id, slug or name; sort by name (default), product_count, created_at or updated_at.',
  input: listInput(),
  output: listOutput(ProductTypeSchema),
  permissions: ['product_types:read'],
});

export const productTypeGet = registry.define({
  name: 'product_type.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a product type',
  summary: 'One product type by id, `slug:<slug>` or `ext:<external_reference>`.',
  input: z.object({ id: Reference }),
  output: ProductTypeSchema,
  permissions: ['product_types:read'],
});

export const productTypeCreate = registry.define({
  name: 'product_type.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a product type',
  summary:
    'Defines a kind of product with its product-level and variant-level attributes. Variant attributes marked `is_variant_selection` are the options that tell variants apart (at most 5).',
  input: z.object({
    name: z.string().min(1).max(255),
    slug: z.string().min(1).max(100).optional(),
    kind: z.enum(PRODUCT_TYPE_KIND_VALUES).optional(),
    ...typeFields,
    product_attributes: z.array(productAttributeInput).max(MAX_PRODUCT_ATTRIBUTES).optional(),
    variant_attributes: z.array(variantAttributeInput).max(MAX_VARIANT_ATTRIBUTES).optional(),
  }),
  output: ProductTypeSchema,
  permissions: ['product_types:write'],
});

export const productTypeUpdate = registry.define({
  name: 'product_type.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a product type',
  summary:
    'Changes the scalar fields. `kind` is fixed while products exist (`KIND_LOCKED`); `has_variants` cannot turn off while a product has more than one variant (`HAS_VARIANTS_CHANGE_BLOCKED`).',
  input: z.object({
    id: Reference,
    name: z.string().min(1).max(255).optional(),
    slug: z.string().min(1).max(100).optional(),
    kind: z.enum(PRODUCT_TYPE_KIND_VALUES).optional(),
    ...typeFields,
  }),
  output: ProductTypeSchema,
  permissions: ['product_types:write'],
});

export const productTypeAssignAttributes = registry.define({
  name: 'product_type.assign_attributes',
  surface: 'admin',
  kind: 'action',
  title: 'Assign attributes to a product type',
  summary:
    'Adds attributes at the product or variant level, at `position` (default: the end). A new selection attribute on a type whose products have variants needs `default_value_for_existing`. With `dry_run: true` nothing changes and the impact is returned.',
  input: z.object({
    id: Reference,
    level: z.enum(ATTRIBUTE_LEVEL_VALUES),
    items: z
      .array(
        variantAttributeInput.extend({
          position: z.number().int().min(0).optional(),
        }),
      )
      .min(1)
      .max(MAX_ASSIGN_ITEMS),
    default_value_for_existing: z.record(z.string(), z.unknown()).optional(),
    /** Gives the attributes that have a `default_value` to the products (or variants) of the type that hold none. */
    apply_default_to_existing: z.boolean().optional(),
    dry_run: z.boolean().optional(),
  }),
  output: ProductTypeOrImpact,
  permissions: ['product_types:write'],
});

export const productTypeUnassignAttributes = registry.define({
  name: 'product_type.unassign_attributes',
  surface: 'admin',
  kind: 'action',
  title: 'Remove attributes from a product type',
  summary:
    'Removes the attributes at whichever level they are assigned. Values that products or variants hold are deleted, which needs `confirm: true` (`DEPENDENCY` with the impact otherwise) and `products:write`. A selection attribute that tells variants apart cannot go (`ATTRIBUTE_IN_USE_AS_SELECTION`).',
  input: z.object({
    id: Reference,
    attribute_ids: z.array(AttributeReference).min(1).max(MAX_ASSIGN_ITEMS),
    dry_run: z.boolean().optional(),
    confirm: z.boolean().optional(),
  }),
  output: ProductTypeOrImpact,
  permissions: ['product_types:write'],
  destructive: true,
});

export const MOVE_STRATEGY_VALUES = [
  'require_identical',
  'take_default_variant',
  'take_first_non_empty',
] as const;

export const productTypeMoveAttributeLevel = registry.define({
  name: 'product_type.move_attribute_level',
  surface: 'admin',
  kind: 'action',
  title: 'Move an attribute between product and variant level',
  summary:
    'Moves an assigned attribute to the other level. Product to variant copies the product value to every variant; variant to product keeps one value per product, chosen by `strategy` (`require_identical` fails with `VALUES_DIFFER_ACROSS_VARIANTS` when variants disagree). An option cannot move to product level (`ATTRIBUTE_IN_USE_AS_SELECTION`); turn the option off first. Without `confirm: true` (or with `dry_run: true`) the impact report is returned.',
  input: z.object({
    id: Reference,
    attribute: AttributeReference,
    to: z.enum(ATTRIBUTE_LEVEL_VALUES),
    strategy: z.enum(MOVE_STRATEGY_VALUES).optional(),
    dry_run: z.boolean().optional(),
    confirm: z.boolean().optional(),
  }),
  output: ProductTypeOrImpact,
  permissions: ['product_types:write'],
  destructive: true,
});

export const productTypeUpdateAttributeAssignment = registry.define({
  name: 'product_type.update_attribute_assignment',
  surface: 'admin',
  kind: 'action',
  title: 'Change an attribute assignment',
  summary:
    'Sets the group, the required override, whether it is a key specification (at most six per type) and, for variant attributes, whether it is an option and how the storefront shows it. Turning an option on needs `default_value_for_existing` when variants exist; turning it off is refused while it tells two variants apart.',
  input: z.object({
    id: Reference,
    attribute: AttributeReference,
    group_id: Nullable(GroupId),
    value_required_override: Nullable(z.boolean()),
    is_key_spec: z.boolean().optional(),
    selection_display: z.enum(SELECTION_DISPLAY_VALUES).optional(),
    is_variant_selection: z.boolean().optional(),
    default_value_for_existing: z.record(z.string(), z.unknown()).optional(),
    dry_run: z.boolean().optional(),
  }),
  output: ProductTypeOrImpact,
  permissions: ['product_types:write'],
});

export const productTypeReorderAttributes = registry.define({
  name: 'product_type.reorder_attributes',
  surface: 'admin',
  kind: 'action',
  title: 'Reorder the attributes of a product type',
  summary:
    'Puts the listed attributes of one level first, in the given order; the others follow as they were. For variant options this is also the axis order.',
  input: z.object({
    id: Reference,
    level: z.enum(ATTRIBUTE_LEVEL_VALUES),
    ordered_attribute_ids: z
      .array(AttributeReference)
      .min(1)
      .max(MAX_VARIANT_ATTRIBUTES * 4),
  }),
  output: ProductTypeSchema,
  permissions: ['product_types:write'],
  idempotent: true,
});

export const productTypeDuplicate = registry.define({
  name: 'product_type.duplicate',
  surface: 'admin',
  kind: 'action',
  title: 'Duplicate a product type',
  summary:
    'Copies the settings, templates and attribute assignments under a new name. The copy has no products and no external reference.',
  input: z.object({
    id: Reference,
    name: z.string().min(1).max(255),
    slug: z.string().min(1).max(100).optional(),
  }),
  output: ProductTypeSchema,
  permissions: ['product_types:write'],
});

export const productTypeDelete = registry.define({
  name: 'product_type.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a product type',
  summary:
    'Deletes a product type that has no products (`DEPENDENCY` with `details.product_count` otherwise).',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.boolean() }),
  permissions: ['product_types:delete'],
  destructive: true,
});

export const productTypeBulkDelete = registry.define({
  name: 'product_type.bulk_delete',
  surface: 'admin',
  kind: 'action',
  title: 'Delete product types in bulk',
  summary: 'Up to 100 product types; the ones that still have products are reported as blocked.',
  input: z.object({ ids: z.array(Reference).min(1).max(MAX_BULK_PRODUCT_TYPES) }),
  output: z.object({
    deleted_ids: z.array(z.string()),
    blocked: z.array(z.object({ id: z.string(), code: z.string() })),
  }),
  permissions: ['product_types:delete'],
  destructive: true,
  bulk: true,
});

// ---------------------------------------------------------------------------------------------
// Events (§10)

const SAMPLE_TYPE = {
  id: 'pty_tshirt',
  name: 'T-shirt',
  slug: 't-shirt',
  description: null,
  kind: 'standard' as const,
  has_variants: true,
  is_shipping_required: true,
  tax_class: null,
  default_weight_grams: '180.000',
  default_length_mm: null,
  default_width_mm: null,
  default_height_mm: null,
  track_inventory_default: null,
  variant_name_template: '{color} / {size}',
  sku_template: null,
  product_attributes: [],
  variant_attributes: [],
  variant_selection_count: 0,
  product_count: 0,
  external_reference: null,
  warnings: [],
  metadata: {},
  version: 1,
  created_at: '2026-12-02T10:00:00.000Z',
  updated_at: '2026-12-02T10:00:00.000Z',
};

/** The product type snapshot of the events; `private_metadata` never leaves. */
export const ProductTypeEventSchema = ProductTypeSchema.omit({
  private_metadata: true,
  warnings: true,
});

export const productTypeCreated = eventRegistry.define({
  type: 'product_type.created',
  emitterModule: 'F06',
  subjectType: 'product_type',
  description: 'A product type was created or duplicated.',
  data: ProductTypeEventSchema,
  sample: SAMPLE_TYPE,
  requiredPermission: 'product_types:read',
});

export const productTypeUpdated = eventRegistry.define({
  type: 'product_type.updated',
  emitterModule: 'F06',
  subjectType: 'product_type',
  description:
    'A scalar field of a product type changed (name, kind, has_variants, shipping, tax class, templates, default weight and size).',
  data: ProductTypeEventSchema,
  sample: SAMPLE_TYPE,
  requiredPermission: 'product_types:read',
});

export const productTypeAttributesChanged = eventRegistry.define({
  type: 'product_type.attributes_changed',
  emitterModule: 'F06',
  subjectType: 'product_type',
  description:
    'The attributes of a product type changed: assigned, removed, reordered, turned into or out of an option, or given another group or required override.',
  data: z.object({
    product_type: z.object({ id: z.string(), slug: z.string() }),
    added: z.array(
      z.object({
        attribute_id: z.string(),
        level: z.enum(ATTRIBUTE_LEVEL_VALUES),
        is_variant_selection: z.boolean(),
      }),
    ),
    removed: z.array(z.object({ attribute_id: z.string(), level: z.enum(ATTRIBUTE_LEVEL_VALUES) })),
    updated: z.array(z.object({ attribute_id: z.string(), changes: Json })),
    reordered: z.object({ product: z.boolean(), variant: z.boolean() }),
    selection_axes: z.array(z.string()),
    affected: z.object({ products: z.number().int(), variants: z.number().int() }),
  }),
  sample: {
    product_type: { id: 'pty_tshirt', slug: 't-shirt' },
    added: [{ attribute_id: 'atr_size', level: 'variant', is_variant_selection: true }],
    removed: [],
    updated: [],
    reordered: { product: false, variant: false },
    selection_axes: ['atr_col', 'atr_size'],
    affected: { products: 0, variants: 0 },
  },
  requiredPermission: 'product_types:read',
});

export const productTypeDeleted = eventRegistry.define({
  type: 'product_type.deleted',
  emitterModule: 'F06',
  subjectType: 'product_type',
  description: 'A product type was deleted.',
  data: z.object({ id: z.string(), slug: z.string(), name: z.string() }),
  sample: { id: 'pty_tshirt', slug: 't-shirt', name: 'T-shirt' },
  requiredPermission: 'product_types:read',
});
