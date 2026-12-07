// F10 §8.1–8.3, §9.4, §12.4 the inventory grid and row drawer (slice F10.4) and the availability
// engine's operations (slice F10.5). Handlers: apps/api/src/inventory.
import { z } from 'zod';
import { listInput, listOutput } from '../list.js';
import { STOCK_STATUS_VALUES } from './inventory.js';
import { registry } from './registry.js';

const Reference = z.string().min(1).max(300);
const Timestamp = z.iso.datetime();

export const MAX_GRID_WAREHOUSES = 24;
export const AVAILABILITY_STATE_VALUES = [
  'in_stock',
  'low_stock',
  'out_of_stock',
  'backorder',
  'preorder',
  'not_tracked',
] as const;
export type AvailabilityStateValue = (typeof AVAILABILITY_STATE_VALUES)[number];
/** The states a shopper can buy in (§7.4). */
export const PURCHASABLE_STATES: readonly AvailabilityStateValue[] = [
  'in_stock',
  'low_stock',
  'backorder',
  'preorder',
  'not_tracked',
];

// ---------------------------------------------------------------------------------------------
// Grid (F10.4, §12.4 A)

export const GridCellSchema = z.object({
  stock_id: z.string(),
  quantity_on_hand: z.number().int(),
  quantity_allocated: z.number().int(),
  quantity_reserved: z.number().int(),
  quantity_available: z.number().int(),
  quantity_sellable: z.number().int(),
  quantity_incoming: z.number().int(),
  reorder_point: z.number().int().nullable(),
  /** True when backordered allocations or reservations exist on the row. */
  has_backordered: z.boolean(),
  version: z.number().int(),
});
export type GridCell = z.infer<typeof GridCellSchema>;

export const GridWarehouseSchema = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string().nullable(),
});

export const GridRowSchema = z.object({
  variant: z.object({
    id: z.string(),
    sku: z.string().nullable(),
    name: z.string().nullable(),
    product_id: z.string(),
    product_name: z.string(),
    track_inventory: z.boolean(),
  }),
  /** Aligned with `warehouses`; null where the variant has no stock row in that warehouse. */
  cells: z.array(GridCellSchema.nullable()),
  total_on_hand: z.number().int(),
  total_available: z.number().int(),
  total_incoming: z.number().int(),
});
export type GridRow = z.infer<typeof GridRowSchema>;

export const GridOutputSchema = listOutput(GridRowSchema).extend({
  warehouses: z.array(GridWarehouseSchema),
});
export type GridOutput = z.infer<typeof GridOutputSchema>;

export const stockGrid = registry.define({
  name: 'stock.grid',
  surface: 'admin',
  kind: 'list',
  title: 'Inventory grid (variant × warehouse)',
  summary:
    'Variants as rows and one column per selected warehouse (default: the active warehouses, at most 24; `channel_id` limits them to the warehouses of a channel). Each cell holds the quantities of the stock row, null where there is none. `filter` takes product_id and sku; `search` matches SKU, variant, product name, GTIN and bin; `stock_status` keeps variants with a stock row in that status; `only_stocked` drops variants without any stock row. Sort by product_name or sku. Edit cells with `inventory.adjust` (set_quantity), up to 100 per call.',
  input: listInput({
    /** Public ids; in a GET query a JSON array or a comma separated list. */
    warehouse_ids: z
      .union([z.array(Reference).min(1).max(MAX_GRID_WAREHOUSES), z.string().min(1).max(4000)])
      .optional(),
    channel_id: Reference.optional(),
    stock_status: z.enum(STOCK_STATUS_VALUES).optional(),
    only_stocked: z
      .union([z.boolean(), z.enum(['true', 'false'])])
      .transform((value) => value === true || value === 'true')
      .optional(),
  }),
  output: GridOutputSchema,
  permissions: ['inventory:read'],
  http: { method: 'GET', path: '/stock/grid' },
});

// ---------------------------------------------------------------------------------------------
// Availability (F10.5, §8.3, §9.1, §9.4)

export const AvailabilityDestinationSchema = z.object({
  country: z.string().regex(/^[A-Z]{2}$/),
  country_area: z.string().min(1).max(100).optional(),
  postal_code: z.string().min(1).max(32).optional(),
  city: z.string().min(1).max(100).optional(),
});
export type AvailabilityDestination = z.infer<typeof AvailabilityDestinationSchema>;

export const AvailabilitySchema = z.object({
  variant_id: z.string(),
  channel_id: z.string(),
  state: z.enum(AVAILABILITY_STATE_VALUES),
  /** Σ sellable over the fulfillable warehouses; null when the variant is not tracked or has no cap. */
  quantity: z.number().int().nullable(),
  /** Remaining backorder headroom; null = unlimited. */
  backorder_quantity: z.number().int().nullable(),
  is_available: z.boolean(),
  /** sellable + backorder headroom (or the preorder room); null = unlimited. */
  max_purchasable: z.number().int().nullable(),
  click_and_collect_quantity: z.number().int(),
});
export type Availability = z.infer<typeof AvailabilitySchema>;

