// F10 §9.3, §9.4, §9.6 channel assignment and settings (F10.2), stock, the movement ledger and
// adjustment reasons (F10.3), with their events (§10.1). Handlers: apps/api/src/inventory.
// Reservations, allocations, transfers, stocktakes and the availability engine add theirs later.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const MAX_ADJUST_ITEMS = 100;
export const MAX_CHANNEL_WAREHOUSES = 200;
export const ALLOCATION_STRATEGY_VALUES = [
  'prioritize_sorting_order',
  'prioritize_high_stock',
] as const;
export const ALLOCATE_ON_VALUES = ['order_created', 'payment'] as const;
export const BACKORDER_POLICY_VALUES = ['disallow', 'allow', 'allow_with_limit'] as const;
export const STOCK_DISPLAY_MODE_VALUES = ['exact', 'low_stock_hint', 'in_out_only'] as const;
export const AVAILABILITY_SCOPE_VALUES = ['channel', 'channel_and_destination'] as const;
export const ADJUSTMENT_REASON_KIND_VALUES = [
  'receipt',
  'damage',
  'loss',
  'found',
  'correction',
  'return_to_supplier',
  'internal_use',
  'sample',
  'expired',
  'other',
] as const;
export const ADJUSTMENT_DIRECTION_VALUES = ['increase', 'decrease', 'both'] as const;
export const MOVEMENT_REASON_VALUES = [
  'initial_stock',
  'adjustment',
  'stocktake',
  'import',
  'external_sync',
  'allocation',
  'allocation_release',
  'fulfillment',
  'fulfillment_cancel',
  'return_restock',
  'transfer_out',
  'transfer_in_transit',
  'transfer_in',
  'transfer_loss',
  'transfer_cancel',
  'preorder_conversion',
  'order_import',
  'correction',
] as const;
export const STOCK_STATUS_VALUES = [
  'in_stock',
  'low',
  'out',
  'negative',
  'backordered',
  'over_reorder',
] as const;

const Json = z.record(z.string(), z.unknown());
const Reference = z.string().min(1).max(300);
const Timestamp = z.iso.datetime();
const OptionalBoolean = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((value) => value === true || value === 'true')
  .optional();

// ---------------------------------------------------------------------------------------------
// Channel assignment (F10.2)

export const ChannelWarehouseEntrySchema = z.object({
  warehouse: z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    is_active: z.boolean(),
    is_private: z.boolean(),
    is_shipping_enabled: z.boolean(),
    click_and_collect_option: z.enum(['disabled', 'local_stock', 'all_warehouses']),
  }),
  sort: z.number().int(),
});
export type ChannelWarehouseEntry = z.infer<typeof ChannelWarehouseEntrySchema>;

export const ChannelWarehouseListSchema = z.object({
  channel_id: z.string(),
  items: z.array(ChannelWarehouseEntrySchema),
  /** `INACTIVE_WAREHOUSE` for an inactive warehouse that was assigned (allowed, but warned). */
  warnings: z.array(z.object({ code: z.string(), warehouse_id: z.string() })).default([]),
});
export type ChannelWarehouseList = z.infer<typeof ChannelWarehouseListSchema>;

export const channelWarehouseList = registry.define({
  name: 'channel_warehouse.list',
  surface: 'admin',
  kind: 'read_action',
  title: 'List the warehouses of a channel',
  summary:
    'The warehouses serving a channel in allocation priority (`sort` 0 is first). Warehouses are not channel-scoped objects; channel-restricted callers see every warehouse.',
  input: z.object({ channel_id: Reference }),
  output: ChannelWarehouseListSchema,
  permissions: ['warehouses:read'],
  http: { method: 'GET', path: '/channel-warehouse' },
});

