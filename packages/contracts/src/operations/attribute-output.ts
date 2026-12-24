// F06 §9.1 AttributeAssignmentOutput in its admin form (slice F06.15): what a product or a variant
// holds, embedded in the F07 outputs, and `attribute.usage` (§9.2.1). Handlers: the projection is
// apps/api/src/attributes/admin-projection.ts, usage is apps/api/src/attributes/usage.ts.
import { z } from 'zod';
import { INPUT_TYPE_VALUES } from './attribute.js';
import { ImpactReferencesSchema } from './impact.js';
import { registry } from './registry.js';

/** One value; the keys besides `id`, `slug` and `name` depend on the input type (§9.1 table). */
export const AssignedAttributeValueSchema = z.object({
  id: z.string(),
  slug: z.string().nullable(),
  name: z.string(),
  is_archived: z.boolean(),
  swatch: z
    .object({
      hex: z.string().nullable(),
      image: z
        .object({
          url: z.string(),
          width: z.number().nullable(),
          height: z.number().nullable(),
          alt: z.string().nullable(),
        })
        .nullable(),
    })
    .optional(),
  boolean: z.boolean().optional(),
  plain_text: z.string().nullable().optional(),
  rich_text: z.unknown().optional(),
  plaintext: z.string().nullable().optional(),
  numeric: z
    .object({
      value: z.string().nullable(),
      unit: z.string().nullable(),
      unit_system: z.string(),
      base_value: z.string().nullable(),
      base_unit: z.string().nullable(),
      display: z.string(),
    })
    .optional(),
  date: z.string().nullable().optional(),
  date_time: z.string().nullable().optional(),
  file: z
    .object({
      /** `ast_…`, to send the same file back. */
      asset: z.string(),
      /** Null while the asset has no delivery URL (processing or private). */
      url: z.string().nullable(),
      content_type: z.string().nullable(),
      name: z.string(),
      size: z.number().nullable(),
    })
    .optional(),
  reference: z
    .object({
      entity_type: z.string(),
      id: z.string(),
      slug: z.string().nullable(),
      name: z.string(),
    })
    .optional(),
  url: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
});

export const AssignedAttributeSchema = z.object({
  attribute: z.object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    input_type: z.enum(INPUT_TYPE_VALUES),
    unit: z.string().nullable(),
    help_text: z.string().nullable(),
    group: z.object({ id: z.string(), slug: z.string(), name: z.string() }).nullable(),
    is_variant_selection: z.boolean(),
    /** How the option shows in the storefront picker; null for attributes that are not options. */
    selection_display: z.string().nullable(),
    required: z.boolean(),
  }),
  values: z.array(AssignedAttributeValueSchema),
  display_value: z.string(),
});
export type AssignedAttribute = z.infer<typeof AssignedAttributeSchema>;
export type AssignedAttributeValue = z.infer<typeof AssignedAttributeValueSchema>;

export const attributeUsage = registry.define({
  name: 'attribute.usage',
  surface: 'admin',
  kind: 'read_action',
  title: 'Show where an attribute is used',
  summary:
    'The product types that assign the attribute, with the level and whether it is an option that tells variants apart, how many products and variants hold a value, how many of those products are published, and what other modules refer to it.',
  input: z.object({ id: z.string().min(1).max(300) }),
  output: z.object({
    product_types: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        level: z.enum(['product', 'variant']),
        is_variant_selection: z.boolean(),
        required: z.boolean(),
        product_count: z.number().int(),
      }),
    ),
    /** Page types arrive with F21; empty until then. */
    page_types: z.array(z.object({ id: z.string(), name: z.string() })),
    products: z.number().int(),
    variants: z.number().int(),
    pages: z.number().int(),
    /** Active products that hold a value themselves or on one of their variants. */
    published_products: z.number().int(),
    references: ImpactReferencesSchema,
  }),
  permissions: ['attributes:read'],
});
export type AttributeUsage = z.infer<typeof attributeUsage.output>;
