// F12 §5.7–5.9, §8.6, §9.4–9.5 (slice F12.7): price lists, their entries (tiers) and assignments,
// price resolution (pipeline step 1, 01 §6.3) and `price.explain`. Handlers: apps/api/src/price-lists.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const PRICE_LIST_TYPES = ['override', 'percent_adjust'] as const;
export const PRICE_LIST_ADJUST_BASES = ['price', 'compare_at', 'cost'] as const;
export const PRICE_LIST_ROUNDINGS = [
  'none',
  'nearest_unit',
  'up_to_99',
  'up_to_95',
  'up_to_90',
  'up_to_00',
  'nearest_5',
  'nearest_10',
] as const;
export const PRICE_LIST_TIER_BASES = ['variant', 'product'] as const;
export const PRICE_LIST_PROMOTION_POLICIES = ['exclusive', 'stack', 'best_of'] as const;
export const PRICE_LIST_COMPARE_AT_MODES = ['none', 'base_price', 'entry'] as const;
export const PRICE_LIST_STATUSES = ['draft', 'active', 'archived'] as const;
/** F12 §7.2: stored status × time. */
export const PRICE_LIST_EFFECTIVE_STATES = [
  'draft',
  'scheduled',
  'live',
  'ended',
  'archived',
] as const;
export const PRICE_LIST_AUDIENCE_SCOPES = ['everyone', 'logged_in'] as const;
/** Why `price.explain` did not use a list (F12 §12.9 reason badges). */
export const PRICE_LIST_EXCLUSION_REASONS = [
  'not_active',
  'out_of_validity',
  'different_currency',
  'other_channel',
  'not_assigned',
  'no_entry',
  'no_basis',
  'beyond_limit',
  'lower_priority',
  'higher_price',
] as const;

export type PriceListEffectiveState = (typeof PRICE_LIST_EFFECTIVE_STATES)[number];

const Id = z.string().min(1).max(300);
const Slug = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/);
const Currency = z.string().regex(/^[A-Z]{3}$/);
/** A money amount: a non-negative decimal with at most four places (01 §5). */
const Money = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/);
/** −99.9999 … 1000 (F12 §5.7; negative = discount). */
const AdjustPercent = z
  .string()
  .regex(/^-?\d{1,4}(\.\d{1,4})?$/)
  .refine((value) => Number(value) >= -99.9999 && Number(value) <= 1000, {
    error: 'between -99.9999 and 1000',
  });
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
const IdList = z.array(Id).max(500);

export const PriceListScopeSchema = z.object({
  all: z.boolean(),
  category_ids: IdList.optional(),
  include_subcategories: z.boolean().optional(),
  collection_ids: IdList.optional(),
  product_type_ids: IdList.optional(),
  brand_ids: IdList.optional(),
  product_ids: IdList.optional(),
  variant_ids: IdList.optional(),
  exclude: z
    .object({
      brand_ids: IdList.optional(),
      product_ids: IdList.optional(),
      variant_ids: IdList.optional(),
      collection_ids: IdList.optional(),
    })
    .optional(),
});
export type PriceListScope = z.infer<typeof PriceListScopeSchema>;

export const PriceListAssignmentSchema = z.object({
  id: z.string(),
  assignee_type: z.enum(['customer_group', 'customer', 'channel_audience']),
  /** `cgr_…` */
  customer_group_id: z.string().nullable(),
  /** `cus_…` */
  customer_id: z.string().nullable(),
  audience_scope: z.enum(PRICE_LIST_AUDIENCE_SCOPES).nullable(),
  created_at: z.iso.datetime(),
});
export type PriceListAssignment = z.infer<typeof PriceListAssignmentSchema>;

