// F10 §5.9, §5.10, §7.1, §9.4 stock transfers between warehouses (slice F10.9), with their events
// (§10.1). Handlers: apps/api/src/inventory/transfers.handlers.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

const Reference = z.string().min(1).max(300);
const Quantity = z.number().int().min(1).max(1_000_000);
const Count = z.number().int().min(0).max(1_000_000);
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const MAX_TRANSFER_LINES = 1000;
export const STOCK_TRANSFER_STATUS_VALUES = [
  'draft',
  'in_transit',
  'partially_received',
  'received',
  'cancelled',
] as const;

export const StockTransferLineSchema = z.object({
  id: z.string(),
  variant_id: z.string(),
  sku: z.string().nullable(),
  /** Product and variant name, for screens and packing lists. */
  name: z.string(),
  quantity: z.number().int(),
  quantity_received: z.number().int(),
  quantity_damaged: z.number().int(),
  quantity_lost: z.number().int(),
  /** Still in transit: quantity − received − damaged − lost. */
  quantity_remaining: z.number().int(),
  note: z.string().nullable(),
  sort: z.number().int(),
});

export const StockTransferSchema = z.object({
  id: z.string(),
  number: z.string(),
  status: z.enum(STOCK_TRANSFER_STATUS_VALUES),
  source_warehouse_id: z.string(),
  destination_warehouse_id: z.string(),
  expected_arrival_on: z.string().nullable(),
  shipped_at: z.string().nullable(),
  received_at: z.string().nullable(),
  cancelled_at: z.string().nullable(),
  carrier: z.string().nullable(),
  tracking_number: z.string().nullable(),
  tracking_url: z.string().nullable(),
  note: z.string().nullable(),
  total_quantity: z.number().int(),
  total_received: z.number().int(),
  total_damaged: z.number().int(),
  total_lost: z.number().int(),
  external_reference: z.string().nullable(),
  version: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
  lines: z.array(StockTransferLineSchema),
});
export type StockTransfer = z.infer<typeof StockTransferSchema>;

const LineInput = z.object({
  variant_id: Reference.optional(),
  sku: z.string().min(1).max(255).optional(),
  quantity: Quantity,
  note: z.string().max(500).nullable().optional(),
});

const Header = {
  expected_arrival_on: IsoDate.nullable().optional(),
  carrier: z.string().max(100).nullable().optional(),
  tracking_number: z.string().max(100).nullable().optional(),
  tracking_url: z
    .url({ protocol: /^https$/ })
    .max(2000)
    .nullable()
    .optional(),
  note: z.string().max(2000).nullable().optional(),
  external_reference: z.string().min(1).max(255).nullable().optional(),
};

export const stockTransferList = registry.define({
  name: 'stock_transfer.list',
  surface: 'admin',
  kind: 'list',
  title: 'List stock transfers',
  summary:
    'Transfers between warehouses, newest first. Narrow with `status`, `source_warehouse_id`, `destination_warehouse_id` and `variant_id`; `filter` takes status, source_warehouse_id, destination_warehouse_id, is_overdue, expected_arrival_on, shipped_at and created_at; `search` matches the number, the tracking number and the SKUs of the lines. Sort by created_at or number.',
  input: listInput({
    status: z.enum(STOCK_TRANSFER_STATUS_VALUES).optional(),
    source_warehouse_id: Reference.optional(),
    destination_warehouse_id: Reference.optional(),
    variant_id: Reference.optional(),
  }),
  output: listOutput(StockTransferSchema),
  permissions: ['inventory:read'],
});

export const stockTransferGet = registry.define({
  name: 'stock_transfer.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a stock transfer',
  summary: 'A transfer with its lines; `id` is the public id or the transfer number.',
  input: z.object({ id: Reference }),
  output: StockTransferSchema,
  permissions: ['inventory:read'],
});

export const stockTransferCreate = registry.define({
  name: 'stock_transfer.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a stock transfer',
  summary:
    'A draft transfer from one active warehouse to another. Lines name a variant by id or SKU, each variant once. With `ship_now` the transfer ships in the same call (TRANSFER_INSUFFICIENT_STOCK when the source cannot spare the units).',
  input: z.object({
    source_warehouse_id: Reference,
    destination_warehouse_id: Reference,
    lines: z.array(LineInput).min(1).max(MAX_TRANSFER_LINES),
    ship_now: z.boolean().optional(),
    ...Header,
  }),
  output: StockTransferSchema,
  permissions: ['inventory:transfer'],
});

export const stockTransferUpdate = registry.define({
  name: 'stock_transfer.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a stock transfer',
  summary:
    'Changes header fields; in `draft` also the lines (`lines_upsert` by variant, `lines_delete` by line id). A transfer that is received or cancelled cannot change (STATE_TRANSITION).',
  input: z.object({
    id: Reference,
    expected_version: z.number().int().min(1).optional(),
    lines_upsert: z.array(LineInput).max(MAX_TRANSFER_LINES).optional(),
    lines_delete: z.array(Reference).max(MAX_TRANSFER_LINES).optional(),
    ...Header,
  }),
  output: StockTransferSchema,
  permissions: ['inventory:transfer'],
});

