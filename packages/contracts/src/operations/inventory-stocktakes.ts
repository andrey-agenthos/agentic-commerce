// F10 §5.12, §5.13, §7.2, §8.10, §9.4 stocktakes (slice F10.10): counting sessions whose variances are
// posted as `stocktake` movements, with their events (§10.1). Handlers:
// apps/api/src/inventory/stocktakes.handlers.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

const Reference = z.string().min(1).max(300);
export const MAX_STOCKTAKE_LINES = 50_000;
export const MAX_COUNTS = 500;
export const STOCKTAKE_STATUS_VALUES = [
  'draft',
  'counting',
  'review',
  'completed',
  'cancelled',
] as const;
export const STOCKTAKE_LINE_STATUS_VALUES = [
  'pending',
  'counted',
  'recount_requested',
  'accepted',
  'skipped',
] as const;

/** §5.12.1; `category_ids`, `brand_ids` and `abc_class` arrive with their modules. */
export const StocktakeScopeSchema = z.object({
  type: z.enum(['full', 'partial']),
  bin_prefixes: z.array(z.string().min(1).max(64)).max(50).optional(),
  variant_ids: z.array(Reference).max(100).optional(),
  product_type_ids: z.array(Reference).max(100).optional(),
  only_with_movements_since: z.iso.datetime({ offset: true }).nullable().optional(),
});

export const StocktakeLineSchema = z.object({
  id: z.string(),
  variant_id: z.string(),
  sku: z.string().nullable(),
  /** Product and variant name. */
  name: z.string(),
  bin_location: z.string().nullable(),
  /** Null for a blind count when the caller lacks `inventory:stocktake_approve`. */
  expected_quantity: z.number().int().nullable(),
  counted_quantity: z.number().int().nullable(),
  counted_at: z.string().nullable(),
  system_quantity_at_count: z.number().int().nullable(),
  adjustment_quantity: z.number().int().nullable(),
  status: z.enum(STOCKTAKE_LINE_STATUS_VALUES),
  is_added: z.boolean(),
  note: z.string().nullable(),
});

