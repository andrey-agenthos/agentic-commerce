// F06 §9.2.5 assignment and completeness operations (slice F06.6). Handlers:
// apps/api/src/attributes/assignment.handlers.ts. `product.set_attributes` and
// `variant.set_attributes` are the `attributes` field of F07 `product.update` and
// `variant.update`, and `page.set_attributes` that of F21 `page.update`.
import { z } from 'zod';
import { registry } from './registry.js';

export const MAX_BULK_ASSIGN_OWNERS = 100;
export const MAX_COMPLETENESS_OWNERS = 100;

export const BULK_ASSIGN_MODE_VALUES = ['replace', 'add', 'remove'] as const;
export const ASSIGNMENT_OWNER_KIND_VALUES = ['product', 'variant', 'page'] as const;

const ErrorItemSchema = z.object({
  code: z.string(),
  field: z.string().optional(),
  message: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export const attributeBulkAssign = registry.define({
  name: 'attribute.bulk_assign',
  surface: 'admin',
  kind: 'action',
  title: 'Set one attribute on many owners',
  summary:
    'Sets (`replace`), extends (`add`) or trims (`remove`, add and remove for multi-valued types) one attribute on up to 100 products, variants or pages (`owner_kind`; pages also need pages:write). Each owner is validated like a single write; failures are listed per owner and the others still apply.',
  input: z.object({
    attribute: z.string().min(1).max(300),
    owner_kind: z.enum(ASSIGNMENT_OWNER_KIND_VALUES),
    owner_ids: z.array(z.string().min(1).max(100)).min(1).max(MAX_BULK_ASSIGN_OWNERS),
    /** The value in the shape of `AttributeInput` without `attribute`, e.g. `{ "dropdown": { "value": "slug:cotton" } }`. */
    value_input: z.record(z.string(), z.unknown()),
    mode: z.enum(BULK_ASSIGN_MODE_VALUES).default('replace'),
  }),
  output: z.object({
    results: z.array(
      z.object({
        owner: z.string(),
        updated: z.boolean(),
        changes: z.record(z.string(), z.tuple([z.unknown(), z.unknown()])),
        errors: z.array(ErrorItemSchema),
      }),
    ),
    updated_count: z.number().int(),
  }),
  /** For pages the handler asks for `pages:write` as well. */
  permissions: ['products:write'],
});

const MissingSchema = z.object({
  attribute: z.string(),
  slug: z.string(),
  name: z.string(),
  level: z.enum(ASSIGNMENT_OWNER_KIND_VALUES),
});

export const catalogCompleteness = registry.define({
  name: 'catalog.completeness',
  surface: 'admin',
  kind: 'read_action',
  title: 'Check required attributes',
  summary:
    'Lists the effectively required attributes (§8.5) that products, variants and pages hold no value for (pages also need pages:read). `incomplete` of a product also counts its variants.',
  input: z.object({
    owner_ids: z.array(z.string().min(1).max(100)).min(1).max(MAX_COMPLETENESS_OWNERS),
  }),
  output: z.object({
    items: z.array(
      z.object({
        owner: z.string(),
        missing: z.array(MissingSchema),
        /** For a product: it or one of its variants lacks a required value. */
        incomplete: z.boolean(),
      }),
    ),
  }),
  /** For pages the handler asks for `pages:read` as well. */
  permissions: ['products:read'],
});