export const stockTransferShip = registry.define({
  name: 'stock_transfer.ship',
  surface: 'admin',
  kind: 'action',
  title: 'Ship a stock transfer',
  summary:
    'Moves the units out of the source warehouse (`transfer_out`) and books them as incoming at the destination (`transfer_in_transit`). Every line needs that much sellable stock at the source, else TRANSFER_INSUFFICIENT_STOCK lists the short lines.',
  input: z.object({
    id: Reference,
    carrier: z.string().max(100).optional(),
    tracking_number: z.string().max(100).optional(),
  }),
  output: StockTransferSchema,
  permissions: ['inventory:transfer'],
});

export const stockTransferReceive = registry.define({
  name: 'stock_transfer.receive',
  surface: 'admin',
  kind: 'action',
  title: 'Receive a stock transfer',
  summary:
    'Books received units into the destination stock (`transfer_in`) and damaged units as a loss (`transfer_loss`). Per line the received and damaged units may not exceed what is still in transit (RECEIVE_EXCEEDS_REMAINING). The transfer is `received` once nothing remains.',
  input: z.object({
    id: Reference,
    items: z
      .array(
        z.object({
          line_id: Reference,
          received: Count,
          damaged: Count.optional(),
          note: z.string().max(500).optional(),
        }),
      )
      .min(1)
      .max(MAX_TRANSFER_LINES),
  }),
  output: StockTransferSchema,
  permissions: ['inventory:transfer'],
});

export const stockTransferReceiveAll = registry.define({
  name: 'stock_transfer.receive_all',
  surface: 'admin',
  kind: 'action',
  title: 'Receive everything still in transit',
  summary: 'Receives the remaining units of every line in good condition.',
  input: z.object({ id: Reference }),
  output: StockTransferSchema,
  permissions: ['inventory:transfer'],
});

export const stockTransferClose = registry.define({
  name: 'stock_transfer.close',
  surface: 'admin',
  kind: 'action',
  title: 'Close a partially received transfer',
  summary:
    'Writes off what never arrived (`transfer_loss`, line `quantity_lost`) and marks the transfer received.',
  input: z.object({ id: Reference, note: z.string().max(2000).optional() }),
  output: StockTransferSchema,
  permissions: ['inventory:transfer'],
});

export const stockTransferCancel = registry.define({
  name: 'stock_transfer.cancel',
  surface: 'admin',
  kind: 'action',
  title: 'Cancel a stock transfer',
  summary:
    'A draft is cancelled without movements; a shipped transfer that received nothing returns its units to the source (`transfer_cancel`). Once units were received use close (TRANSFER_PARTIALLY_RECEIVED).',
  input: z.object({ id: Reference, reason: z.string().max(500).optional() }),
  output: StockTransferSchema,
  destructive: true,
  permissions: ['inventory:transfer'],
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

const TransferEventData = z.object({
  id: z.string(),
  number: z.string(),
  status: z.enum(STOCK_TRANSFER_STATUS_VALUES),
  source_warehouse_id: z.string(),
  destination_warehouse_id: z.string(),
  total_quantity: z.number().int(),
  total_received: z.number().int(),
  total_damaged: z.number().int(),
  total_lost: z.number().int(),
});
const SAMPLE = {
  id: 'stt_2KqX7mQ2nWc9RtYb1KzLpE',
  number: 'TR-00001',
  status: 'in_transit' as const,
  source_warehouse_id: 'wh_2KqX7mQ2nWc9RtYb1KzLpE',
  destination_warehouse_id: 'wh_3KqX7mQ2nWc9RtYb1KzLpF',
  total_quantity: 10,
  total_received: 0,
  total_damaged: 0,
  total_lost: 0,
};

function transferEvent(verb: string, description: string) {
  return eventRegistry.define({
    type: `inventory.transfer.${verb}`,
    emitterModule: 'F10',
    subjectType: 'stock_transfer',
    description,
    data: TransferEventData,
    sample: SAMPLE,
    requiredPermission: 'inventory:read',
  });
}

export const inventoryTransferCreated = transferEvent('created', 'A stock transfer was created.');
export const inventoryTransferUpdated = transferEvent(
  'updated',
  'The header or the lines of a stock transfer changed.',
);
export const inventoryTransferShipped = transferEvent(
  'shipped',
  'A transfer left the source warehouse; its units are incoming at the destination.',
);
export const inventoryTransferReceived = eventRegistry.define({
  type: 'inventory.transfer.received',
  emitterModule: 'F10',
  subjectType: 'stock_transfer',
  description:
    'Units of a transfer arrived at the destination. `received_items` is this receipt; `is_complete` tells whether nothing remains in transit.',
  data: TransferEventData.extend({
    is_complete: z.boolean(),
    received_items: z.array(
      z.object({
        line_id: z.string(),
        variant_id: z.string(),
        received: z.number().int(),
        damaged: z.number().int(),
      }),
    ),
  }),
  sample: {
    ...SAMPLE,
    status: 'partially_received',
    total_received: 7,
    total_damaged: 1,
    is_complete: false,
    received_items: [
      {
        line_id: 'stl_2KqX7mQ2nWc9RtYb1KzLpE',
        variant_id: 'var_2KqX7mQ2nWc9RtYb1KzLpE',
        received: 7,
        damaged: 1,
      },
    ],
  },
  requiredPermission: 'inventory:read',
});
export const inventoryTransferClosed = transferEvent(
  'closed',
  'A partially received transfer was closed; what never arrived was written off.',
);
export const inventoryTransferCancelled = transferEvent(
  'cancelled',
  'A stock transfer was cancelled; a shipped one returned its units to the source.',
);
