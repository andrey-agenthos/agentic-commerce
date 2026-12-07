// F10 §8.5–§8.8, §9.9 order allocations, deduction and restock (slice F10.7). The internal service
// contract F18 calls in-process; also Admin operations. Until F18 exists the caller hands over the
// order (its lines, origin and destination) in the input instead of F10 reading `sales_order`.
// Handlers: apps/api/src/inventory/allocation*.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { AvailabilityDestinationSchema } from './inventory-availability.js';
import { MAX_ORDER_LINES } from './inventory-reservations.js';
import { registry } from './registry.js';

const Reference = z.string().min(1).max(300);
const Timestamp = z.iso.datetime();
const Quantity = z.number().int().min(1).max(1_000_000);

export const ORDER_ORIGINS = ['checkout', 'draft', 'reissue', 'import', 'api'] as const;
export const ALLOCATION_SOURCE_VALUES = [
  'order_created',
  'payment',
  'reservation',
  'edit',
  'manual',
  'reallocation',
  'preorder_conversion',
  'import',
] as const;

export const OrderLineInputSchema = z.object({
  /** `orl_…` */
  id: Reference,
  variant_id: Reference,
  /** Units the line still needs (ordered − cancelled − fulfilled). */
  quantity: z.number().int().min(0).max(1_000_000),
  /** `chl_…`: the checkout line it came from; its reservations convert (BR-F10-30). */
  checkout_line_id: Reference.optional(),
  /** Bundle component lines name their bundle line; bundle lines are not allocated (BR-F10-54). */
  parent_line_id: Reference.optional(),
});

/** The order as F18 hands it over (§9.9). */
export const OrderInputSchema = z.object({
  /** `ord_…` */
  id: Reference,
  /** Human number for the ledger (`#1042`). */
  number: z.string().min(1).max(64).optional(),
  channel_id: Reference,
  origin: z.enum(ORDER_ORIGINS),
  /** `chk_…`: whose reservations convert. */
  checkout_id: Reference.optional(),
  destination: AvailabilityDestinationSchema.optional(),
  pickup_warehouse_id: Reference.optional(),
  lines: z.array(OrderLineInputSchema).min(1).max(MAX_ORDER_LINES),
});

export const AllocationSchema = z.object({
  order_id: z.string(),
  order_line_id: z.string(),
  variant_id: z.string(),
  kind: z.enum(['stock', 'preorder']),
  warehouse_id: z.string().nullable(),
  stock_id: z.string().nullable(),
  quantity: z.number().int(),
  quantity_backordered: z.number().int(),
  source: z.enum(ALLOCATION_SOURCE_VALUES),
  created_at: Timestamp,
});
export type Allocation = z.infer<typeof AllocationSchema>;

export const OversoldSchema = z.object({
  order_line_id: z.string(),
  variant_id: z.string(),
  warehouse_id: z.string(),
  quantity: z.number().int(),
});

const AllocationResult = z.object({
  /** Every allocation of the lines named in the request, after the change. */
  allocations: z.array(AllocationSchema),
  /** Units allocated beyond stock because the order could not be refused (BR-F10-32). */
  oversold: z.array(OversoldSchema),
});

const AllocationOptions = {
  /** Staff or API orders: allocate shortages as backordered instead of failing (BR-F10-32). */
  allow_oversell: z.boolean().optional(),
  /** Staff orders may consume safety stock (BR-F10-20). */
  allow_safety_stock: z.boolean().optional(),
};

export const inventoryAllocateOrder = registry.define({
  name: 'inventory.allocate_order',
  surface: 'admin',
  kind: 'action',
  title: 'Allocate stock to an order',
  summary:
    'Allocates every open line of an order (§8.5): first converts the reservations of its checkout on the same stock rows (BR-F10-30), then places the rest by the channel strategy (sorting order or high stock), preferring one warehouse for the whole order and splitting lines only when allowed, then within backorder headroom. A checkout order is never refused: shortages are allocated as backordered and reported in `oversold` with a `stock.oversold` event. A staff or API order fails with INSUFFICIENT_STOCK (and nothing is allocated) unless `allow_oversell`. Lines already allocated are topped up only.',
  input: z.object({
    order: OrderInputSchema,
    /** `payment` when F18 allocates on payment (`allocate_on = payment`). Default `order_created`. */
    source: z.enum(['order_created', 'payment', 'import', 'manual']).optional(),
    ...AllocationOptions,
  }),
  output: AllocationResult,
  permissions: ['orders:write'],
  http: { method: 'POST', path: '/inventory/allocate-order' },
});

