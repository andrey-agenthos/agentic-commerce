// F10 §8.15, §9.4 external stock sync (slice F10.14): `inventory.sync_levels` for connectors and
// apps, with the `inventory.synced` summary event (§10.1). The connection's inventory settings live
// in F24 `integration_connection.settings.inventory` (InventorySyncSettingsSchema). Handlers:
// apps/api/src/inventory/sync.handlers.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { registry } from './registry.js';

const Reference = z.string().min(1).max(300);
export const MAX_SYNC_ITEMS = 1000;
export const SYNC_MODE_VALUES = ['absolute', 'delta'] as const;

/** §8.15 conflict policy: `settings.inventory` of an F24 connection. */
export const InventorySyncSettingsSchema = z.object({
  stock_sync_mode: z.enum(SYNC_MODE_VALUES).optional(),
  erp_handles_platform_orders: z.boolean().optional(),
  allow_platform_adjustments: z.boolean().optional(),
  mastered_warehouse_ids: z.array(z.string()).optional(),
});
export type InventorySyncSettings = z.infer<typeof InventorySyncSettingsSchema>;

export const inventorySyncLevels = registry.define({
  name: 'inventory.sync_levels',
  surface: 'admin',
  kind: 'action',
  title: 'Sync stock levels from an external system',
  summary:
    'For connectors and apps (§8.15): up to 1 000 levels by SKU or variant and warehouse (id or `ext:<code>`). `absolute` (the connection default) makes on-hand equal the external quantity, compensating platform order movements since `as_of` when the ERP handles our orders, and skips items older than the last sync (STALE_SNAPSHOT); `delta` adds the quantity. Each item is applied once per `external_event_id` (or content hash) for 30 days.',
  input: z.object({
    connection_id: Reference,
    mode: z.enum(SYNC_MODE_VALUES).optional(),
    items: z
      .array(
        z.object({
          sku: z.string().min(1).max(255).optional(),
          variant_id: Reference.optional(),
          warehouse: Reference,
          quantity: z.number().int().min(-1_000_000_000).max(1_000_000_000),
          as_of: z.iso.datetime({ offset: true }).optional(),
          external_event_id: z.string().min(1).max(200).optional(),
          unit_cost: z
            .object({
              amount: z.string().min(1).max(30),
              currency: z.string().length(3).optional(),
            })
            .optional(),
        }),
      )
      .min(1)
      .max(MAX_SYNC_ITEMS),
  }),
  output: z.object({
    batch_id: z.string(),
    applied: z.number().int(),
    skipped: z.number().int(),
    items: z.array(
      z.object({
        index: z.number().int(),
        status: z.enum(['applied', 'unchanged', 'duplicate', 'skipped', 'error']),
        delta: z.number().int().nullable(),
        code: z.string().nullable(),
      }),
    ),
  }),
  permissions: ['inventory:sync'],
  destructive: true,
  http: { method: 'POST', path: '/inventory/sync-levels', success: 200 },
});

export const inventorySynced = eventRegistry.define({
  type: 'inventory.synced',
  emitterModule: 'F10',
  subjectType: 'inventory_batch',
  description: 'An external system synced stock levels (one event per call).',
  data: z.object({
    connection_id: z.string(),
    batch_id: z.string(),
    applied: z.number().int(),
    skipped: z.number().int(),
    errors_count: z.number().int(),
  }),
  sample: {
    connection_id: 'con_2KqX7mQ2nWc9RtYb1KzLpE',
    batch_id: '01939c5e-7a10-7000-8000-000000000001',
    applied: 98,
    skipped: 2,
    errors_count: 0,
  },
  requiredPermission: 'inventory:read',
});