export const PriceListSchema = z.object({
  id: z.string(),
  name: z.string(),
  code: z.string(),
  description: z.string().nullable(),
  storefront_label: z.string().nullable(),
  /** `chn_…`, or `null`: every channel whose currency is `currency`. */
  channel_id: z.string().nullable(),
  currency: z.string(),
  type: z.enum(PRICE_LIST_TYPES),
  adjust_percent: z.string().nullable(),
  adjust_basis: z.enum(PRICE_LIST_ADJUST_BASES),
  adjust_scope: PriceListScopeSchema,
  rounding: z.enum(PRICE_LIST_ROUNDINGS),
  tier_quantity_basis: z.enum(PRICE_LIST_TIER_BASES),
  priority: z.number().int(),
  cap_at_base_price: z.boolean(),
  allow_catalogue_promotions: z.boolean(),
  promotion_policy: z.enum(PRICE_LIST_PROMOTION_POLICIES),
  allow_order_discounts: z.boolean(),
  report_as_discount: z.boolean(),
  compare_at_mode: z.enum(PRICE_LIST_COMPARE_AT_MODES),
  is_consumer_facing: z.boolean(),
  valid_from: z.iso.datetime().nullable(),
  valid_until: z.iso.datetime().nullable(),
  status: z.enum(PRICE_LIST_STATUSES),
  effective_state: z.enum(PRICE_LIST_EFFECTIVE_STATES),
  entry_count: z.number().int(),
  assignment_summary: z.object({
    customer_groups: z.number().int(),
    customers: z.number().int(),
    channel_audience: z.enum(PRICE_LIST_AUDIENCE_SCOPES).nullable(),
  }),
  external_reference: z.string().nullable(),
  version: z.number().int(),
  metadata: z.record(z.string(), z.unknown()),
  private_metadata: z.record(z.string(), z.unknown()),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type PriceList = z.infer<typeof PriceListSchema>;

export const PriceListDetailSchema = PriceListSchema.extend({
  assignments: z.array(PriceListAssignmentSchema),
});
export type PriceListDetail = z.infer<typeof PriceListDetailSchema>;

/** Who receives a list: one customer group, one customer, or the channel audience. */
export const AssigneeRefSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('customer_group'), id: Id }),
  z.object({ type: z.literal('customer'), id: Id }),
  z.object({
    type: z.literal('channel_audience'),
    audience_scope: z.enum(PRICE_LIST_AUDIENCE_SCOPES),
  }),
]);
export type AssigneeRef = z.infer<typeof AssigneeRefSchema>;

const WritableFields = {
  name: z.string().min(1).max(100),
  code: Slug.optional(),
  description: Nullable(z.string().max(1000)),
  storefront_label: Nullable(z.string().max(64)),
  channel_id: Nullable(Id),
  type: z.enum(PRICE_LIST_TYPES).optional(),
  adjust_percent: Nullable(AdjustPercent),
  adjust_basis: z.enum(PRICE_LIST_ADJUST_BASES).optional(),
  adjust_scope: PriceListScopeSchema.optional(),
  rounding: z.enum(PRICE_LIST_ROUNDINGS).optional(),
  tier_quantity_basis: z.enum(PRICE_LIST_TIER_BASES).optional(),
  priority: z.number().int().min(-1000).max(1000).optional(),
  cap_at_base_price: z.boolean().optional(),
  allow_catalogue_promotions: z.boolean().optional(),
  promotion_policy: z.enum(PRICE_LIST_PROMOTION_POLICIES).optional(),
  allow_order_discounts: z.boolean().optional(),
  report_as_discount: z.boolean().optional(),
  compare_at_mode: z.enum(PRICE_LIST_COMPARE_AT_MODES).optional(),
  is_consumer_facing: z.boolean().optional(),
  valid_from: Nullable(z.iso.datetime({ offset: true })),
  valid_until: Nullable(z.iso.datetime({ offset: true })),
  external_reference: Nullable(z.string().min(1).max(128)),
  metadata: z.record(z.string(), z.unknown()).optional(),
  private_metadata: z.record(z.string(), z.unknown()).optional(),
};