export const inventoryAllocateLines = registry.define({
  name: 'inventory.allocate_lines',
  surface: 'admin',
  kind: 'action',
  title: 'Allocate more units to order lines',
  summary:
    'Order edits and restocked cancellations (BR-F18-33, BR-F10-41): allocates `quantity` additional units to each named line by the channel strategy. `prefer_warehouse_id` is tried first (restock warehouse). Shortages behave as in `inventory.allocate_order`.',
  input: z.object({
    order: OrderInputSchema,
    lines: z
      .array(z.object({ order_line_id: Reference, quantity: Quantity }))
      .min(1)
      .max(MAX_ORDER_LINES),
    prefer_warehouse_id: Reference.optional(),
    source: z.enum(['edit', 'reallocation', 'manual']).optional(),
    ...AllocationOptions,
  }),
  output: AllocationResult,
  permissions: ['orders:edit'],
  http: { method: 'POST', path: '/inventory/allocate-lines' },
});

export const inventoryHoldForPayment = registry.define({
  name: 'inventory.hold_for_payment',
  surface: 'admin',
  kind: 'action',
  title: 'Hold checkout reservations until payment',
  summary:
    '`allocate_on = payment` (§8.5.1): the reservations of the checkout stay and expire at `until` (the payment due time, at most 7 days ahead) instead of their TTL. On payment F18 calls `inventory.allocate_order`; on expiry or cancellation `inventory.release_checkout`.',
  input: z.object({ order_id: Reference, checkout_id: Reference, until: Timestamp }),
  output: z.object({ held: z.number().int(), expires_at: Timestamp.nullable() }),
  permissions: ['orders:write'],
  http: { method: 'POST', path: '/inventory/hold-for-payment' },
});

export const inventoryDeallocate = registry.define({
  name: 'inventory.deallocate',
  surface: 'admin',
  kind: 'action',
  title: 'Release allocated units of an order line',
  summary:
    'Releases `quantity` (or `all`) allocated units of an order line (§8.5.2): backordered units first, then the lowest-priority warehouse first. Cancellations, quantity decreases and line removals.',
  input: z.object({
    order_line_id: Reference,
    quantity: z.union([Quantity, z.literal('all')]),
  }),
  output: z.object({ released: z.number().int(), allocations: z.array(AllocationSchema) }),
  permissions: ['orders:edit'],
  http: { method: 'POST', path: '/inventory/deallocate' },
});

export const inventoryReallocate = registry.define({
  name: 'inventory.reallocate',
  surface: 'admin',
  kind: 'action',
  title: 'Move an allocation to another warehouse',
  summary:
    'Moves unfulfilled allocated units of an order line from one warehouse to another (BR-F10-36): an `allocation_release` and an `allocation` movement. The target must be an active warehouse of the order channel (NOT_FULFILLABLE_FROM_WAREHOUSE) and have the units sellable, or for staff with `allow_safety_stock` available, or backorder headroom (INSUFFICIENT_STOCK).',
  input: z.object({
    order_line_id: Reference,
    from_warehouse_id: Reference,
    to_warehouse_id: Reference,
    quantity: Quantity,
    allow_safety_stock: z.boolean().optional(),
  }),
  output: z.object({ allocations: z.array(AllocationSchema) }),
  permissions: ['orders:fulfill'],
  http: { method: 'POST', path: '/inventory/reallocate' },
});

export const MovementRefSchema = z.object({
  movement_id: z.string(),
  stock_id: z.string(),
  variant_id: z.string(),
  warehouse_id: z.string(),
  reason: z.string(),
  on_hand_delta: z.number().int(),
  allocated_delta: z.number().int(),
  order_line_id: z.string().nullable(),
});

