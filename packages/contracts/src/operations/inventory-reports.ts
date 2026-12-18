// F10 §8.16, §9.4, §9.11 valuation and reports (slice F10.15): the valuation summary, the low-stock
// report with days of cover and the MCP composites `inventory_set_by_sku` and `inventory_move`
// (MCP tools are generated from the registry, so each composite is one operation). Handlers:
// apps/api/src/inventory/reports.handlers.ts.
import { z } from 'zod';
import { registry } from './registry.js';

const Reference = z.string().min(1).max(300);
export const MAX_SET_BY_SKU_ITEMS = 500;

const Money = z.object({ amount: z.string(), currency: z.string() });

export const inventoryValuationSummary = registry.define({
  name: 'inventory.valuation_summary',
  surface: 'admin',
  kind: 'read_action',
  title: 'Inventory valuation per warehouse',
  summary:
    'Per warehouse: units on hand, value (Σ max(on_hand, 0) × weighted-average unit cost, §8.16), SKU count and how many stock rows with units have no cost yet. Current values only.',
  input: z.object({ warehouse_ids: z.array(Reference).max(200).optional() }),
  output: z.object({
    items: z.array(
      z.object({
        warehouse_id: z.string(),
        warehouse_name: z.string(),
        units: z.number().int(),
        value: Money.nullable(),
        sku_count: z.number().int(),
        missing_cost_count: z.number().int(),
      }),
    ),
    total: z.object({ units: z.number().int(), value: Money.nullable() }),
  }),
  permissions: ['inventory:read', 'products:read_cost'],
  http: { method: 'POST', path: '/inventory/valuation-summary', success: 200 },
});

export const inventoryLowStockReport = registry.define({
  name: 'inventory.low_stock_report',
  surface: 'admin',
  kind: 'read_action',
  title: 'Low-stock report',
  summary:
    'Stock rows at or below their reorder point, ordered by days of cover (sellable ÷ average daily units fulfilled over the last 28 days; null without sales). Narrow by `channel_id` (its warehouses) or `warehouse_ids`; `include_backordered` adds rows with backordered allocations.',
  input: z.object({
    channel_id: Reference.optional(),
    warehouse_ids: z.array(Reference).max(200).optional(),
    include_backordered: z.boolean().optional(),
    limit: z.number().int().min(1).max(500).optional(),
  }),
  output: z.object({
    items: z.array(
      z.object({
        stock_id: z.string(),
        variant_id: z.string(),
        sku: z.string().nullable(),
        product_name: z.string(),
        warehouse_id: z.string(),
        sellable: z.number().int(),
        reorder_point: z.number().int().nullable(),
        reorder_quantity: z.number().int().nullable(),
        days_of_cover: z.number().nullable(),
      }),
    ),
  }),
  permissions: ['inventory:read'],
  http: { method: 'POST', path: '/inventory/low-stock-report', success: 200 },
});

export const inventorySetBySku = registry.define({
  name: 'inventory.set_by_sku',
  surface: 'admin',
  kind: 'action',
  title: 'Set stock levels by SKU',
  summary:
    'Sets the on-hand quantity of up to 500 SKUs in one warehouse. With `dry_run` returns the diff (current, target, delta) and changes nothing; otherwise applies it in batches of 100 as `inventory.bulk_set` adjustments (reason default `count_correction`).',
  input: z.object({
    warehouse_id: Reference,
    items: z
      .array(
        z.object({
          sku: z.string().min(1).max(64),
          quantity: z.number().int().min(0).max(1_000_000_000),
        }),
      )
      .min(1)
      .max(MAX_SET_BY_SKU_ITEMS),
    reason_code: z.string().min(2).max(64).optional(),
    dry_run: z.boolean().optional(),
  }),
  output: z.object({
    dry_run: z.boolean(),
    rows: z.array(
      z.object({
        sku: z.string(),
        variant_id: z.string().nullable(),
        current: z.number().int(),
        target: z.number().int(),
        delta: z.number().int(),
      }),
    ),
    unknown_skus: z.array(z.string()),
    applied: z.number().int(),
  }),
  permissions: ['inventory:adjust'],
  http: { method: 'POST', path: '/inventory/set-by-sku', success: 200 },
});

export const inventoryMove = registry.define({
  name: 'inventory.move',
  surface: 'admin',
  kind: 'action',
  title: 'Move stock between warehouses',
  summary:
    'Creates a one-line stock transfer of a variant (by id or SKU) and, unless `ship_now` is false, ships it at once. Returns the transfer.',
  input: z
    .object({
      variant_id: Reference.optional(),
      sku: z.string().min(1).max(255).optional(),
      from_warehouse_id: Reference,
      to_warehouse_id: Reference,
      quantity: z.number().int().min(1).max(1_000_000),
      ship_now: z.boolean().optional(),
      note: z.string().max(2000).optional(),
    })
    .refine((value) => value.variant_id !== undefined || value.sku !== undefined, {
      path: ['variant_id'],
    }),
  output: z.object({
    transfer_id: z.string(),
    number: z.string(),
    status: z.string(),
  }),
  permissions: ['inventory:transfer'],
  http: { method: 'POST', path: '/inventory/move', success: 200 },
});
