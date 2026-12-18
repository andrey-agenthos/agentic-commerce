// F10 §8.11 preorder conversion (slice F10.8): when a variant leaves preorder (`preorder_end_at`
// passed or `is_preorder` set to false), its preorder allocations become stock allocations FIFO by
// order date; shortages become backordered allocations and staff is alerted. The scheduled job
// `inventory.preorder_convert` runs it; `inventory.convert_preorders` runs it now for one variant.
// Handlers: apps/api/src/inventory/preorders.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { registry } from './registry.js';

const PreorderConversionSchema = z.object({
  variant_id: z.string(),
  orders: z.number().int(),
  units: z.number().int(),
  shortage_units: z.number().int(),
  /** Preorder allocations left for a later batch (more than 500 at once). */
  remaining: z.number().int(),
});

export const inventoryConvertPreorders = registry.define({
  name: 'inventory.convert_preorders',
  surface: 'admin',
  kind: 'action',
  title: 'Convert the preorders of a variant',
  summary:
    'Runs the §8.11 conversion now for a variant that is no longer in preorder (end date passed, or preorder switched off on the variant): its preorder allocations become stock allocations by the channel strategy, oldest order first; units without stock become backordered and raise `stock.preorder_shortage`. Refused with PREORDER_ACTIVE while the variant is still in preorder. The scheduled job does the same within a minute of the preorder ending.',
  input: z.object({ variant_id: z.string().min(1).max(300) }),
  output: PreorderConversionSchema,
  permissions: ['inventory:adjust', 'orders:write'],
  http: { method: 'POST', path: '/inventory/convert-preorders', success: 200 },
});

export const stockPreorderShortage = eventRegistry.define({
  type: 'stock.preorder_shortage',
  emitterModule: 'F10',
  subjectType: 'variant',
  description:
    'A preorder ended without enough stock for an order: the missing units were allocated as backordered (the customer already bought).',
  data: z.object({
    variant_id: z.string(),
    order_id: z.string(),
    order_line_id: z.string(),
    quantity: z.number().int(),
  }),
  sample: {
    variant_id: 'var_2KqX7mQ2nWc9RtYb1KzLpE',
    order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
    order_line_id: 'orl_2KqX7mQ2nWc9RtYb1KzLpE',
    quantity: 10,
  },
  requiredPermission: 'inventory:read',
});

export const inventoryPreorderConverted = eventRegistry.define({
  type: 'inventory.preorder.converted',
  emitterModule: 'F10',
  subjectType: 'variant',
  description: 'The preorder allocations of a variant were converted to stock allocations (§8.11).',
  data: z.object({
    variant_id: z.string(),
    orders: z.number().int(),
    units: z.number().int(),
    shortage_units: z.number().int(),
  }),
  sample: {
    variant_id: 'var_2KqX7mQ2nWc9RtYb1KzLpE',
    orders: 30,
    units: 30,
    shortage_units: 10,
  },
  requiredPermission: 'inventory:read',
});