export const priceListList = registry.define({
  name: 'price_list.list',
  surface: 'admin',
  kind: 'list',
  title: 'List price lists',
  summary:
    'Price lists by priority (highest first) and name, with entry counts, an assignment summary and the effective state (draft, scheduled, live, ended, archived). Filter by status, effective_state, channel_id, currency, type, priority, valid_from and name; `customer_group_id`, `customer_id` and `has_variant_id` narrow to lists assigned to that group or customer or holding an entry for that variant. `search` matches name and code.',
  input: listInput({
    customer_group_id: Id.optional(),
    customer_id: Id.optional(),
    has_variant_id: Id.optional(),
  }),
  output: listOutput(PriceListSchema),
  permissions: ['price_lists:read'],
  toolsets: ['pricing'],
});

export const priceListGet = registry.define({
  name: 'price_list.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a price list',
  summary:
    'One price list by id (`prl_…`), code or `ext:<external_reference>`, with its assignments.',
  input: z.object({ id: Id }),
  output: PriceListDetailSchema,
  permissions: ['price_lists:read'],
  toolsets: ['pricing'],
});

export const priceListCreate = registry.define({
  name: 'price_list.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a price list',
  summary:
    'Creates a named set of customer-specific prices in one currency, optionally bound to one channel (its currency must match: CURRENCY_MISMATCH). `override` lists price through entries; `percent_adjust` lists apply `adjust_percent` (negative = discount) to `adjust_basis` for the variants in `adjust_scope`, entries override. Starts as draft unless `activate: true`. `assignments` decides who receives it.',
  input: z.object({
    ...WritableFields,
    /** Defaults to the channel's currency; required for a list without a channel. */
    currency: Currency.optional(),
    assignments: z.array(AssigneeRefSchema).max(500).optional(),
    activate: z.boolean().optional(),
  }),
  output: PriceListDetailSchema,
  permissions: ['price_lists:write'],
  toolsets: ['pricing'],
});