export const StocktakeSchema = z.object({
  id: z.string(),
  number: z.string(),
  name: z.string(),
  warehouse_id: z.string(),
  status: z.enum(STOCKTAKE_STATUS_VALUES),
  scope: StocktakeScopeSchema,
  is_blind: z.boolean(),
  include_zero_stock: z.boolean(),
  snapshot_at: z.string().nullable(),
  started_at: z.string().nullable(),
  submitted_at: z.string().nullable(),
  completed_at: z.string().nullable(),
  cancelled_at: z.string().nullable(),
  note: z.string().nullable(),
  line_count: z.number().int(),
  counted_line_count: z.number().int(),
  variance_units_net: z.number().int().nullable(),
  variance_units_abs: z.number().int().nullable(),
  version: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Stocktake = z.infer<typeof StocktakeSchema>;

export const StocktakeDetailSchema = StocktakeSchema.extend({
  lines: z.array(StocktakeLineSchema),
});
export type StocktakeDetail = z.infer<typeof StocktakeDetailSchema>;

export const stocktakeList = registry.define({
  name: 'stocktake.list',
  surface: 'admin',
  kind: 'list',
  title: 'List stocktakes',
  summary:
    'Counting sessions, newest first. Narrow with `warehouse_id` and `status`; `filter` takes status, warehouse_id, created_at, started_at and completed_at; `search` matches the number and the name.',
  input: listInput({
    warehouse_id: Reference.optional(),
    status: z.enum(STOCKTAKE_STATUS_VALUES).optional(),
  }),
  output: listOutput(StocktakeSchema),
  permissions: ['inventory:read'],
});

export const stocktakeGet = registry.define({
  name: 'stocktake.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a stocktake',
  summary:
    'A stocktake with its lines (by bin, then variant). In a blind count the expected quantities are hidden from callers without `inventory:stocktake_approve`. `id` is the public id or the number.',
  input: z.object({ id: Reference }),
  output: StocktakeDetailSchema,
  permissions: ['inventory:read'],
});

const Writable = {
  name: z.string().min(1).max(200),
  is_blind: z.boolean().optional(),
  include_zero_stock: z.boolean().optional(),
  note: z.string().max(2000).nullable().optional(),
};

export const stocktakeCreate = registry.define({
  name: 'stocktake.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a stocktake',
  summary:
    'A draft counting session for one warehouse: everything (`scope.type = full`) or the union of bin prefixes, variants and product types (`partial`). Lines are snapshotted on start.',
  input: z.object({
    warehouse_id: Reference,
    scope: StocktakeScopeSchema.optional(),
    ...Writable,
  }),
  output: StocktakeSchema.extend({ estimated_line_count: z.number().int() }),
  permissions: ['inventory:stocktake'],
});

export const stocktakeUpdate = registry.define({
  name: 'stocktake.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a draft stocktake',
  summary: 'Changes the name, scope and options of a stocktake that has not started.',
  input: z.object({
    id: Reference,
    scope: StocktakeScopeSchema.optional(),
    ...Writable,
    name: Writable.name.optional(),
  }),
  output: StocktakeSchema,
  permissions: ['inventory:stocktake'],
});

export const stocktakeStart = registry.define({
  name: 'stocktake.start',
  surface: 'admin',
  kind: 'action',
  title: 'Start counting',
  summary:
    'Snapshots the stock rows of the scope with their on-hand quantity. STOCKTAKE_SCOPE_CONFLICT when another open stocktake of the warehouse counts one of them (BR-F10-62); STOCKTAKE_EMPTY when the scope is empty.',
  input: z.object({ id: Reference }),
  output: StocktakeSchema,
  permissions: ['inventory:stocktake'],
});

export const stocktakeRecordCounts = registry.define({
  name: 'stocktake.record_counts',
  surface: 'admin',
  kind: 'action',
  title: 'Record counts',
  summary:
    'Sets (`mode: set`, default) or adds to (`mode: add`, for scanning) the counted quantity of lines found by variant id or SKU. A variant outside the stocktake is NOT_IN_SCOPE unless `add_if_missing`, which adds a line.',
  input: z.object({
    id: Reference,
    counts: z
      .array(
        z.object({
          variant_id: Reference.optional(),
          sku: z.string().min(1).max(255).optional(),
          counted_quantity: z.number().int().min(0).max(1_000_000_000),
          mode: z.enum(['set', 'add']).optional(),
          note: z.string().max(500).optional(),
        }),
      )
      .min(1)
      .max(MAX_COUNTS),
    add_if_missing: z.boolean().optional(),
  }),
  output: StocktakeDetailSchema,
  permissions: ['inventory:stocktake'],
});

export const stocktakeRequestRecount = registry.define({
  name: 'stocktake.request_recount',
  surface: 'admin',
  kind: 'action',
  title: 'Request a recount',
  summary: 'Marks counted lines for counting again; their previous count is kept in the history.',
  input: z.object({ id: Reference, line_ids: z.array(Reference).min(1).max(MAX_COUNTS) }),
  output: StocktakeDetailSchema,
  permissions: ['inventory:stocktake_approve'],
});

export const stocktakeSubmit = registry.define({
  name: 'stocktake.submit',
  surface: 'admin',
  kind: 'action',
  title: 'Submit for review',
  summary: 'Ends counting; at least one line must be counted (NOTHING_COUNTED).',
  input: z.object({ id: Reference }),
  output: StocktakeSchema,
  permissions: ['inventory:stocktake'],
});

export const stocktakeReopen = registry.define({
  name: 'stocktake.reopen',
  surface: 'admin',
  kind: 'action',
  title: 'Reopen counting',
  summary: 'Returns a stocktake in review to counting.',
  input: z.object({ id: Reference }),
  output: StocktakeSchema,
  permissions: ['inventory:stocktake_approve'],
});

export const stocktakePreviewVariances = registry.define({
  name: 'stocktake.preview_variances',
  surface: 'admin',
  kind: 'read_action',
  title: 'Preview the variances',
  summary:
    'What completing would post now: per counted line the system quantity at the time of its count (the snapshot plus the movements since, §8.10) and the adjustment.',
  input: z.object({ id: Reference }),
  output: StocktakeDetailSchema,
  permissions: ['inventory:stocktake_approve'],
});

export const stocktakeComplete = registry.define({
  name: 'stocktake.complete',
  surface: 'admin',
  kind: 'action',
  title: 'Complete a stocktake',
  summary:
    'Posts the variances as `stocktake` movements with the reason `count_correction` (one batch). Pending lines need `uncounted_policy`: `skip` leaves them, `zero` counts them as zero (BR-F10-64), else PENDING_LINES.',
  input: z.object({ id: Reference, uncounted_policy: z.enum(['skip', 'zero']).optional() }),
  output: StocktakeDetailSchema.extend({ batch_id: z.string() }),
  destructive: true,
  permissions: ['inventory:stocktake_approve'],
});

export const stocktakeCancel = registry.define({
  name: 'stocktake.cancel',
  surface: 'admin',
  kind: 'action',
  title: 'Cancel a stocktake',
  summary: 'Discards a stocktake that is not completed; nothing is posted.',
  input: z.object({ id: Reference }),
  output: StocktakeSchema,
  permissions: ['inventory:stocktake'],
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

const StocktakeEventData = z.object({
  id: z.string(),
  number: z.string(),
  name: z.string(),
  warehouse_id: z.string(),
  status: z.enum(STOCKTAKE_STATUS_VALUES),
  line_count: z.number().int(),
  counted_line_count: z.number().int(),
  variance_units_net: z.number().int().nullable(),
  variance_units_abs: z.number().int().nullable(),
});
const SAMPLE = {
  id: 'stc_2KqX7mQ2nWc9RtYb1KzLpE',
  number: 'ST-00001',
  name: 'Aisle A weekly count',
  warehouse_id: 'wh_2KqX7mQ2nWc9RtYb1KzLpE',
  status: 'counting' as const,
  line_count: 120,
  counted_line_count: 0,
  variance_units_net: null,
  variance_units_abs: null,
};

function stocktakeEvent(verb: string, description: string) {
  return eventRegistry.define({
    type: `inventory.stocktake.${verb}`,
    emitterModule: 'F10',
    subjectType: 'stocktake',
    description,
    data: StocktakeEventData,
    sample: SAMPLE,
    requiredPermission: 'inventory:read',
  });
}

export const inventoryStocktakeCreated = stocktakeEvent('created', 'A stocktake was created.');
export const inventoryStocktakeStarted = stocktakeEvent(
  'started',
  'Counting started; the lines were snapshotted.',
);
export const inventoryStocktakeSubmitted = stocktakeEvent(
  'submitted',
  'Counting ended; the stocktake awaits review.',
);
export const inventoryStocktakeCompleted = stocktakeEvent(
  'completed',
  'The variances of a stocktake were posted to stock.',
);
export const inventoryStocktakeCancelled = stocktakeEvent(
  'cancelled',
  'A stocktake was cancelled without posting.',
);