export const inventoryDeductForFulfillment = registry.define({
  name: 'inventory.deduct_for_fulfillment',
  surface: 'admin',
  kind: 'action',
  title: 'Deduct stock for a fulfilled fulfillment',
  summary:
    'Called when a fulfillment enters `fulfilled` (§8.7, 03 R-06): per line, consumes the allocation of the order line in the fulfillment warehouse and lowers on hand. Units allocated elsewhere are released there first; units with no allocation need available stock in the warehouse, else INSUFFICIENT_STOCK and nothing changes, unless `allow_stock_to_be_exceeded`. Untracked variants only lower on hand that is there (BR-F10-18). Preorder lines fail with PREORDER_NOT_RELEASED.',
  input: z.object({
    fulfillment: z.object({
      /** `ful_…` */
      id: Reference,
      number: z.string().min(1).max(64).optional(),
      order_id: Reference,
      warehouse_id: Reference,
      lines: z
        .array(z.object({ order_line_id: Reference, variant_id: Reference, quantity: Quantity }))
        .min(1)
        .max(MAX_ORDER_LINES),
    }),
    allow_stock_to_be_exceeded: z.boolean().optional(),
  }),
  output: z.object({ movements: z.array(MovementRefSchema) }),
  permissions: ['orders:fulfill'],
  http: { method: 'POST', path: '/inventory/deduct-for-fulfillment' },
});

export const inventoryRestock = registry.define({
  name: 'inventory.restock',
  surface: 'admin',
  kind: 'action',
  title: 'Put units back on hand',
  summary:
    'Puts units back on hand (§8.8): a cancelled fulfillment with restock (`fulfillment_cancel`) or a received return line to restock (`return_restock`). The unit cost (default: the current weighted average of the row) updates the weighted average; backordered allocations of the row are covered first come, first served. Missing stock rows are created.',
  input: z.object({
    items: z
      .array(
        z.object({
          variant_id: Reference,
          warehouse_id: Reference,
          quantity: Quantity,
          reason: z.enum(['fulfillment_cancel', 'return_restock']),
          reference: z.object({
            type: z.enum(['fulfillment', 'return']),
            /** `ful_…` or `ret_…` */
            id: Reference,
            number: z.string().min(1).max(64).optional(),
          }),
          order_id: Reference.optional(),
          unit_cost: z
            .object({ amount: z.string().max(40), currency: z.string().length(3).optional() })
            .optional(),
        }),
      )
      .min(1)
      .max(100),
  }),
  output: z.object({ movements: z.array(MovementRefSchema) }),
  permissions: ['orders:fulfill'],
  http: { method: 'POST', path: '/inventory/restock' },
});

export const inventoryAllocations = registry.define({
  name: 'inventory.allocations',
  surface: 'admin',
  kind: 'read_action',
  title: 'List allocations',
  summary:
    'The allocations of an order (`order_id`), or of a variant in a warehouse (`variant_id` and `warehouse_id`), oldest first.',
  input: z.object({
    order_id: Reference.optional(),
    variant_id: Reference.optional(),
    warehouse_id: Reference.optional(),
  }),
  output: z.object({ items: z.array(AllocationSchema) }),
  permissions: ['inventory:read', 'orders:read'],
  http: { method: 'POST', path: '/inventory/allocations' },
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1, BR-F10-32, BR-F10-46)

export const stockOversold = eventRegistry.define({
  type: 'stock.oversold',
  emitterModule: 'F10',
  subjectType: 'stock',
  description:
    'Units of an order line were allocated beyond the stock of a row (a paid or placed order that could not be refused, or on hand fell below what was allocated). F18 records an `oversold_items` order event.',
  data: z.object({
    order_id: z.string(),
    order_line_id: z.string(),
    variant_id: z.string(),
    warehouse_id: z.string(),
    quantity: z.number().int(),
  }),
  sample: {
    order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
    order_line_id: 'orl_2KqX7mQ2nWc9RtYb1KzLpE',
    variant_id: 'var_2KqX7mQ2nWc9RtYb1KzLpE',
    warehouse_id: 'wh_2KqX7mQ2nWc9RtYb1KzLpE',
    quantity: 2,
  },
  requiredPermission: 'inventory:read',
});

export const stockBackorderCovered = eventRegistry.define({
  type: 'stock.backorder_covered',
  emitterModule: 'F10',
  subjectType: 'stock',
  description:
    'Stock arrived for backordered units of an order line (first come, first served). F18 records a `backorder_covered` order event.',
  data: z.object({
    order_id: z.string(),
    order_line_id: z.string(),
    variant_id: z.string(),
    warehouse_id: z.string(),
    quantity: z.number().int(),
  }),
  sample: {
    order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
    order_line_id: 'orl_2KqX7mQ2nWc9RtYb1KzLpE',
    variant_id: 'var_2KqX7mQ2nWc9RtYb1KzLpE',
    warehouse_id: 'wh_2KqX7mQ2nWc9RtYb1KzLpE',
    quantity: 3,
  },
  requiredPermission: 'inventory:read',
});