export const priceListUpdate = registry.define({
  name: 'price_list.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a price list',
  summary:
    'Changes the writable fields of a price list. The currency is fixed (PRICE_LIST_CURRENCY_IMMUTABLE); the channel may change to another channel of the same currency or to none.',
  input: z.object({
    id: Id,
    ...WritableFields,
    name: WritableFields.name.optional(),
    currency: Currency.optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: PriceListDetailSchema,
  permissions: ['price_lists:write'],
  supportsExpectedVersion: true,
  toolsets: ['pricing'],
});

const transition = (verb: string, title: string, summary: string) =>
  registry.define({
    name: `price_list.${verb}`,
    surface: 'admin',
    kind: 'action',
    title,
    summary,
    input: z.object({ id: Id, expected_version: ExpectedVersionSchema.optional() }),
    output: PriceListDetailSchema,
    permissions: ['price_lists:write'],
    supportsExpectedVersion: true,
    idempotent: true,
    toolsets: ['pricing'],
  });

export const priceListActivate = transition(
  'activate',
  'Activate a price list',
  'Draft → active. The list applies while its validity window is open (scheduled before `valid_from`, ended after `valid_until`).',
);
export const priceListDeactivate = transition(
  'deactivate',
  'Deactivate a price list',
  'Active → draft: the list stops applying at once.',
);
export const priceListArchive = transition(
  'archive',
  'Archive a price list',
  'Draft or active → archived. Archived lists never apply and are kept for order history.',
);
export const priceListUnarchive = transition(
  'unarchive',
  'Unarchive a price list',
  'Archived → draft.',
);

export const priceListDelete = registry.define({
  name: 'price_list.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a price list',
  summary:
    'Permanently deletes a price list with its entries and assignments. A list used in an order is refused with DEPENDENCY: archive it instead.',
  input: z.object({ id: Id }),
  output: z.object({ ok: z.literal(true) }),
  permissions: ['price_lists:delete'],
  destructive: true,
  toolsets: ['pricing'],
});

export const priceListSetAssignments = registry.define({
  name: 'price_list.set_assignments',
  surface: 'admin',
  kind: 'action',
  title: 'Change who receives a price list',
  summary:
    'Adds and removes assignees: customer groups (`cgr_…`), customers (`cus_…`) and the channel audience (everyone incl. guests, or logged-in customers only; one per list). Adding an existing assignee is UNIQUE; removing a missing one is NOT_FOUND.',
  input: z.object({
    id: Id,
    add: z.array(AssigneeRefSchema).max(500).optional(),
    remove: z.array(AssigneeRefSchema).max(500).optional(),
  }),
  output: z.object({ assignments: z.array(PriceListAssignmentSchema) }),
  permissions: ['price_lists:write', 'customers:read'],
  toolsets: ['pricing'],
});

// ---- entries --------------------------------------------------------------------------------

export const PriceListEntrySchema = z.object({
  /** Entries have no public prefix (F12 §5.8); the natural key is target × `min_quantity`. */
  id: z.string(),
  variant_id: z.string().nullable(),
  product_id: z.string().nullable(),
  sku: z.string().nullable(),
  product_name: z.string().nullable(),
  variant_name: z.string().nullable(),
  min_quantity: z.number().int(),
  price_amount: z.string().nullable(),
  adjust_percent: z.string().nullable(),
  compare_at_amount: z.string().nullable(),
  currency: z.string(),
  /** The channel listing price in the reference channel (the list's channel or `channel_id`). */
  base_price: z.string().nullable(),
  /** The entry's unit price there: the fixed price, or the percent applied to the basis and rounded. */
  effective_price: z.string().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type PriceListEntry = z.infer<typeof PriceListEntrySchema>;

export const priceListEntryList = registry.define({
  name: 'price_list_entry.list',
  surface: 'admin',
  kind: 'list',
  title: 'List price list entries',
  summary:
    'The entries (tiers) of one price list with product and variant summary. `channel_id` picks the reference channel for `base_price` and `effective_price` (default: the list channel). Filter by variant_id, product_id, min_quantity and price_amount; `has_tiers` keeps targets with more than one tier; `search` matches SKU and product name. Sort by created_at, min_quantity or price_amount.',
  input: listInput({
    price_list_id: Id,
    channel_id: Id.optional(),
    has_tiers: z.boolean().optional(),
  }),
  output: listOutput(PriceListEntrySchema),
  permissions: ['price_lists:read'],
  http: { method: 'GET', path: '/price-list/{price_list_id}/entries' },
  toolsets: ['pricing'],
});

export const PriceListEntryInputSchema = z.object({
  variant_id: Id.optional(),
  sku: z.string().min(1).max(255).optional(),
  product_id: Id.optional(),
  min_quantity: z.number().int().min(1).max(1_000_000).optional(),
  price_amount: Nullable(Money),
  adjust_percent: Nullable(AdjustPercent),
  compare_at_amount: Nullable(Money),
});
export type PriceListEntryInput = z.infer<typeof PriceListEntryInputSchema>;

const ItemProblem = z.object({
  code: z.string(),
  field: z.string().optional(),
  message: z.string().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export const PriceListEntryResultSchema = z.object({
  index: z.number().int(),
  status: z.enum(['created', 'updated', 'unchanged', 'failed']),
  variant_id: z.string().nullable(),
  product_id: z.string().nullable(),
  min_quantity: z.number().int(),
  error: ItemProblem.nullable(),
  warnings: z.array(ItemProblem),
});

export const priceListEntryUpsert = registry.define({
  name: 'price_list_entry.upsert',
  surface: 'admin',
  kind: 'action',
  title: 'Set price list entries',
  summary:
    'Creates or replaces up to 500 entries. Each names its target by `variant_id`, `sku` or `product_id` (product entries apply to every variant; variant entries win), a `min_quantity` tier (default 1) and exactly one of `price_amount` or `adjust_percent`. Items that fail are reported and skipped; the rest are saved. A higher tier priced above a lower one is TIER_PRICE_NOT_DESCENDING (an error when `strict`, default true; else a warning).',
  input: z.object({
    price_list_id: Id,
    items: z.array(PriceListEntryInputSchema).min(1).max(500),
    strict: z.boolean().optional(),
  }),
  output: z.object({
    results: z.array(PriceListEntryResultSchema),
    created: z.number().int(),
    updated: z.number().int(),
    failed: z.number().int(),
  }),
  permissions: ['price_lists:write'],
  bulk: true,
  http: { method: 'POST', path: '/price-list/{price_list_id}/entries' },
  toolsets: ['pricing'],
});

export const priceListEntryDelete = registry.define({
  name: 'price_list_entry.delete',
  surface: 'admin',
  kind: 'action',
  title: 'Delete price list entries',
  summary:
    'Deletes entries by natural key (`variant_id` | `sku` | `product_id`, and `min_quantity`; without it every tier of the target), or every entry of the variants in `all_for_variants`.',
  input: z.object({
    price_list_id: Id,
    items: z
      .array(
        z.object({
          variant_id: Id.optional(),
          sku: z.string().min(1).max(255).optional(),
          product_id: Id.optional(),
          min_quantity: z.number().int().min(1).max(1_000_000).optional(),
        }),
      )
      .max(500)
      .optional(),
    all_for_variants: z.array(Id).max(500).optional(),
  }),
  output: z.object({ deleted: z.number().int() }),
  permissions: ['price_lists:write'],
  destructive: true,
  bulk: true,
  http: { method: 'POST', path: '/price-list/{price_list_id}/entries/delete' },
  toolsets: ['pricing'],
});

// ---- resolution -----------------------------------------------------------------------------

export const PRICE_SOURCES = ['channel_listing', 'price_list'] as const;

export const PriceResolutionSchema = z.object({
  variant_id: z.string(),
  /** False when the variant has no price in the channel (`reason = NO_CHANNEL_PRICE`). */
  available: z.boolean(),
  reason: z.enum(['NO_CHANNEL_PRICE']).nullable(),
  currency: z.string().nullable(),
  /** Pipeline step 1 (01 §6.3): what later steps start from. */
  base_unit_price: z.string().nullable(),
  /** The list price; equals `base_unit_price` unless `report_as_discount`. */
  list_unit_price: z.string().nullable(),
  /** The F07 channel listing price. */
  listing_price: z.string().nullable(),
  source: z.enum(PRICE_SOURCES),
  price_list_id: z.string().nullable(),
  /**
   * `storefront_label ?? name` of the winning list: the name of the `source = price_list` discount
   * when `report_as_discount` (§8.6.4, F12.9).
   */
  price_list_name: z.string().nullable(),
  entry_id: z.string().nullable(),
  tier_min_quantity: z.number().int().nullable(),
  capped: z.boolean(),
  report_as_discount: z.boolean(),
  compare_at: z.string().nullable(),
  promotion_policy: z.enum(PRICE_LIST_PROMOTION_POLICIES).nullable(),
  allow_catalogue_promotions: z.boolean(),
  allow_order_discounts: z.boolean(),
  /** The next cheaper tier of the winning list ("buy N more to save"). */
  next_tier: z.object({ min_quantity: z.number().int(), unit_price: z.string() }).nullable(),
});
export type PriceResolution = z.infer<typeof PriceResolutionSchema>;

const CartLines = z
  .array(z.object({ variant_id: Id, quantity: z.number().int().min(1).max(1_000_000) }))
  .max(500);

export const priceResolve = registry.define({
  name: 'price.resolve',
  surface: 'admin',
  kind: 'read_action',
  title: 'Resolve base prices',
  summary:
    "Pipeline step 1 for up to 500 variants in one channel: the customer's price-list price for `quantity` (tiers, priority, cap at the channel price, percent adjustments and rounding), else the channel listing price. Guests (no `customer_id`) only match lists assigned to everyone in the channel. `cart_lines` lets product-basis tiers count every variant of a product. Internal service of F15/F18/F07, exposed read-only for debugging.",
  input: z.object({
    channel_id: Id,
    variant_ids: z.array(Id).min(1).max(500),
    customer_id: Id.optional(),
    quantity: z.number().int().min(1).max(1_000_000).optional(),
    cart_lines: CartLines.optional(),
    at: z.iso.datetime({ offset: true }).optional(),
  }),
  output: z.object({ items: z.array(PriceResolutionSchema) }),
  permissions: ['price_lists:read'],
  http: { method: 'POST', path: '/price/resolve' },
  toolsets: ['pricing'],
});

export const PriceExplainConsideredSchema = z.object({
  price_list: z.object({
    id: z.string(),
    name: z.string(),
    code: z.string(),
    priority: z.number().int(),
    effective_state: z.enum(PRICE_LIST_EFFECTIVE_STATES),
  }),
  matched_by: z.enum(['customer', 'customer_group', 'channel_audience']).nullable(),
  entry: z
    .object({
      id: z.string(),
      min_quantity: z.number().int(),
      price_amount: z.string().nullable(),
      adjust_percent: z.string().nullable(),
      level: z.enum(['variant', 'product']),
    })
    .nullable(),
  computed: z.string().nullable(),
  capped: z.boolean(),
  winner: z.boolean(),
  excluded_reason: z.enum(PRICE_LIST_EXCLUSION_REASONS).nullable(),
});

export const priceExplain = registry.define({
  name: 'price.explain',
  surface: 'admin',
  kind: 'read_action',
  title: 'Explain a price',
  summary:
    "Why a customer (or a guest) pays what they pay for one variant × quantity in a channel: the resolved price, every price list that was considered with how it matched, the entry and computed price, whether it was capped, and why the others were not used. Recommended for support questions ('why does customer X see 79.99?').",
  input: z.object({
    variant_id: Id,
    channel_id: Id,
    customer_id: Id.optional(),
    quantity: z.number().int().min(1).max(1_000_000).optional(),
    cart_lines: CartLines.optional(),
    at: z.iso.datetime({ offset: true }).optional(),
  }),
  output: z.object({
    result: PriceResolutionSchema,
    considered: z.array(PriceExplainConsideredSchema),
    promotion_interplay: z.object({
      policy: z.enum(PRICE_LIST_PROMOTION_POLICIES).nullable(),
      catalogue_promotions: z.enum(['not_applied', 'stacked', 'best_of', 'applied']),
      order_discounts: z.boolean(),
    }),
  }),
  permissions: ['price_lists:read'],
  http: { method: 'POST', path: '/price/explain' },
  toolsets: ['pricing'],
});

// ---- F12.8: duplicate, CSV import/export, bulk adjust ------------------------------------------

export const priceListDuplicate = registry.define({
  name: 'price_list.duplicate',
  surface: 'admin',
  kind: 'action',
  title: 'Duplicate a price list',
  summary:
    'Copies a list as a new draft with a new name (and code). `copy_entries` (default true) copies every entry, optionally moved by `adjust_entries_percent` (fixed prices only, rounded to the currency); `copy_assignments` (default false) copies who receives it.',
  input: z.object({
    id: Id,
    name: z.string().min(1).max(100),
    code: Slug.optional(),
    copy_entries: z.boolean().optional(),
    copy_assignments: z.boolean().optional(),
    adjust_entries_percent: AdjustPercent.optional(),
  }),
  output: PriceListDetailSchema,
  permissions: ['price_lists:write'],
  toolsets: ['pricing'],
});

/** The CSV header of import and export (F12 §9.5). */
export const PRICE_LIST_CSV_COLUMNS = [
  'price_list_code',
  'sku',
  'product_external_reference',
  'min_quantity',
  'price',
  'adjust_percent',
  'compare_at',
] as const;

const RowProblem = z.object({
  /** The 1-based line of the file (the header is line 1). */
  row: z.number().int(),
  code: z.string(),
  field: z.string().optional(),
  message: z.string().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export const priceListImportEntries = registry.define({
  name: 'price_list.import_entries',
  surface: 'admin',
  kind: 'action',
  title: 'Import price list entries',
  summary:
    'Imports entries from CSV text (`price_list_code,sku,product_external_reference,min_quantity,price,adjust_percent,compare_at`; one of `sku` or `product_external_reference`, `price` xor `adjust_percent`). `mode: upsert` (default) adds and replaces rows by natural key; `replace` also deletes the entries that are not in the file, only when every row is valid. Rows that fail are reported by line and skipped (`strict` default true makes tier order errors). `dry_run` validates without writing. Up to 50 000 rows per call.',
  input: z.object({
    id: Id,
    content: z.string().min(1).max(1_000_000),
    mode: z.enum(['upsert', 'replace']).optional(),
    strict: z.boolean().optional(),
    dry_run: z.boolean().optional(),
  }),
  output: z.object({
    rows: z.number().int(),
    created: z.number().int(),
    updated: z.number().int(),
    unchanged: z.number().int(),
    deleted: z.number().int(),
    failed: z.number().int(),
    dry_run: z.boolean(),
    /** The first 1 000 row errors and warnings. */
    errors: z.array(RowProblem),
    warnings: z.array(RowProblem),
  }),
  permissions: ['price_lists:write', 'imports:run'],
  bulk: true,
  toolsets: ['pricing'],
});

export const priceListExportEntries = registry.define({
  name: 'price_list.export_entries',
  surface: 'admin',
  kind: 'read_action',
  title: 'Export price list entries',
  summary:
    'The entries of one list as CSV in the import format (variant entries by SKU, product entries by external reference), ordered by product, variant and tier.',
  input: z.object({ id: Id, format: z.enum(['csv']).optional() }),
  output: z.object({
    filename: z.string(),
    content_type: z.literal('text/csv'),
    rows: z.number().int(),
    content: z.string(),
  }),
  permissions: ['price_lists:read', 'exports:run'],
  toolsets: ['pricing'],
});

export const priceListBulkAdjust = registry.define({
  name: 'price_list.bulk_adjust',
  surface: 'admin',
  kind: 'action',
  title: 'Adjust price list prices',
  summary:
    'Moves the fixed prices of a list by `percent` (negative = cheaper), for every entry or those of `variant_ids` / `product_ids`, rounded to the currency and then by `rounding` (default none). `dry_run` (default true) returns the preview without writing; percent entries are left as they are (`skipped`).',
  input: z.object({
    id: Id,
    percent: AdjustPercent,
    variant_ids: IdList.optional(),
    product_ids: IdList.optional(),
    rounding: z.enum(PRICE_LIST_ROUNDINGS).optional(),
    dry_run: z.boolean().optional(),
  }),
  output: z.object({
    affected: z.number().int(),
    skipped: z.number().int(),
    applied: z.boolean(),
    /** The first 500 changes. */
    items: z.array(
      z.object({
        variant_id: z.string().nullable(),
        product_id: z.string().nullable(),
        min_quantity: z.number().int(),
        price_amount: z.string(),
        new_price_amount: z.string(),
      }),
    ),
  }),
  permissions: ['price_lists:write'],
  toolsets: ['pricing'],
});

// ---- events ---------------------------------------------------------------------------------

const EVENT = {
  emitterModule: 'F12',
  requiredPermission: 'price_lists:read',
};

const PriceListEventData = z.object({
  price_list: PriceListSchema,
});
const sampleList: PriceList = {
  id: 'prl_2KqX7mQ2nWc9RtYb1KzLpE',
  name: 'Wholesale A',
  code: 'wholesale-a',
  description: null,
  storefront_label: 'Wholesale price',
  channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpF',
  currency: 'EUR',
  type: 'percent_adjust',
  adjust_percent: '-30.0000',
  adjust_basis: 'price',
  adjust_scope: { all: true },
  rounding: 'up_to_99',
  tier_quantity_basis: 'variant',
  priority: 10,
  cap_at_base_price: true,
  allow_catalogue_promotions: false,
  promotion_policy: 'exclusive',
  allow_order_discounts: true,
  report_as_discount: false,
  compare_at_mode: 'base_price',
  is_consumer_facing: false,
  valid_from: null,
  valid_until: null,
  status: 'active',
  effective_state: 'live',
  entry_count: 2,
  assignment_summary: { customer_groups: 1, customers: 0, channel_audience: null },
  external_reference: null,
  version: 1,
  metadata: {},
  private_metadata: {},
  created_at: '2026-11-01T10:00:00.000Z',
  updated_at: '2026-11-01T10:00:00.000Z',
};

export const priceListCreated = eventRegistry.define({
  type: 'price_list.created',
  ...EVENT,
  subjectType: 'price_list',
  description: 'A price list was created (also by duplicate).',
  data: PriceListEventData,
  sample: { price_list: sampleList },
});

export const priceListUpdated = eventRegistry.define({
  type: 'price_list.updated',
  ...EVENT,
  subjectType: 'price_list',
  description:
    'A price list changed: its fields or its status (activate, deactivate, archive, unarchive). `changes` lists the fields.',
  data: PriceListEventData,
  sample: { price_list: sampleList },
});

export const priceListDeleted = eventRegistry.define({
  type: 'price_list.deleted',
  ...EVENT,
  subjectType: 'price_list',
  description: 'A price list was deleted with its entries and assignments.',
  data: z.object({ id: z.string(), code: z.string(), name: z.string() }),
  sample: { id: sampleList.id, code: sampleList.code, name: sampleList.name },
});

const BoundaryData = z.object({
  price_list_id: z.string(),
  effective_state: z.enum(PRICE_LIST_EFFECTIVE_STATES),
});

export const priceListActivated = eventRegistry.define({
  type: 'price_list.activated',
  ...EVENT,
  subjectType: 'price_list',
  description:
    'A price list became live: activated inside its validity window, or its `valid_from` was reached (scheduler, ≤ 1 min). Price caches are invalidated.',
  data: BoundaryData,
  sample: { price_list_id: sampleList.id, effective_state: 'live' },
});

export const priceListExpired = eventRegistry.define({
  type: 'price_list.expired',
  ...EVENT,
  subjectType: 'price_list',
  description: 'A live price list reached its `valid_until` and stopped applying (scheduler).',
  data: BoundaryData,
  sample: { price_list_id: sampleList.id, effective_state: 'ended' },
});

export const priceListEntriesChanged = eventRegistry.define({
  type: 'price_list.entries_changed',
  ...EVENT,
  subjectType: 'price_list',
  description:
    'Entries of a price list were created, changed or deleted by one request: counts and the first 100 affected variant ids.',
  data: z.object({
    price_list_id: z.string(),
    upserted: z.number().int(),
    deleted: z.number().int(),
    variant_ids: z.array(z.string()),
    product_ids: z.array(z.string()),
    truncated: z.boolean(),
  }),
  sample: {
    price_list_id: sampleList.id,
    upserted: 2,
    deleted: 0,
    variant_ids: ['var_2KqX7mQ2nWc9RtYb1KzLpG'],
    product_ids: [],
    truncated: false,
  },
});

const AssigneeEventRef = z.object({
  type: z.enum(['customer_group', 'customer', 'channel_audience']),
  id: z.string().nullable(),
  audience_scope: z.enum(PRICE_LIST_AUDIENCE_SCOPES).nullable(),
});

export const priceListAssignmentChanged = eventRegistry.define({
  type: 'price_list.assignment_changed',
  ...EVENT,
  subjectType: 'price_list',
  description: 'Assignees were added to or removed from a price list.',
  data: z.object({
    price_list_id: z.string(),
    added: z.array(AssigneeEventRef),
    removed: z.array(AssigneeEventRef),
  }),
  sample: {
    price_list_id: sampleList.id,
    added: [{ type: 'customer_group', id: 'cgr_2KqX7mQ2nWc9RtYb1KzLpH', audience_scope: null }],
    removed: [],
  },
});