const AvailabilityRequest = {
  channel_id: Reference,
  destination: AvailabilityDestinationSchema.optional(),
  pickup_warehouse_id: Reference.optional(),
  for_staff: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((value) => value === true || value === 'true')
    .optional(),
};

export const inventoryAvailability = registry.define({
  name: 'inventory.availability',
  surface: 'admin',
  kind: 'read_action',
  title: 'Availability of variants in a channel',
  summary:
    'Computes the availability of up to 100 variants in a channel (§8.3): state, sellable quantity, backorder headroom, whether it can be bought and how many. With a `destination` and the channel scope `channel_and_destination` only the warehouses of the shipping zones that cover it count; `pickup_warehouse_id` computes for click & collect at that warehouse; `for_staff` lets staff consume safety stock. Bundles derive from their components.',
  input: z.object({
    variant_ids: z.array(Reference).min(1).max(100),
    ...AvailabilityRequest,
  }),
  output: z.object({ items: z.array(AvailabilitySchema) }),
  permissions: ['inventory:read'],
  http: { method: 'POST', path: '/inventory/availability' },
});

export const ExplainWarehouseSchema = z.object({
  warehouse_id: z.string(),
  name: z.string(),
  sort: z.number().int(),
  considered: z.boolean(),
  /** Why the warehouse was left out; null when it counts. */
  excluded_reason: z
    .enum(['inactive', 'shipping_disabled', 'zone_not_covering', 'not_pickup_warehouse'])
    .nullable(),
  is_private: z.boolean(),
  stock: z
    .object({
      stock_id: z.string(),
      quantity_on_hand: z.number().int(),
      quantity_allocated: z.number().int(),
      quantity_reserved: z.number().int(),
      quantity_available: z.number().int(),
      safety_stock: z.number().int(),
      sellable: z.number().int(),
      backorder_limit: z.number().int().nullable(),
      quantity_backordered: z.number().int(),
      backorder_headroom: z.number().int().nullable(),
      low_stock_threshold: z.number().int().nullable(),
    })
    .nullable(),
});

export type ExplainAvailability = {
  variant_id: string;
  channel_id: string;
  kind: 'stock' | 'not_tracked' | 'preorder' | 'bundle';
  scope: 'channel' | 'channel_and_destination';
  purpose: 'ship' | 'pickup';
  zones: {
    /** `stub` until F17 supplies zones: every channel warehouse counts. */
    source: 'stub' | 'f17';
    applied: boolean;
    zone_ids: string[];
  };
  warehouses: z.infer<typeof ExplainWarehouseSchema>[];
  threshold: { value: number; source: 'channel_default' | 'row_overrides' } | null;
  preorder: {
    channel_used: number;
    global_used: number;
    channel_threshold: number | null;
    global_threshold: number | null;
    room: number | null;
    ends_at: string | null;
  } | null;
  components: {
    variant_id: string;
    quantity: number;
    units: number | null;
    explain: ExplainAvailability;
  }[];
  steps: { code: string; detail: Record<string, unknown> }[];
  result: Availability;
};

export const ExplainAvailabilitySchema: z.ZodType<ExplainAvailability> = z.lazy(() =>
  z.object({
    variant_id: z.string(),
    channel_id: z.string(),
    kind: z.enum(['stock', 'not_tracked', 'preorder', 'bundle']),
    scope: z.enum(['channel', 'channel_and_destination']),
    purpose: z.enum(['ship', 'pickup']),
    zones: z.object({
      source: z.enum(['stub', 'f17']),
      applied: z.boolean(),
      zone_ids: z.array(z.string()),
    }),
    warehouses: z.array(ExplainWarehouseSchema),
    threshold: z
      .object({ value: z.number().int(), source: z.enum(['channel_default', 'row_overrides']) })
      .nullable(),
    preorder: z
      .object({
        channel_used: z.number().int(),
        global_used: z.number().int(),
        channel_threshold: z.number().int().nullable(),
        global_threshold: z.number().int().nullable(),
        room: z.number().int().nullable(),
        ends_at: Timestamp.nullable(),
      })
      .nullable(),
    components: z.array(
      z.object({
        variant_id: z.string(),
        quantity: z.number().int(),
        units: z.number().int().nullable(),
        explain: ExplainAvailabilitySchema,
      }),
    ),
    steps: z.array(z.object({ code: z.string(), detail: z.record(z.string(), z.unknown()) })),
    result: AvailabilitySchema,
  }),
);

export const inventoryExplainAvailability = registry.define({
  name: 'inventory.explain_availability',
  surface: 'admin',
  kind: 'read_action',
  title: 'Explain the availability of a variant',
  summary:
    'Step by step how §8.3 arrives at the availability of one variant in a channel: which warehouses were considered or left out and why, the zones matched, per row on hand, allocated, reserved, safety stock and sellable, backorder headroom, the low-stock threshold in effect, preorder usage and bundle components. For support and debugging; the MCP tool is `inventory_explain_availability`.',
  input: z.object({ variant_id: Reference, ...AvailabilityRequest }),
  output: ExplainAvailabilitySchema,
  permissions: ['inventory:read'],
  http: { method: 'POST', path: '/inventory/explain-availability' },
});
