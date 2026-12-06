// F08 §9.2 product membership of categories (slice F08.3): the products of a category, assigning
// and unassigning them. Handlers: apps/api/src/categories/membership.handlers.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

/** Products per `category.assign_products` / `unassign_products` call. */
export const MAX_CATEGORY_ASSIGN_PRODUCTS = 100;
/** BR-F08-21. */
export const MAX_CATEGORY_PINS = 500;
/** BR-F08-08. */
export const MAX_ADDITIONAL_CATEGORIES = 20;

export const CATEGORY_LISTING_STRATEGIES = [
  'default',
  'best_selling',
  'newest',
  'price_asc',
  'price_desc',
  'name_asc',
  'name_desc',
  'rating_desc',
] as const;

const Reference = z.string().min(1).max(300);

/** A query-string boolean: GET parameters arrive as the strings `true` and `false`. */
const QueryBoolean = z.preprocess(
  (value) => (value === 'true' ? true : value === 'false' ? false : value),
  z.boolean(),
);

export const CategoryProductSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  status: z.enum(['draft', 'active', 'archived']),
  primary_category: z.string().nullable(),
  /** How the product is in the category (§8.6): primary and/or additional, and through which category. */
  membership: z.object({
    primary: z.boolean(),
    additional: z.boolean(),
    via_category_id: z.string(),
  }),
  /** Position of a pin, 1 = first; null when the product is not pinned (F08.4). */
  pinned_position: z.number().int().nullable(),
  /** Set with `channel`: the product is visible in that channel (F07 §B). */
  visible_in_channel: z.boolean().nullable(),
});
export type CategoryProduct = z.infer<typeof CategoryProductSchema>;

export const categoryProducts = registry.define({
  name: 'category.products',
  surface: 'admin',
  kind: 'list',
  title: 'List the products of a category',
  summary:
    'Products whose primary or additional category is this one or, by default, one of its descendants (`include_descendants`). `strategy` default lists pinned products first, then the category sort; the others are best_selling, newest, price_asc and price_desc (need `channel`), name_asc, name_desc and rating_desc. `search` matches the product name and slug.',
  input: listInput({
    id: Reference,
    include_descendants: QueryBoolean.optional(),
    channel: z.string().min(1).max(100).optional(),
    strategy: z.enum(CATEGORY_LISTING_STRATEGIES).optional(),
  }),
  output: listOutput(CategoryProductSchema),
  permissions: ['categories:read', 'products:read'],
  http: { method: 'GET', path: '/category/{id}/products', success: 200 },
});

const SkippedSchema = z.object({ product_id: z.string(), reason: z.string() });

export const categoryAssignProducts = registry.define({
  name: 'category.assign_products',
  surface: 'admin',
  kind: 'action',
  title: 'Put products in a category',
  summary:
    '`mode` primary makes this the primary category of up to 100 products (it leaves their additional categories); additional adds it as one of at most 20 additional categories. A product whose primary category is this one is skipped in additional mode.',
  input: z.object({
    id: Reference,
    product_ids: z.array(Reference).min(1).max(MAX_CATEGORY_ASSIGN_PRODUCTS),
    mode: z.enum(['primary', 'additional']),
  }),
  output: z.object({ updated: z.array(z.string()), skipped: z.array(SkippedSchema) }),
  permissions: ['categories:write', 'products:write'],
  idempotent: true,
});

export const categoryUnassignProducts = registry.define({
  name: 'category.unassign_products',
  surface: 'admin',
  kind: 'action',
  title: 'Take products out of a category',
  summary:
    '`mode` additional removes this category from the additional categories of up to 100 products; primary_clear clears their primary category when it is this one.',
  input: z.object({
    id: Reference,
    product_ids: z.array(Reference).min(1).max(MAX_CATEGORY_ASSIGN_PRODUCTS),
    mode: z.enum(['additional', 'primary_clear']),
  }),
  output: z.object({ updated: z.array(z.string()), skipped: z.array(SkippedSchema) }),
  permissions: ['categories:write', 'products:write'],
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// Pins (F08.4, §5.3, §6.2)

export const CategoryPinSchema = z.object({
  product_id: z.string(),
  /** 1 = first; dense 1..n (BR-F08-21). */
  position: z.number().int().min(1),
});
export type CategoryPin = z.infer<typeof CategoryPinSchema>;

const PinsOutput = z.object({ pins: z.array(CategoryPinSchema) });

export const categoryPinProducts = registry.define({
  name: 'category.pin_products',
  surface: 'admin',
  kind: 'action',
  title: 'Pin products in a category',
  summary:
    'Inserts the products at the given positions of the pinned list, shifting the others down; a product that is already pinned moves. The product must be in the category or one of its descendants. At most 500 pins per category. Pins only apply to the default sort.',
  input: z.object({
    id: Reference,
    items: z
      .array(z.object({ product_id: Reference, position: z.number().int().min(1).max(500) }))
      .min(1)
      .max(100),
  }),
  output: PinsOutput,
  permissions: ['categories:write'],
  idempotent: true,
});

export const categoryUnpinProducts = registry.define({
  name: 'category.unpin_products',
  surface: 'admin',
  kind: 'action',
  title: 'Unpin products of a category',
  summary: 'Removes the pins of the products; the others close up to stay dense.',
  input: z.object({ id: Reference, product_ids: z.array(Reference).min(1).max(500) }),
  output: PinsOutput,
  permissions: ['categories:write'],
  idempotent: true,
});

export const categorySetPins = registry.define({
  name: 'category.set_pins',
  surface: 'admin',
  kind: 'action',
  title: 'Replace the pins of a category',
  summary: 'The ordered list becomes the whole pinned list; an empty list clears it.',
  input: z.object({ id: Reference, product_ids: z.array(Reference).max(500) }),
  output: PinsOutput,
  permissions: ['categories:write'],
  idempotent: true,
});

export const categoryPinsChanged = eventRegistry.define({
  type: 'category.pins_changed',
  emitterModule: 'F08',
  subjectType: 'category',
  description:
    'The pinned products of a category changed: pin, unpin, set_pins or the automatic removal of a pin whose product left the category.',
  data: z.object({ category_id: z.string(), pins: z.array(CategoryPinSchema) }),
  sample: {
    category_id: 'cat_2KqX7mQ2nWc9RtYb1KzLpE',
    pins: [{ product_id: 'prd_2KpX7mQ2nWc9RtYb1KzLpE', position: 1 }],
  },
  requiredPermission: 'categories:read',
});