export const channelWarehouseAssign = registry.define({
  name: 'channel_warehouse.assign',
  surface: 'admin',
  kind: 'action',
  title: 'Assign warehouses to a channel',
  summary:
    'Appends warehouses to the channel (or inserts them at `position`, shifting the rest). Assigned warehouses stay assigned; an inactive warehouse is allowed and reported in `warnings`. A channel holds at most 200 warehouses.',
  input: z.object({
    channel_id: Reference,
    warehouse_ids: z.array(Reference).min(1).max(MAX_CHANNEL_WAREHOUSES),
    position: z.number().int().min(0).optional(),
  }),
  output: ChannelWarehouseListSchema,
  permissions: ['channels:write', 'warehouses:write'],
  idempotent: true,
});

export const channelWarehouseUnassign = registry.define({
  name: 'channel_warehouse.unassign',
  surface: 'admin',
  kind: 'action',
  title: 'Remove warehouses from a channel',
  summary:
    'Removes warehouses from the channel and closes the gaps in the order. Allocations of existing orders are unaffected (BR-F10-10).',
  input: z.object({
    channel_id: Reference,
    warehouse_ids: z.array(Reference).min(1).max(MAX_CHANNEL_WAREHOUSES),
  }),
  output: ChannelWarehouseListSchema,
  permissions: ['channels:write'],
  idempotent: true,
});

export const channelWarehouseReorder = registry.define({
  name: 'channel_warehouse.reorder',
  surface: 'admin',
  kind: 'action',
  title: 'Reorder the warehouses of a channel',
  summary:
    'Sets the allocation priority: `warehouse_ids` is the full list in the new order and must equal the assigned set (INVALID otherwise).',
  input: z.object({
    channel_id: Reference,
    warehouse_ids: z.array(Reference).min(1).max(MAX_CHANNEL_WAREHOUSES),
  }),
  output: ChannelWarehouseListSchema,
  permissions: ['channels:write'],
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// Channel inventory settings (F10.2)

export const ChannelInventorySettingsSchema = z.object({
  channel_id: z.string(),
  allocation_strategy: z.enum(ALLOCATION_STRATEGY_VALUES),
  allocate_on: z.enum(ALLOCATE_ON_VALUES),
  split_allocation_allowed: z.boolean(),
  prefer_single_warehouse_per_order: z.boolean(),
  reservation_enabled: z.boolean(),
  reservation_ttl_minutes: z.number().int(),
  reservation_authenticated_enabled: z.boolean(),
  reservation_ttl_authenticated_minutes: z.number().int().nullable(),
  reserve_preorders: z.boolean(),
  backorder_policy: z.enum(BACKORDER_POLICY_VALUES),
  backorder_limit_default: z.number().int().nullable(),
  stock_display_mode: z.enum(STOCK_DISPLAY_MODE_VALUES),
  low_stock_threshold_default: z.number().int(),
  availability_scope: z.enum(AVAILABILITY_SCOPE_VALUES),
  availability_event_debounce_seconds: z.number().int(),
  stock_notifications_enabled: z.boolean(),
  stock_notification_batch_ratio: z.number(),
  stock_notification_max_batch: z.number().int(),
  stock_notification_expiry_days: z.number().int(),
  stock_notification_cooldown_minutes: z.number().int(),
  version: z.number().int(),
  updated_at: Timestamp,
});
export type ChannelInventorySettings = z.infer<typeof ChannelInventorySettingsSchema>;

const SettingsWritable = {
  allocation_strategy: z.enum(ALLOCATION_STRATEGY_VALUES),
  allocate_on: z.enum(ALLOCATE_ON_VALUES),
  split_allocation_allowed: z.boolean(),
  prefer_single_warehouse_per_order: z.boolean(),
  reservation_enabled: z.boolean(),
  reservation_ttl_minutes: z.number().int().min(1).max(1440),
  reservation_authenticated_enabled: z.boolean(),
  reservation_ttl_authenticated_minutes: z.number().int().min(1).max(1440).nullable(),
  reserve_preorders: z.boolean(),
  backorder_policy: z.enum(BACKORDER_POLICY_VALUES),
  backorder_limit_default: z.number().int().min(1).nullable(),
  stock_display_mode: z.enum(STOCK_DISPLAY_MODE_VALUES),
  low_stock_threshold_default: z.number().int().min(0).max(100_000),
  availability_scope: z.enum(AVAILABILITY_SCOPE_VALUES),
  availability_event_debounce_seconds: z.number().int().min(0).max(86_400),
  stock_notifications_enabled: z.boolean(),
  stock_notification_batch_ratio: z.number().min(0.1).max(1000),
  stock_notification_max_batch: z.number().int().min(1).max(10_000),
  stock_notification_expiry_days: z.number().int().min(1).max(365),
  stock_notification_cooldown_minutes: z.number().int().min(0).max(10_080),
};
export const CHANNEL_INVENTORY_SETTINGS_FIELDS = Object.keys(SettingsWritable);

export const channelInventorySettingsGet = registry.define({
  name: 'channel_inventory_settings.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get the inventory settings of a channel',
  summary:
    'Allocation, reservation, backorder, storefront stock display and notify-me policy of one channel.',
  input: z.object({ channel_id: Reference }),
  output: ChannelInventorySettingsSchema,
  permissions: ['channels:read'],
  http: { method: 'GET', path: '/channel-inventory-settings/{channel_id}' },
});

export const channelInventorySettingsUpdate = registry.define({
  name: 'channel_inventory_settings.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update the inventory settings of a channel',
  summary:
    'Changes any of the settings; omitted fields stay. `allow_with_limit` needs `backorder_limit_default` ≥ 1 (BR-F10-13). Allocation changes affect only future allocations. `expected_version` guards against concurrent edits.',
  input: z.object({
    channel_id: Reference,
    ...Object.fromEntries(
      Object.entries(SettingsWritable).map(([key, schema]) => [key, schema.optional()]),
    ),
  } as { channel_id: typeof Reference } & {
    [K in keyof typeof SettingsWritable]: z.ZodOptional<(typeof SettingsWritable)[K]>;
  }),
  output: ChannelInventorySettingsSchema,
  permissions: ['inventory:settings'],
  http: { method: 'PATCH', path: '/channel-inventory-settings/{channel_id}' },
});

// ---------------------------------------------------------------------------------------------
// Adjustment reasons (F10.3, §5.11, §9.6)

export const AdjustmentReasonSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  kind: z.enum(ADJUSTMENT_REASON_KIND_VALUES),
  direction: z.enum(ADJUSTMENT_DIRECTION_VALUES),
  requires_note: z.boolean(),
  captures_unit_cost: z.boolean(),
  is_system: z.boolean(),
  is_active: z.boolean(),
  sort: z.number().int(),
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type AdjustmentReason = z.infer<typeof AdjustmentReasonSchema>;

export const inventoryAdjustmentReasonList = registry.define({
  name: 'inventory_adjustment_reason.list',
  surface: 'admin',
  kind: 'list',
  title: 'List inventory adjustment reasons',
  summary:
    'Reasons for stock adjustments in display order. The ten built-in reasons are seeded in every environment. `filter` takes is_active, kind, direction, code.',
  input: listInput(),
  output: listOutput(AdjustmentReasonSchema),
  permissions: ['inventory:read'],
});

const ReasonWritable = {
  name: z.string().min(1).max(100),
  description: z.string().max(500).nullable().optional(),
  requires_note: z.boolean().optional(),
  sort: z.number().int().min(0).max(100_000).optional(),
};

export const inventoryAdjustmentReasonCreate = registry.define({
  name: 'inventory_adjustment_reason.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create an inventory adjustment reason',
  summary:
    'A custom reason with a stable lowercase `code`, a reporting `kind` and the allowed `direction` of the change.',
  input: z.object({
    code: z.string().min(2).max(64),
    kind: z.enum(ADJUSTMENT_REASON_KIND_VALUES).optional(),
    direction: z.enum(ADJUSTMENT_DIRECTION_VALUES).optional(),
    captures_unit_cost: z.boolean().optional(),
    ...ReasonWritable,
  }),
  output: AdjustmentReasonSchema,
  permissions: ['inventory:settings'],
});

export const inventoryAdjustmentReasonUpdate = registry.define({
  name: 'inventory_adjustment_reason.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update an inventory adjustment reason',
  summary:
    'Built-in reasons only accept name, description, sort, requires_note and is_active (SYSTEM_REASON_IMMUTABLE otherwise); `code` never changes.',
  input: z.object({
    id: Reference,
    name: ReasonWritable.name.optional(),
    description: ReasonWritable.description,
    requires_note: ReasonWritable.requires_note,
    sort: ReasonWritable.sort,
    is_active: z.boolean().optional(),
    kind: z.enum(ADJUSTMENT_REASON_KIND_VALUES).optional(),
    direction: z.enum(ADJUSTMENT_DIRECTION_VALUES).optional(),
    captures_unit_cost: z.boolean().optional(),
  }),
  output: AdjustmentReasonSchema,
  permissions: ['inventory:settings'],
});

export const inventoryAdjustmentReasonDelete = registry.define({
  name: 'inventory_adjustment_reason.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete an inventory adjustment reason',
  summary:
    'Deletes an unused custom reason. A reason used by movements fails with DEPENDENCY (deactivate it instead); built-in reasons fail with SYSTEM_REASON_IMMUTABLE.',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['inventory:settings'],
  destructive: true,
});

// ---------------------------------------------------------------------------------------------
// Stock (F10.3, §5.5, §9.1, §9.4)

export const UnitCostSchema = z.object({ amount: z.string(), currency: z.string() });

export const StockSchema = z.object({
  id: z.string(),
  variant: z.object({
    id: z.string(),
    sku: z.string().nullable(),
    name: z.string().nullable(),
    product_id: z.string(),
    product_name: z.string(),
  }),
  warehouse: z.object({ id: z.string(), name: z.string() }),
  quantity_on_hand: z.number().int(),
  quantity_allocated: z.number().int(),
  quantity_reserved: z.number().int(),
  quantity_incoming: z.number().int(),
  quantity_available: z.number().int(),
  quantity_sellable: z.number().int(),
  safety_stock: z.number().int(),
  low_stock_threshold: z.number().int().nullable(),
  reorder_point: z.number().int().nullable(),
  reorder_quantity: z.number().int().nullable(),
  allow_backorder: z.boolean().nullable(),
  backorder_limit: z.number().int().nullable(),
  /** Σ backordered of the allocations and active reservations of the row. */
  quantity_backordered: z.number().int(),
  bin_location: z.string().nullable(),
  /** Absent without `products:read_cost` (BR-F10-21). */
  unit_cost: UnitCostSchema.nullable().optional(),
  low_stock_alert_state: z.enum(['ok', 'alerted']),
  last_counted_at: Timestamp.nullable(),
  last_movement_at: Timestamp.nullable(),
  last_synced_at: Timestamp.nullable(),
  metadata: Json,
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type Stock = z.infer<typeof StockSchema>;

export const stockList = registry.define({
  name: 'stock.list',
  surface: 'admin',
  kind: 'list',
  title: 'List stock rows',
  summary:
    'One row per variant × warehouse. `filter` takes warehouse_id, variant_id, product_id, sku, quantity_on_hand, quantity_available, bin_location, reorder_point, last_movement_at; `channel_id` limits to the warehouses of a channel; `stock_status` is one or more of in_stock, low, out, negative, backordered and over_reorder; `has_bin` and `bin_prefix` filter bin locations; `search` matches SKU, variant, product name, GTIN and bin. Sort by sku, product_name, quantity_on_hand, quantity_available, updated_at or last_movement_at.',
  input: listInput({
    channel_id: Reference.optional(),
    stock_status: z
      .preprocess(
        (value) => (typeof value === 'string' ? value.split(',') : value),
        z.array(z.enum(STOCK_STATUS_VALUES)).min(1).max(STOCK_STATUS_VALUES.length),
      )
      .optional(),
    has_bin: OptionalBoolean,
    bin_prefix: z.string().min(1).max(64).optional(),
    updated_since: Timestamp.optional(),
  }),
  output: listOutput(StockSchema),
  permissions: ['inventory:read'],
});

export const StockDetailSchema = StockSchema.extend({
  /** Open allocations of the row (F10.7). */
  allocations: z.object({
    count: z.number().int(),
    quantity: z.number().int(),
    quantity_backordered: z.number().int(),
  }),
  /** Active checkout reservations of the row (F10.6). */
  reservations: z.object({ count: z.number().int(), quantity: z.number().int() }),
});
export type StockDetail = z.infer<typeof StockDetailSchema>;

export const stockGet = registry.define({
  name: 'stock.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a stock row',
  summary:
    'One stock row with its quantities, a summary of its allocations and the count of its active reservations (the row drawer of the inventory grid); unit cost only with `products:read_cost`.',
  input: z.object({ id: Reference }),
  output: StockDetailSchema,
  permissions: ['inventory:read'],
});

const StockSettingsWritable = {
  safety_stock: z.number().int().min(0).max(1_000_000_000),
  low_stock_threshold: z.number().int().min(0).max(1_000_000_000).nullable(),
  reorder_point: z.number().int().min(0).max(1_000_000_000).nullable(),
  reorder_quantity: z.number().int().min(1).max(1_000_000_000).nullable(),
  allow_backorder: z.boolean().nullable(),
  backorder_limit: z.number().int().min(1).max(1_000_000_000).nullable(),
  bin_location: z.string().max(64).nullable(),
  metadata: Json,
};

export const stockCreate = registry.define({
  name: 'stock.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a stock row',
  summary:
    'Starts tracking a variant in a warehouse. `quantity_on_hand` (≥ 0) is booked as an `initial_stock` movement. Adjustments create missing rows on their own.',
  input: z.object({
    variant_id: Reference,
    warehouse_id: Reference,
    quantity_on_hand: z.number().int().min(0).max(1_000_000_000).optional(),
    unit_cost: z
      .object({
        amount: z.string().max(40),
        currency: z.string().length(3).optional(),
      })
      .optional(),
    ...Object.fromEntries(
      Object.entries(StockSettingsWritable).map(([key, schema]) => [key, schema.optional()]),
    ),
  } as {
    variant_id: typeof Reference;
    warehouse_id: typeof Reference;
    quantity_on_hand: z.ZodOptional<z.ZodNumber>;
    unit_cost: z.ZodOptional<
      z.ZodObject<{ amount: z.ZodString; currency: z.ZodOptional<z.ZodString> }>
    >;
  } & {
    [K in keyof typeof StockSettingsWritable]: z.ZodOptional<(typeof StockSettingsWritable)[K]>;
  }),
  output: StockSchema,
  permissions: ['inventory:adjust'],
});

export const stockUpdateSettings = registry.define({
  name: 'stock.update_settings',
  surface: 'admin',
  kind: 'update',
  title: 'Update the settings of a stock row',
  summary:
    'Safety stock, low-stock threshold, reorder point and quantity, backorder override, bin location and metadata. Quantities change only through adjustments.',
  input: z.object({
    id: Reference,
    ...Object.fromEntries(
      Object.entries(StockSettingsWritable).map(([key, schema]) => [key, schema.optional()]),
    ),
  } as { id: typeof Reference } & {
    [K in keyof typeof StockSettingsWritable]: z.ZodOptional<(typeof StockSettingsWritable)[K]>;
  }),
  output: StockSchema,
  permissions: ['inventory:adjust'],
});

export const stockDelete = registry.define({
  name: 'stock.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a stock row',
  summary:
    'Only when on hand, allocated, reserved and incoming are all 0 and nothing references the row; otherwise DEPENDENCY. The ledger keeps its history.',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['inventory:adjust'],
  destructive: true,
});

// ---------------------------------------------------------------------------------------------
// Adjustments (F10.3, §9.4)

export const AdjustItemSchema = z
  .object({
    /** `stk_…`, or give `variant_id` (`var_…`, `sku:<sku>`, `ext:<ref>`) and `warehouse_id`. */
    stock_id: Reference.optional(),
    variant_id: Reference.optional(),
    warehouse_id: Reference.optional(),
    delta: z.number().int().min(-1_000_000_000).max(1_000_000_000).optional(),
    set_quantity: z.number().int().min(0).max(1_000_000_000).optional(),
    reason_code: z.string().min(2).max(64),
    note: z.string().max(1000).optional(),
    unit_cost: z
      .object({ amount: z.string().max(40), currency: z.string().length(3).optional() })
      .optional(),
  })
  .strict();
export type AdjustItem = z.infer<typeof AdjustItemSchema>;

export const AdjustResultSchema = z.object({
  index: z.number().int(),
  stock: StockSchema.optional(),
  movement_id: z.string().optional(),
  error: z
    .object({
      code: z.string(),
      field: z.string().optional(),
      message: z.string().optional(),
    })
    .optional(),
});

export const AdjustOutputSchema = z.object({
  batch_id: z.string(),
  results: z.array(AdjustResultSchema),
});

export const inventoryAdjust = registry.define({
  name: 'inventory.adjust',
  surface: 'admin',
  kind: 'action',
  title: 'Adjust stock',
  summary:
    'Changes on-hand quantities with a mandatory reason code: `delta` or `set_quantity` per item (up to 100), written to the ledger. The sign must fit the reason (REASON_DIRECTION_MISMATCH), a note may be required (NOTE_REQUIRED), receipts record a unit cost that updates the weighted average (UNIT_COST_REQUIRED), and on hand cannot drop below allocated without `force` (BELOW_ALLOCATED). By default one invalid item rejects the whole call; `on_error: "reject_failed_rows"` applies the valid ones and reports the others in `results`. Missing stock rows are created.',
  input: z.object({
    items: z.array(AdjustItemSchema).min(1).max(MAX_ADJUST_ITEMS),
    force: z.boolean().optional(),
    batch_note: z.string().max(1000).optional(),
    on_error: z.enum(['reject_everything', 'reject_failed_rows']).optional(),
  }),
  output: AdjustOutputSchema,
  permissions: ['inventory:adjust'],
  http: { method: 'POST', path: '/inventory/adjust' },
});

export const inventoryBulkSet = registry.define({
  name: 'inventory.bulk_set',
  surface: 'admin',
  kind: 'action',
  title: 'Set stock levels in bulk',
  summary:
    'Sets on-hand quantities for up to 100 variant × warehouse pairs (by `sku` or `variant_id`) with one reason code (default `count_correction`); each becomes an adjustment of `quantity − current`. An unknown SKU fails with UNKNOWN_SKU.',
  input: z.object({
    items: z
      .array(
        z.object({
          sku: z.string().min(1).max(64).optional(),
          variant_id: Reference.optional(),
          warehouse_id: Reference,
          quantity: z.number().int().min(0).max(1_000_000_000),
        }),
      )
      .min(1)
      .max(MAX_ADJUST_ITEMS),
    reason_code: z.string().min(2).max(64).optional(),
    note: z.string().max(1000).optional(),
    force: z.boolean().optional(),
    on_error: z.enum(['reject_everything', 'reject_failed_rows']).optional(),
  }),
  output: AdjustOutputSchema,
  permissions: ['inventory:adjust'],
  http: { method: 'POST', path: '/inventory/bulk-set' },
});

// ---------------------------------------------------------------------------------------------
// Movements (F10.3, §9.1, §9.4)

export const MovementSchema = z.object({
  id: z.string(),
  occurred_at: Timestamp,
  stock_id: z.string(),
  variant_id: z.string(),
  warehouse_id: z.string(),
  sku: z.string().nullable(),
  reason: z.enum(MOVEMENT_REASON_VALUES),
  on_hand_delta: z.number().int(),
  allocated_delta: z.number().int(),
  incoming_delta: z.number().int(),
  on_hand_after: z.number().int(),
  allocated_after: z.number().int(),
  reference: z
    .object({ type: z.string(), id: z.string().nullable(), number: z.string().nullable() })
    .nullable(),
  order_id: z.string().nullable(),
  adjustment_reason: z.object({ id: z.string(), code: z.string(), name: z.string() }).nullable(),
  /** Absent without `products:read_cost`. */
  unit_cost: UnitCostSchema.nullable().optional(),
  note: z.string().nullable(),
  batch_id: z.string().nullable(),
  actor: z.object({ type: z.string(), id: z.string().nullable() }),
});
export type Movement = z.infer<typeof MovementSchema>;

export const stockMovementList = registry.define({
  name: 'stock_movement.list',
  surface: 'admin',
  kind: 'list',
  title: 'List stock movements',
  summary:
    'The immutable ledger, newest first. `filter` takes stock_id, variant_id, warehouse_id, reason, reference_type, reference_id, order_id, batch_id, adjustment_reason_id, actor_type, actor_id and occurred_at (with gte/lt for a date range); `search` matches the SKU and the reference number. Unit cost needs `products:read_cost`. Sort by occurred_at.',
  input: listInput(),
  output: listOutput(MovementSchema),
  permissions: ['inventory:read'],
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

const SAMPLE_UUID = '01939c5e-7a10-7000-8000-000000000001';

export const channelWarehousesChanged = eventRegistry.define({
  type: 'channel.warehouses_changed',
  emitterModule: 'F10',
  subjectType: 'channel',
  description: 'The warehouses assigned to a channel, or their order, changed.',
  data: z.object({
    channel_id: z.string(),
    warehouses: z.array(z.object({ id: z.string(), sort: z.number().int() })),
  }),
  sample: {
    channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpE',
    warehouses: [{ id: 'wh_2KqX7mQ2nWc9RtYb1KzLpE', sort: 0 }],
  },
  requiredPermission: 'warehouses:read',
});

export const channelInventorySettingsUpdated = eventRegistry.define({
  type: 'channel.inventory_settings_updated',
  emitterModule: 'F10',
  subjectType: 'channel',
  description: 'The inventory settings of a channel changed; `changes` lists the fields.',
  data: ChannelInventorySettingsSchema,
  sample: {
    channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpE',
    allocation_strategy: 'prioritize_sorting_order',
    allocate_on: 'order_created',
    split_allocation_allowed: true,
    prefer_single_warehouse_per_order: true,
    reservation_enabled: false,
    reservation_ttl_minutes: 20,
    reservation_authenticated_enabled: false,
    reservation_ttl_authenticated_minutes: null,
    reserve_preorders: true,
    backorder_policy: 'disallow',
    backorder_limit_default: null,
    stock_display_mode: 'in_out_only',
    low_stock_threshold_default: 5,
    availability_scope: 'channel_and_destination',
    availability_event_debounce_seconds: 300,
    stock_notifications_enabled: true,
    stock_notification_batch_ratio: 3,
    stock_notification_max_batch: 500,
    stock_notification_expiry_days: 90,
    stock_notification_cooldown_minutes: 60,
    version: 2,
    updated_at: '2026-12-06T10:00:00.000Z',
  },
  requiredPermission: 'channels:read',
});

const StockEventData = z.object({
  stock_id: z.string(),
  variant_id: z.string(),
  sku: z.string().nullable(),
  warehouse_id: z.string(),
  quantity_on_hand: z.number().int(),
  quantity_allocated: z.number().int(),
  quantity_reserved: z.number().int(),
  quantity_incoming: z.number().int(),
  quantity_available: z.number().int(),
  quantity_sellable: z.number().int(),
  reasons: z.array(z.string()),
  batch_id: z.string().nullable(),
});
const SAMPLE_STOCK_EVENT = {
  stock_id: 'stk_2KqX7mQ2nWc9RtYb1KzLpE',
  variant_id: 'var_2KqX7mQ2nWc9RtYb1KzLpE',
  sku: 'TSHIRT-BLK-M',
  warehouse_id: 'wh_2KqX7mQ2nWc9RtYb1KzLpE',
  quantity_on_hand: 120,
  quantity_allocated: 14,
  quantity_reserved: 3,
  quantity_incoming: 0,
  quantity_available: 103,
  quantity_sellable: 98,
  reasons: ['adjustment'],
  batch_id: SAMPLE_UUID,
};

export const stockUpdated = eventRegistry.define({
  type: 'stock.updated',
  emitterModule: 'F10',
  subjectType: 'stock',
  description:
    'Quantities or settings of a stock row changed. At most one per row per transaction, with the final quantities.',
  data: StockEventData,
  sample: SAMPLE_STOCK_EVENT,
  requiredPermission: 'inventory:read',
});

export const stockDeleted = eventRegistry.define({
  type: 'stock.deleted',
  emitterModule: 'F10',
  subjectType: 'stock',
  description: 'A stock row was deleted.',
  data: z.object({ stock_id: z.string(), variant_id: z.string(), warehouse_id: z.string() }),
  sample: {
    stock_id: 'stk_2KqX7mQ2nWc9RtYb1KzLpE',
    variant_id: 'var_2KqX7mQ2nWc9RtYb1KzLpE',
    warehouse_id: 'wh_2KqX7mQ2nWc9RtYb1KzLpE',
  },
  requiredPermission: 'inventory:read',
});

export const stockLow = eventRegistry.define({
  type: 'stock.low',
  emitterModule: 'F10',
  subjectType: 'stock',
  description:
    'The sellable quantity of a stock row fell to its reorder point. Emitted once; it re-arms when the quantity rises above the reorder point again.',
  data: z.object({
    stock_id: z.string(),
    variant_id: z.string(),
    sku: z.string().nullable(),
    warehouse_id: z.string(),
    sellable: z.number().int(),
    reorder_point: z.number().int(),
    reorder_quantity: z.number().int().nullable(),
  }),
  sample: {
    stock_id: 'stk_2KqX7mQ2nWc9RtYb1KzLpE',
    variant_id: 'var_2KqX7mQ2nWc9RtYb1KzLpE',
    sku: 'TSHIRT-BLK-M',
    warehouse_id: 'wh_2KqX7mQ2nWc9RtYb1KzLpE',
    sellable: 9,
    reorder_point: 10,
    reorder_quantity: 100,
  },
  requiredPermission: 'inventory:read',
});

export const stockNegative = eventRegistry.define({
  type: 'stock.negative',
  emitterModule: 'F10',
  subjectType: 'stock',
  description: 'The on-hand quantity of a stock row is below zero after a change.',
  data: z.object({
    stock_id: z.string(),
    variant_id: z.string(),
    warehouse_id: z.string(),
    quantity_on_hand: z.number().int(),
    cause_reason: z.string(),
  }),
  sample: {
    stock_id: 'stk_2KqX7mQ2nWc9RtYb1KzLpE',
    variant_id: 'var_2KqX7mQ2nWc9RtYb1KzLpE',
    warehouse_id: 'wh_2KqX7mQ2nWc9RtYb1KzLpE',
    quantity_on_hand: -2,
    cause_reason: 'fulfillment',
  },
  requiredPermission: 'inventory:read',
});

export const inventoryAdjusted = eventRegistry.define({
  type: 'inventory.adjusted',
  emitterModule: 'F10',
  subjectType: 'inventory_batch',
  description: 'A batch of stock adjustments was applied (one event per call).',
  data: z.object({
    batch_id: z.string(),
    items: z.array(
      z.object({
        stock_id: z.string(),
        variant_id: z.string(),
        warehouse_id: z.string(),
        delta: z.number().int(),
        reason_code: z.string(),
        on_hand_after: z.number().int(),
      }),
    ),
    note: z.string().nullable(),
  }),
  sample: {
    batch_id: SAMPLE_UUID,
    items: [
      {
        stock_id: 'stk_2KqX7mQ2nWc9RtYb1KzLpE',
        variant_id: 'var_2KqX7mQ2nWc9RtYb1KzLpE',
        warehouse_id: 'wh_2KqX7mQ2nWc9RtYb1KzLpE',
        delta: 5,
        reason_code: 'received',
        on_hand_after: 125,
      },
    ],
    note: null,
  },
  requiredPermission: 'inventory:read',
});
